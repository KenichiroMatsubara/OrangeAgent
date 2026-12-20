//! Whether the app on disk is newer than the one running. The app is updated by putting a new
//! `OrangeDesk.app` where this one was started from (`npm run bundle`, then replacing the one in
//! `/Applications`). The running app goes on as it was; this tells the screen that a new one is
//! there, and starts it in place of this one when asked.

use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

use serde::Serialize;

/// The build that is running: its version, and the bundle and program it was started from.
pub struct Running {
    version: String,
    /// The `.app` the program is in; none when it was not started from one (`tauri dev`).
    bundle: Option<PathBuf>,
    program: PathBuf,
    /// The program file as it was when the app started, to tell a new build of the same version.
    stamp: Option<Stamp>,
}

#[derive(PartialEq, Eq, Clone, Copy)]
struct Stamp {
    inode: u64,
    modified: Option<SystemTime>,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(Stamp { inode: meta.ino(), modified: meta.modified().ok() })
}

/// The `.app` a program inside `Contents/MacOS` belongs to.
fn bundle_of(program: &Path) -> Option<PathBuf> {
    let macos = program.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is_bundle = macos.file_name()? == "MacOS" && contents.file_name()? == "Contents" && bundle.extension()? == "app";
    is_bundle.then(|| bundle.to_path_buf())
}

/// The version an `Info.plist` names (`CFBundleShortVersionString`), as Tauri writes it in XML.
pub fn plist_version(plist: &str) -> Option<String> {
    let key = plist.find("<key>CFBundleShortVersionString</key>")?;
    let rest = &plist[key..];
    let start = rest.find("<string>")? + "<string>".len();
    let end = rest[start..].find("</string>")? + start;
    let version = rest[start..end].trim();
    (!version.is_empty()).then(|| version.to_string())
}

impl Running {
    pub fn new(version: String) -> Self {
        let program = std::env::current_exe().unwrap_or_default();
        let bundle = bundle_of(&program);
        let stamp = stamp(&program);
        Self { version, bundle, program, stamp }
    }
}

/// What the screen is told: the version running, and the one on disk when it is another build.
#[derive(Serialize)]
pub struct Update {
    running: String,
    /// The version of the build on disk that is not the one running; absent while there is none.
    newer: Option<String>,
}

/// Looks at the bundle on disk. A build half copied, or none at all, is not offered.
pub fn check(running: &Running) -> Update {
    let none = Update { running: running.version.clone(), newer: None };
    let Some(bundle) = &running.bundle else { return none };
    let Ok(plist) = std::fs::read_to_string(bundle.join("Contents/Info.plist")) else { return none };
    let Some(version) = plist_version(&plist) else { return none };
    let Some(now) = stamp(&running.program) else { return none };
    let rebuilt = running.stamp.is_some_and(|then| then != now);
    if version == running.version && !rebuilt {
        return none;
    }
    Update { running: running.version.clone(), newer: Some(version) }
}

/// Starts the bundle on disk once this process has ended: a shell waits for it to be gone and
/// then has the system open the app, so the new one starts as a fresh launch, not as this one.
pub fn relaunch(running: &Running) -> Result<(), String> {
    let bundle = running.bundle.as_ref().ok_or("アプリとして起動していないので、入れ替えられません。")?;
    let pid = std::process::id().to_string();
    Command::new("/bin/sh")
        .args(["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$2\"", "relaunch", &pid])
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own group, so ending the app's terminals and agents does not end it too.
        .process_group(0)
        .spawn()
        .map_err(|error| format!("新しいアプリを起動できませんでした: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_version_tauri_writes() {
        let plist = "<?xml version=\"1.0\"?>\n<plist><dict>\n\t<key>CFBundleName</key>\n\t<string>OrangeDesk</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>0.3.0</string>\n\t<key>CFBundleVersion</key>\n\t<string>0.3.0</string>\n</dict></plist>";
        assert_eq!(plist_version(plist).as_deref(), Some("0.3.0"));
        assert_eq!(plist_version("<plist><dict></dict></plist>"), None);
        assert_eq!(plist_version("<key>CFBundleShortVersionString</key><string> </string>"), None);
    }

    #[test]
    fn knows_the_bundle_a_program_is_in() {
        assert_eq!(bundle_of(Path::new("/Applications/OrangeDesk.app/Contents/MacOS/orangedesk")), Some(PathBuf::from("/Applications/OrangeDesk.app")));
        assert_eq!(bundle_of(Path::new("/repo/apps/desktop/target/debug/orangedesk")), None);
    }

    #[test]
    fn offers_a_new_version_and_a_new_build_of_the_same_one_but_not_the_running_build() {
        let dir = std::env::temp_dir().join(format!("desk-update-{}", std::process::id()));
        let bundle = dir.join("OrangeDesk.app");
        let macos = bundle.join("Contents/MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        let program = macos.join("orangedesk");
        let plist = |version: &str| format!("<key>CFBundleShortVersionString</key><string>{version}</string>");
        std::fs::write(&program, "one").unwrap();
        std::fs::write(bundle.join("Contents/Info.plist"), plist("0.2.0")).unwrap();
        let running = Running { version: "0.2.0".into(), bundle: Some(bundle.clone()), program: program.clone(), stamp: stamp(&program) };
        assert_eq!(check(&running).newer, None);

        std::fs::write(bundle.join("Contents/Info.plist"), plist("0.3.0")).unwrap();
        assert_eq!(check(&running).newer.as_deref(), Some("0.3.0"));

        // The same version built again: the program is another file.
        std::fs::write(bundle.join("Contents/Info.plist"), plist("0.2.0")).unwrap();
        std::fs::remove_file(&program).unwrap();
        std::fs::write(&program, "two").unwrap();
        assert_eq!(check(&running).newer.as_deref(), Some("0.2.0"));

        // Half copied: no program yet.
        std::fs::remove_file(&program).unwrap();
        assert_eq!(check(&running).newer, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
