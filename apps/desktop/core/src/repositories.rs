//! The repositories of the machine beside the one shown: how each stands, the ones a folder
//! holds, and one brought here from its remote.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::{self, git, parse_status, Status};
use crate::{answer, arguments, process, Answer};

/// How many repositories are read at once.
const AT_ONCE: usize = 8;
/// How many folders down a folder is looked through, how many folders in all, and how many repositories are answered with.
const DEEP: usize = 5;
const LOOKED: usize = 40_000;
const FOUND: usize = 500;
/// Folders that hold what programs put there, never a person's own repositories.
const PASSED: [&str; 5] = ["node_modules", "target", "vendor", "Library", "Applications"];

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "repositories.read" => read(arguments(args)?),
        "repositories.find" => find(arguments(args)?),
        "repositories.clone" => clone(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Deserialize)]
struct Read {
    roots: Vec<String>,
}

/// How one folder of the list stands.
#[derive(Serialize, Default)]
struct Summary {
    root: String,
    /// Whether the folder is still there.
    exists: bool,
    repository: bool,
    /// The branch checked out; None when there is none.
    branch: Option<String>,
    /// How many files have a change not committed.
    changed: usize,
    ahead: u32,
    behind: u32,
    /// What git is in the middle of, as in the project's own status.
    state: Option<&'static str>,
}

fn summary(root: &str) -> Summary {
    let path = Path::new(root);
    let mut summary = Summary { root: root.to_string(), exists: path.is_dir(), ..Summary::default() };
    if !summary.exists {
        return summary;
    }
    let Ok(output) = process::run("git", path, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal"], None) else { return summary };
    if output.code != 0 {
        return summary;
    }
    let mut status = Status::default();
    parse_status(&output.stdout, &mut status);
    summary.repository = true;
    summary.branch = status.branch;
    summary.changed = status.files.len();
    summary.ahead = status.ahead;
    summary.behind = status.behind;
    summary.state = git::state(path);
    summary
}

/// Reads every folder of the list, several at once, answered in the order asked.
fn read(read: Read) -> Answer {
    let mut summaries: Vec<Summary> = Vec::with_capacity(read.roots.len());
    for some in read.roots.chunks(AT_ONCE) {
        let done: Vec<Summary> = std::thread::scope(|scope| {
            let running: Vec<_> = some.iter().map(|root| scope.spawn(move || summary(root))).collect();
            running.into_iter().zip(some).map(|(thread, root)| thread.join().unwrap_or_else(|_| Summary { root: root.clone(), ..Summary::default() })).collect()
        });
        summaries.extend(done);
    }
    answer(summaries)
}

#[derive(Deserialize)]
struct Find {
    root: String,
}

/// The repositories in a folder, nearest first. One inside another is not looked for, and a
/// worktree or a submodule, whose `.git` is a file, is another repository's and is left out.
fn find(find: Find) -> Answer {
    let root = PathBuf::from(&find.root);
    if !root.is_dir() {
        return Err(format!("フォルダが見つかりません: {}", find.root));
    }
    let mut found: Vec<String> = Vec::new();
    let mut level = vec![root];
    let mut looked = 0;
    for _ in 0..=DEEP {
        let mut below = Vec::new();
        for folder in level {
            looked += 1;
            if looked > LOOKED || found.len() >= FOUND {
                break;
            }
            let mark = folder.join(".git");
            if mark.is_dir() {
                found.push(folder.to_string_lossy().into_owned());
                continue;
            }
            if mark.exists() {
                continue;
            }
            // A folder that may not be read holds nothing that could be opened either.
            let Ok(entries) = fs::read_dir(&folder) else { continue };
            let mut folders: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                // A link is not followed: it could lead back up.
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .filter(|entry| entry.file_name().to_str().is_some_and(|name| !name.starts_with('.') && !PASSED.contains(&name)))
                .map(|entry| entry.path())
                .collect();
            folders.sort();
            below.extend(folders);
        }
        level = below;
    }
    answer(found)
}

#[derive(Deserialize)]
struct Clone {
    url: String,
    /// The folder the repository's own folder is made in.
    parent: String,
}

/// The folder a repository is cloned into, as git names it: the last part of its address.
fn folder_of(url: &str) -> Option<String> {
    let last = url.trim().trim_end_matches('/').rsplit(['/', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    (!name.is_empty() && name != "." && name != ".." && !name.starts_with('-')).then(|| name.to_string())
}

/// Clones a repository; the whole path of the folder it was put in.
fn clone(clone: Clone) -> Answer {
    let url = clone.url.trim();
    let Some(name) = folder_of(url).filter(|_| !url.starts_with('-')) else { return Err(format!("クローンできないアドレスです: {url}")) };
    let parent = Path::new(&clone.parent);
    if !parent.is_dir() {
        return Err(format!("フォルダが見つかりません: {}", clone.parent));
    }
    let folder = parent.join(&name);
    if folder.exists() {
        return Err(format!("{name} というフォルダが、もうあります。"));
    }
    git(parent, &["clone", "--quiet", "--", url, &name], None)?;
    answer(folder.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::git::tests::{repo, save, sh};

    #[test]
    fn reads_how_each_folder_stands_in_the_order_asked() {
        let (folder, top, _) = repo();
        std::fs::write(top.join("a.txt"), "changed\n").unwrap();
        std::fs::write(top.join("new.txt"), "new\n").unwrap();
        let plain = tempfile::tempdir().unwrap();
        let roots = [plain.path().to_string_lossy().into_owned(), "/nowhere/at/all".to_string(), folder.path().to_string_lossy().into_owned()];
        let read = call("repositories.read", json!({ "roots": roots })).unwrap();
        assert_eq!((&read[0]["exists"], &read[0]["repository"]), (&json!(true), &json!(false)));
        assert_eq!(read[1]["exists"], json!(false));
        assert_eq!((&read[2]["root"], &read[2]["branch"], &read[2]["changed"]), (&json!(roots[2]), &json!("main"), &json!(2)));
    }

    #[test]
    fn finds_the_repositories_of_a_folder_and_leaves_out_worktrees_and_what_programs_put_there() {
        let folder = tempfile::tempdir().unwrap();
        for path in ["b/.git", "work/a/.git", "work/a/inside/.git", "node_modules/pack/.git", ".hidden/x/.git"] {
            std::fs::create_dir_all(folder.path().join(path)).unwrap();
        }
        std::fs::create_dir_all(folder.path().join("tree")).unwrap();
        std::fs::write(folder.path().join("tree/.git"), "gitdir: elsewhere").unwrap();
        let found = call("repositories.find", json!({ "root": folder.path().to_string_lossy() })).unwrap();
        let named = |path: &str| folder.path().join(path).to_string_lossy().into_owned();
        assert_eq!(found, json!([named("b"), named("work/a")]));
    }

    #[test]
    fn names_the_folder_of_a_clone_as_git_does() {
        assert_eq!(folder_of("https://github.com/someone/thing.git").as_deref(), Some("thing"));
        assert_eq!(folder_of("git@github.com:thing.git").as_deref(), Some("thing"));
        assert_eq!(folder_of("/a/b/thing/").as_deref(), Some("thing"));
        assert_eq!(folder_of("https://example.com/..").as_deref(), None);
        assert_eq!(folder_of("  "), None);
    }

    #[test]
    fn clones_beside_what_is_there_and_never_over_it() {
        let (folder, top, _) = repo();
        let last = save(&top, "b.txt", "b\n", "second");
        let parent = tempfile::tempdir().unwrap();
        let ask = || call("repositories.clone", json!({ "url": folder.path().to_string_lossy(), "parent": parent.path().to_string_lossy() }));
        let made = ask().unwrap();
        assert_eq!(sh(Path::new(made.as_str().unwrap()), &["rev-parse", "HEAD"]), last);
        assert!(ask().is_err());
        assert!(call("repositories.clone", json!({ "url": "--upload-pack=x", "parent": parent.path().to_string_lossy() })).is_err());
    }
}
