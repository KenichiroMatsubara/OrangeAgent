//! The environment programs are started in. An app opened from the Finder gets the system's bare
//! PATH, without what the person's shell adds (Homebrew, nvm, `~/.local/bin`), so `git`, `npm`,
//! and `claude` would not be found. The PATH is therefore asked of the person's login shell once.

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::{answer, Answer};

/// The person's shell, or `/bin/sh` when none is named.
pub fn shell() -> String {
    std::env::var("SHELL").ok().filter(|shell| !shell.is_empty()).unwrap_or_else(|| "/bin/sh".to_string())
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

const MARK: &str = "__DESK_PATH__";

/// The PATH the person's login shell ends up with, or None when the shell does not answer in time.
fn login_path() -> Option<String> {
    let mut child = Command::new(shell())
        .args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() > Duration::from_secs(5) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => return None,
        }
    }
    let output = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let start = text.find(MARK)? + MARK.len();
    let end = text[start..].find(MARK)? + start;
    let path = text[start..end].trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

/// The PATH every program the app starts is given.
pub fn path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let own = std::env::var("PATH").unwrap_or_default();
        match login_path() {
            Some(login) if own.is_empty() => login,
            Some(login) => {
                // The shell's entries first, then any of the app's own the shell did not name.
                let mut entries: Vec<&str> = login.split(':').collect();
                for entry in own.split(':') {
                    if !entries.contains(&entry) {
                        entries.push(entry);
                    }
                }
                entries.join(":")
            }
            None => own,
        }
    })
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
