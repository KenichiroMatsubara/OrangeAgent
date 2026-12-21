//! The environment programs are started in. An app opened from the Finder gets the system's bare
//! PATH, without what the person's shell adds (Homebrew, nvm, `~/.local/bin`), so `git`, `npm`,
//! and `claude` would not be found. The PATH is therefore asked of the person's login shell once.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{answer, Answer};

/// The person's shell, or `/bin/sh` when none is named.
pub fn shell() -> String {
    std::env::var("SHELL").ok().filter(|shell| !shell.is_empty()).unwrap_or_else(|| "/bin/sh".to_string())
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

const MARK: &str = "__DESK_PATH__";

/// How long the login shell is waited for.
const PATIENCE: Duration = Duration::from_secs(5);

/// The PATH the person's login shell ends up with, or None when the shell does not answer in time.
fn login_path(shell: &str) -> Option<String> {
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    // Read from its own thread while the shell runs: a profile that prints much would otherwise
    // wait on a full pipe, and one that leaves a program running behind it keeps the pipe open
    // after the shell itself has ended.
    let (said, heard) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut buffer = [0u8; 4096];
        while let Ok(count) = stdout.read(&mut buffer) {
            if count == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..count]);
            // The PATH is all that is wanted: once both marks are in, what else comes is not waited for.
            if marked(&String::from_utf8_lossy(&bytes)).is_some() {
                break;
            }
        }
        let _ = said.send(bytes);
    });
    let bytes = heard.recv_timeout(PATIENCE).ok();
    let _ = child.kill();
    let _ = child.wait();
    marked(&String::from_utf8_lossy(&bytes?))
}

/// The PATH between the two marks in what the shell wrote, when both are there.
fn marked(text: &str) -> Option<String> {
    let start = text.find(MARK)? + MARK.len();
    let end = text[start..].find(MARK)? + start;
    let path = text[start..end].trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

/// Where programs are commonly installed on a Mac, for when the login shell does not say: an app
/// opened from the Finder is given `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else.
fn usual(home: &Path) -> Vec<String> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let own = [".local/bin", ".claude/local"].map(|folder| home.join(folder).to_string_lossy().into_owned());
    let shared = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"].map(str::to_string);
    own.into_iter().chain(shared).filter(|folder| Path::new(folder).is_dir()).collect()
}

/// The entries of `first`, then those of `then` it does not name.
fn joined(first: &str, then: &str) -> String {
    let mut entries: Vec<&str> = first.split(':').filter(|entry| !entry.is_empty()).collect();
    for entry in then.split(':') {
        if !entry.is_empty() && !entries.contains(&entry) {
            entries.push(entry);
        }
    }
    entries.join(":")
}

/// The PATH every program the app starts is given.
pub fn path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let own = std::env::var("PATH").unwrap_or_default();
        match login_path(&shell()) {
            // The shell's entries first, then any of the app's own the shell did not name.
            Some(login) => joined(&login, &own),
            None => joined(&own, &usual(&home()).join(":")),
        }
    })
}

/// The character encoding programs are told to use, when the app itself was told none. A
/// terminal app names one for the shells it starts, and the Finder names none for the apps it
/// opens: a shell left without one shows Japanese as escaped bytes and cannot take it as input.
pub fn locale() -> Option<(&'static str, &'static str)> {
    let named = ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    if named || !cfg!(target_os = "macos") {
        return None;
    }
    Some(("LANG", "en_US.UTF-8"))
}

#[derive(Serialize)]
struct Info {
    home: String,
    /// The folder the app was started in or asked to open, when it names one.
    start: Option<String>,
    platform: &'static str,
    shell: String,
}

/// The folder named on the command line, or the one the app was started in when that is a project.
fn start() -> Option<String> {
    let named = std::env::args().skip(1).find(|argument| !argument.starts_with('-'));
    if let Some(named) = named {
        let path = std::fs::canonicalize(&named).ok()?;
        return path.is_dir().then(|| path.to_string_lossy().into_owned());
    }
    None
}

pub fn info() -> Answer {
    answer(Info { home: home().to_string_lossy().into_owned(), start: start(), platform: std::env::consts::OS, shell: shell() })
}

#[derive(Deserialize)]
pub struct OpenArgs {
    url: String,
}

/// Whether an address is a page of the web. Only those are handed to the system to open: any
/// other kind of address could start a program.
fn web(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

/// Opens a page in the person's default browser.
pub fn open(args: OpenArgs) -> Answer {
    if !web(&args.url) {
        return Err(format!("開けないアドレスです: {}", args.url));
    }
    let program = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let status = Command::new(program)
        .arg(&args.url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| format!("ブラウザを開けませんでした: {error}"))?;
    if !status.success() {
        return Err(format!("ブラウザを開けませんでした: {}", args.url));
    }
    answer(true)
}

#[derive(Deserialize)]
pub struct RevealArgs {
    path: String,
}

/// Shows a folder or file of the machine where the system keeps its files (the Finder on a Mac).
pub fn reveal(args: RevealArgs) -> Answer {
    let path = Path::new(&args.path);
    if !path.is_absolute() || !path.exists() {
        return Err(format!("見つかりません: {}", args.path));
    }
    let mut command = if cfg!(target_os = "macos") { Command::new("open") } else { Command::new("xdg-open") };
    if cfg!(target_os = "macos") {
        command.arg("-R");
    }
    let status = command.arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map_err(|error| format!("表示できませんでした: {error}"))?;
    if !status.success() {
        return Err(format!("表示できませんでした: {}", args.path));
    }
    answer(true)
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    #[test]
    fn reads_the_path_between_the_marks_whatever_the_profile_prints_around_it() {
        assert_eq!(marked(&format!("welcome\n{MARK}/a:/b{MARK}\nbye")), Some("/a:/b".to_string()));
        assert_eq!(marked(&format!("{MARK}{MARK}")), None);
        assert_eq!(marked(&format!("{MARK}/a")), None);
        assert_eq!(marked("no marks"), None);
    }

    #[test]
    fn joins_two_paths_without_naming_a_folder_twice() {
        assert_eq!(joined("/a:/b", "/b:/c"), "/a:/b:/c");
        assert_eq!(joined("", "/a::/b"), "/a:/b");
        assert_eq!(joined("/a", ""), "/a");
    }

    #[test]
    fn asks_a_shell_its_path() {
        assert!(login_path("/bin/sh").is_some_and(|path| path.contains("/bin")));
    }

    /// A stand-in for a shell whose profile does `line` before anything else.
    fn profile(line: &str) -> (tempfile::TempDir, String) {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let script = folder.path().join("shell");
        std::fs::write(&script, format!("#!/bin/sh\n{line}\nexec /bin/sh \"$@\"\n")).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = script.to_string_lossy().into_owned();
        (folder, path)
    }

    #[test]
    fn does_not_wait_for_what_a_profile_leaves_running() {
        // The program left behind holds the shell's output open for a minute.
        let (_folder, shell) = profile("sleep 60 &");
        let started = Instant::now();
        assert!(login_path(&shell).is_some());
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn reads_past_a_profile_that_prints_more_than_a_pipe_holds() {
        let (_folder, shell) = profile("head -c 300000 /dev/zero | tr '\\0' 'x'");
        assert!(login_path(&shell).is_some());
    }

    #[test]
    fn only_a_page_of_the_web_is_opened() {
        assert!(web("https://example.com/docs"));
        assert!(web("http://localhost:3000"));
        assert!(!web("file:///etc/passwd"));
        assert!(!web("-a Calculator"));
        assert!(open(OpenArgs { url: "file:///etc/passwd".to_string() }).is_err());
    }
}
