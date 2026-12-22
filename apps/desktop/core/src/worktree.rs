//! The worktrees of a repository: the folders that each have a branch of it checked out.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::branch::{local, split};
use crate::git::{exists, git, named, repository, Root};
use crate::{answer, arguments, Answer};

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "worktree.list" => list(arguments(args)?),
        "worktree.add" => add(arguments(args)?),
        "worktree.remove" => remove(arguments(args)?),
        "worktree.prune" => prune(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Serialize, Default, Debug, PartialEq)]
struct Worktree {
    path: String,
    /// The repository's own folder, which the others were made from and which cannot be removed.
    main: bool,
    /// The one the project asked from is in.
    current: bool,
    /// The branch checked out in it; None when it is at a commit with no branch.
    branch: Option<String>,
    hash: String,
    bare: bool,
    /// Why it is kept from being removed, possibly with no words; None when it is not.
    locked: Option<String>,
    /// Why only git's record of it is left, such as its folder being gone; None when it is all there.
    lost: Option<String>,
}

/// Reads `git worktree list --porcelain -z`: a field to a record, and an empty record after each worktree.
fn parse(output: &str, top: &str) -> Vec<Worktree> {
    let mut found: Vec<Worktree> = Vec::new();
    for field in output.split('\0') {
        let (key, value) = field.split_once(' ').unwrap_or((field, ""));
        if key == "worktree" {
            found.push(Worktree { path: value.to_string(), main: found.is_empty(), current: value == top, ..Worktree::default() });
            continue;
        }
        let Some(worktree) = found.last_mut() else { continue };
        match key {
            "HEAD" => worktree.hash = value.to_string(),
            "branch" => worktree.branch = Some(value.strip_prefix("refs/heads/").unwrap_or(value).to_string()),
            "bare" => worktree.bare = true,
            "locked" => worktree.locked = Some(value.to_string()),
            "prunable" => worktree.lost = Some(value.to_string()),
            _ => {}
        }
    }
    found
}

fn list(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let output = git(&top, &["worktree", "list", "--porcelain", "-z"], None)?.text();
    answer(parse(&output, &top.to_string_lossy()))
}

#[derive(Deserialize)]
struct Add {
    root: String,
    /// The whole path of the folder to make.
    path: String,
    /// The branch checked out in it: one there is, one of a remote's, or else a new one made from HEAD.
    branch: String,
}

/// Makes a worktree; the whole path of its folder.
fn add(add: Add) -> Answer {
    let top = repository(&add.root)?;
    let name = named(&add.branch)?;
    let path = Path::new(&add.path);
    if !path.is_absolute() {
        return Err(format!("フォルダは / から始まるパスで指定してください: {}", add.path));
    }
    if path.exists() {
        return Err(format!("{} は、もうあります。", add.path));
    }
    if local(&top, name)? {
        git(&top, &["worktree", "add", &add.path, name], None)?;
        return answer(add.path);
    }
    if exists(&top, &format!("refs/remotes/{name}")) {
        let (_, own) = split(&top, name)?;
        if local(&top, &own)? {
            git(&top, &["worktree", "add", &add.path, &own], None)?;
        } else {
            git(&top, &["worktree", "add", "--track", "-b", &own, &add.path, name], None)?;
        }
        return answer(add.path);
    }
    git(&top, &["worktree", "add", "-b", name, &add.path], None)?;
    answer(add.path)
}

#[derive(Deserialize)]
struct Remove {
    root: String,
    path: String,
    /// Removes it though it holds changes not committed, which go with it.
    force: bool,
}

/// Removes a worktree with its folder. Its branch stays.
fn remove(remove: Remove) -> Answer {
    let top = repository(&remove.root)?;
    let mut args = vec!["worktree", "remove"];
    if remove.force {
        args.push("--force");
    }
    args.extend(["--", &remove.path]);
    git(&top, &args, None)?;
    answer(true)
}

/// Forgets the worktrees whose folders are gone.
fn prune(root: Root) -> Answer {
    let top = repository(&root.root)?;
    git(&top, &["worktree", "prune", "--expire=now"], None)?;
    answer(true)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::git::tests::{repo, sh};

    #[test]
    fn reads_worktrees_with_a_branch_without_one_locked_and_lost() {
        let output = "worktree /a\0HEAD 111\0branch refs/heads/main\0\0worktree /a b\0HEAD 222\0detached\0locked on a disk\0\0worktree /c\0HEAD 333\0branch refs/heads/x/y\0locked\0prunable gitdir file points to non-existent location\0\0";
        let found = parse(output, "/a b");
        assert_eq!(found.iter().map(|one| (one.path.as_str(), one.main, one.current, one.branch.as_deref())).collect::<Vec<_>>(), vec![("/a", true, false, Some("main")), ("/a b", false, true, None), ("/c", false, false, Some("x/y"))]);
        assert_eq!((found[0].locked.as_deref(), found[1].locked.as_deref(), found[2].locked.as_deref()), (None, Some("on a disk"), Some("")));
        assert!(found[1].lost.is_none() && found[2].lost.is_some());
    }

    #[test]
    fn makes_worktrees_removes_them_and_forgets_the_ones_gone() {
        let (_folder, top, first) = repo();
        let beside = tempfile::tempdir().unwrap();
        let place = |name: &str| beside.path().canonicalize().unwrap().join(name).to_string_lossy().into_owned();
        let ask = |name: &str, mut args: Value| {
            args["root"] = json!(top.to_string_lossy());
            call(name, args)
        };
        let branches = || -> Vec<Value> { ask("worktree.list", json!({})).unwrap().as_array().unwrap().iter().map(|one| one["branch"].clone()).collect() };
        sh(&top, &["branch", "old"]);
        ask("worktree.add", json!({ "path": place("old"), "branch": "old" })).unwrap();
        ask("worktree.add", json!({ "path": place("new"), "branch": "feature/new" })).unwrap();
        sh(&top, &["update-ref", "refs/remotes/origin/theirs", &first]);
        sh(&top, &["remote", "add", "origin", "/nowhere"]);
        ask("worktree.add", json!({ "path": place("theirs"), "branch": "origin/theirs" })).unwrap();
        assert_eq!(branches()[0], json!("main"));
        assert_eq!(branches().len(), 4);
        assert!(branches().contains(&json!("theirs")) && branches().contains(&json!("feature/new")));
        // Neither a folder that is there nor a branch open elsewhere is taken.
        assert!(ask("worktree.add", json!({ "path": place("old"), "branch": "other" })).is_err());
        assert!(ask("worktree.add", json!({ "path": place("again"), "branch": "old" })).is_err());
        assert!(ask("worktree.add", json!({ "path": "beside", "branch": "other" })).is_err());

        std::fs::write(Path::new(&place("old")).join("new.txt"), "not committed\n").unwrap();
        assert!(ask("worktree.remove", json!({ "path": place("old"), "force": false })).is_err());
        assert!(Path::new(&place("old")).exists());
        ask("worktree.remove", json!({ "path": place("old"), "force": true })).unwrap();
        assert!(!Path::new(&place("old")).exists());
        assert!(!sh(&top, &["branch", "--list", "old"]).is_empty());

        std::fs::remove_dir_all(place("new")).unwrap();
        assert!(ask("worktree.list", json!({})).unwrap().as_array().unwrap().iter().any(|one| !one["lost"].is_null()));
        ask("worktree.prune", json!({})).unwrap();
        assert_eq!(branches(), vec![json!("main"), json!("theirs")]);
    }
}
