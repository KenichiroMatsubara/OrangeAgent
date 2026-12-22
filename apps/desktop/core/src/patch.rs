//! Changes carried as a file: a commit or the changes not committed written out, and one put in,
//! as changes or as the commits it was written from.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

use crate::git::{git, named, repository, state, unattended};
use crate::{answer, arguments, Answer};

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "patch.write" => write(arguments(args)?),
        "patch.look" => look(arguments(args)?),
        "patch.apply" => apply(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Deserialize)]
struct Write {
    root: String,
    /// The commit to write; the changes not committed when it is left out.
    hash: Option<String>,
    /// The whole path of the file to write.
    path: PathBuf,
}

fn write(write: Write) -> Answer {
    let top = repository(&write.root)?;
    // Written as anyone's git reads it, whatever this person has set theirs to print.
    let plain = ["-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "-c", "color.ui=false"];
    let what = match &write.hash {
        Some(hash) => vec!["format-patch", "-1", "--stdout", "--binary", "--no-ext-diff", named(hash)?],
        None => vec!["diff", "--binary", "--no-ext-diff", "HEAD"],
    };
    let bytes = git(&top, &[&plain[..], &what[..]].concat(), None)?.stdout;
    if bytes.is_empty() {
        return Err("書き出す変更がありません。git が追跡していない新しいファイルは、先にステージしてください。".to_string());
    }
    std::fs::write(&write.path, bytes).map_err(|error| format!("{} に書けませんでした: {error}", write.path.display()))?;
    answer(true)
}

#[derive(Deserialize)]
struct File {
    root: String,
    path: PathBuf,
}

/// Whether the file has commits in it, with who made them and their messages, rather than changes alone.
fn look(file: File) -> Answer {
    let bytes = std::fs::read(&file.path).map_err(|error| format!("{} を読めませんでした: {error}", file.path.display()))?;
    let top = repository(&file.root)?;
    let text = String::from_utf8_lossy(&bytes);
    let mailed = text.starts_with("From ") && text.lines().any(|line| line.starts_with("Subject: "));
    let count = git(&top, &["apply", "--numstat", "-"], Some(&bytes)).map_err(|said| format!("パッチとして読めませんでした。\n\n{said}"))?.text().lines().count();
    answer(serde_json::json!({ "commits": mailed, "files": count }))
}

#[derive(Deserialize)]
struct Apply {
    root: String,
    path: PathBuf,
    /// Makes the commits it was written from, rather than leaving changes in the files.
    commits: bool,
}

/// Puts a patch in. As changes, either all of it goes in or none does; as commits, one that conflicts stops there to be continued or aborted.
fn apply(apply: Apply) -> Answer {
    let top = repository(&apply.root)?;
    let path = apply.path.to_string_lossy();
    if !apply.commits {
        git(&top, &["apply", "--whitespace=nowarn", "--", &path], None)?;
        return answer(true);
    }
    if state(&top).is_some() {
        return Err("途中の操作を先に終えてください。".to_string());
    }
    let done = unattended(&top, &["am", "--3way", "--", &path]);
    // One that never began to fit has nothing to resolve; git still waits in the middle of it.
    if done.is_err() && state(&top) == Some("am") && git(&top, &["ls-files", "-u"], None)?.stdout.is_empty() {
        unattended(&top, &["am", "--abort"])?;
    }
    done
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::git::tests::{read, repo, save, sh};

    fn ask(name: &str, top: &Path, mut args: Value) -> Answer {
        args["root"] = json!(top.to_string_lossy());
        call(name, args)
    }

    #[test]
    fn carries_a_commit_and_changes_to_another_place() {
        let (folder, top, first) = repo();
        let file = folder.path().join("it's a.patch");
        assert!(ask("patch.write", &top, json!({ "hash": null, "path": file })).is_err());
        save(&top, "n.txt", "n\n", "adds n");
        ask("patch.write", &top, json!({ "hash": "HEAD", "path": file })).unwrap();
        sh(&top, &["reset", "-q", "--hard", &first]);
        assert_eq!(ask("patch.look", &top, json!({ "path": file })).unwrap(), json!({ "commits": true, "files": 1 }));
        ask("patch.apply", &top, json!({ "path": file, "commits": true })).unwrap();
        assert_eq!(sh(&top, &["log", "-1", "--format=%s"]).trim(), "adds n");

        std::fs::write(top.join("n.txt"), "changed\n").unwrap();
        ask("patch.write", &top, json!({ "hash": null, "path": file })).unwrap();
        sh(&top, &["checkout", "-q", "n.txt"]);
        assert_eq!(ask("patch.look", &top, json!({ "path": file })).unwrap(), json!({ "commits": false, "files": 1 }));
        ask("patch.apply", &top, json!({ "path": file, "commits": false })).unwrap();
        assert_eq!(read(&top, "n.txt"), "changed\n");
        assert!(ask("patch.apply", &top, json!({ "path": file, "commits": false })).is_err());

        std::fs::write(&file, "not a patch\n").unwrap();
        assert!(ask("patch.look", &top, json!({ "path": file })).is_err());
    }

    #[test]
    fn stops_at_a_conflict_to_be_continued_or_aborted() {
        let (folder, top, first) = repo();
        let file = folder.path().join("a.patch");
        save(&top, "a.txt", "theirs\n", "theirs");
        ask("patch.write", &top, json!({ "hash": "HEAD", "path": file })).unwrap();
        sh(&top, &["reset", "-q", "--hard", &first]);
        let mine = save(&top, "a.txt", "mine\n", "mine");
        let again = || ask("patch.apply", &top, json!({ "path": file, "commits": true }));
        assert!(again().is_err());
        assert_eq!(state(&top), Some("am"));
        crate::git::call("git.abort", json!({ "root": top.to_string_lossy() })).unwrap();
        assert_eq!((state(&top), sh(&top, &["rev-parse", "HEAD"]).trim()), (None, mine.as_str()));
        assert!(again().is_err());
        std::fs::write(top.join("a.txt"), "both\n").unwrap();
        sh(&top, &["add", "a.txt"]);
        crate::git::call("git.continue", json!({ "root": top.to_string_lossy() })).unwrap();
        assert_eq!((state(&top), sh(&top, &["log", "-1", "--format=%s"]).trim()), (None, "theirs"));
    }

    #[test]
    fn leaves_git_in_the_middle_of_nothing_when_a_patch_does_not_fit_at_all() {
        let (folder, top, _) = repo();
        let (_other, other, _) = repo();
        save(&other, "far.txt", "1\n", "far");
        save(&other, "far.txt", "2\n", "farther");
        let file = folder.path().join("a.patch");
        ask("patch.write", &other, json!({ "hash": "HEAD", "path": file })).unwrap();
        assert!(ask("patch.apply", &top, json!({ "path": file, "commits": true })).is_err());
        assert_eq!(state(&top), None);
    }
}
