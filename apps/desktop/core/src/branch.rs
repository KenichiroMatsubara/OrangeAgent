//! The branches of a repository: listing them, moving between them with or without the changes
//! not yet committed, and what is done to one without checking it out (renamed, followed,
//! brought up to date, pushed, deleted here or on its remote).

use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::{git, main_branch, named, repository, text, Root};
use crate::{answer, arguments, origin, process, Answer};

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "branch.list" => list(arguments(args)?),
        "branch.checkout" => checkout(arguments(args)?),
        "branch.rename" => rename(arguments(args)?),
        "branch.follow" => follow(arguments(args)?),
        "branch.update" => update(arguments(args)?),
        "branch.push" => push(arguments(args)?),
        "branch.delete" => delete(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Serialize)]
struct Branch {
    name: String,
    remote: bool,
    current: bool,
    hash: String,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    /// Whether the branch it follows is gone from the remote.
    gone: bool,
    time: i64,
    /// The folder of the other worktree that has it checked out, where alone it can be checked out.
    worktree: Option<String>,
    /// Whether the repository's main branch holds every commit of it. False for the main branch itself.
    merged: bool,
    subject: String,
}

const BRANCH_FORMAT: &str =
    "--format=%(refname)%1f%(refname:short)%1f%(objectname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:unix)%1f%(HEAD)%1f%(worktreepath)%1f%(subject)";

/// The number after `word` in git's `[ahead 2, behind 1]`.
fn tracked(track: &str, word: &str) -> u32 {
    let Some(at) = track.find(word) else { return 0 };
    track[at + word.len()..].trim_start().chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0)
}

fn parse_branches(output: &str) -> Vec<Branch> {
    output
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.splitn(9, '\x1f').collect();
            let [full, name, hash, upstream, track, time, head, worktree, subject] = fields[..] else { return None };
            // `origin/HEAD` only names the remote's default branch.
            if full.starts_with("refs/remotes/") && (full.ends_with("/HEAD") || !name.contains('/')) {
                return None;
            }
            Some(Branch {
                name: name.to_string(),
                remote: full.starts_with("refs/remotes/"),
                current: head == "*",
                hash: hash.to_string(),
                upstream: (!upstream.is_empty()).then(|| upstream.to_string()),
                ahead: tracked(track, "ahead"),
                behind: tracked(track, "behind"),
                gone: track.contains("gone"),
                time: time.parse().unwrap_or(0),
                worktree: (!worktree.is_empty() && head != "*").then(|| worktree.to_string()),
                merged: false,
                subject: subject.to_string(),
            })
        })
        .collect()
}

/// The local branches whose every commit the main branch holds, the main branch's own name left out.
fn merged(top: &Path) -> HashSet<String> {
    let Some(main) = main_branch(top) else { return HashSet::new() };
    let Ok(output) = process::run("git", top, &["for-each-ref", "--format=%(refname:short)", &format!("--merged={main}"), "refs/heads"], None) else { return HashSet::new() };
    let own = main.strip_prefix("origin/").unwrap_or(&main).to_string();
    output.text().lines().filter(|name| *name != own).map(str::to_string).collect()
}

fn list(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let output = git(&top, &["for-each-ref", "--sort=-committerdate", BRANCH_FORMAT, "refs/heads", "refs/remotes"], None)?;
    let merged = merged(&top);
    let mut branches = parse_branches(&output.text());
    for branch in branches.iter_mut().filter(|branch| !branch.remote) {
        branch.merged = merged.contains(&branch.name);
    }
    answer(branches)
}

/// What becomes of the changes not committed when another branch is checked out.
#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Changes {
    /// Left in the files, as git does by itself; git refuses when the other branch has those files otherwise.
    #[default]
    Keep,
    /// Put aside (a stash) on the branch being left.
    Leave,
    /// Put aside, and brought back on the branch come to.
    Carry,
}

#[derive(Deserialize)]
struct Checkout {
    root: String,
    name: String,
    /// Makes the branch, from `from` or from where HEAD is.
    create: bool,
    from: Option<String>,
    /// The name is a remote's branch: a local branch that follows it is made, or switched to when there is one.
    remote: bool,
    #[serde(default)]
    changes: Changes,
}

/// How checking out a branch went.
#[derive(Serialize, Default, Debug, PartialEq)]
struct Switched {
    /// The files whose changes git would have had to overwrite; the branch was not left when there are any.
    blocked: Vec<String>,
    /// Whether changes were put aside and are still so.
    aside: bool,
    /// Whether the changes brought along conflict with the branch come to.
    conflicted: bool,
}

/// The remote a remote's branch is of, and the branch's name there. A remote's own name may hold a `/`.
pub(crate) fn split(top: &Path, name: &str) -> Result<(String, String), String> {
    let remotes = git(top, &["remote"], None)?.text();
    remotes
        .lines()
        .filter_map(|remote| Some((remote, name.strip_prefix(remote)?.strip_prefix('/')?)))
        .max_by_key(|(remote, _)| remote.len())
        .map(|(remote, branch)| (remote.to_string(), branch.to_string()))
        .ok_or_else(|| format!("{name} のリモートが見つかりません。"))
}

pub(crate) fn local(top: &Path, name: &str) -> Result<bool, String> {
    Ok(process::run("git", top, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")], None)?.code == 0)
}

/// The files git names, one to a line after a tab, when it refuses to overwrite them.
fn overwritten(said: &str) -> Vec<String> {
    if !said.contains("would be overwritten") {
        return Vec::new();
    }
    said.lines().filter_map(|line| line.strip_prefix('\t')).map(str::to_string).collect()
}

/// Runs a git whose words are read rather than shown, so it is asked for them in English; what it said went wrong.
fn plain<S: AsRef<OsStr>>(top: &Path, args: &[S]) -> Result<(), String> {
    let output = process::command("git", top)
        .args(["-c", "core.quotePath=false"])
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("git を起動できませんでした: {error}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(text(&output.stderr))
}

/// Runs `git switch`; the files that held it back, or what went wrong.
fn switch(top: &Path, args: &[String]) -> Result<Vec<String>, String> {
    let args: Vec<&str> = std::iter::once("switch").chain(args.iter().map(String::as_str)).collect();
    let Err(said) = plain(top, &args) else { return Ok(Vec::new()) };
    let files = overwritten(&said);
    if files.is_empty() {
        return Err(said.trim().to_string());
    }
    Ok(files)
}

/// The newest of the changes put aside, by its commit.
fn newest(top: &Path) -> Option<String> {
    let output = process::run("git", top, &["rev-parse", "--verify", "--quiet", "refs/stash"], None).ok()?;
    (output.code == 0).then(|| output.text().trim().to_string())
}

/// Puts every change not committed aside; false when there was none.
fn put_aside(top: &Path) -> Result<bool, String> {
    let before = newest(top);
    git(top, &["stash", "push", "--include-untracked"], None)?;
    Ok(newest(top) != before)
}

/// Brings back what was just put aside, staged as it was where git can; false when it conflicts,
/// with git's own marks in the files and the changes still put aside.
fn bring_back(top: &Path) -> Result<bool, String> {
    if process::run("git", top, &["stash", "pop", "--index"], None)?.code == 0 {
        return Ok(true);
    }
    Ok(process::run("git", top, &["stash", "pop"], None)?.code == 0)
}

fn target(top: &Path, checkout: &Checkout) -> Result<Vec<String>, String> {
    let name = named(&checkout.name)?.to_string();
    if checkout.create {
        let from = checkout.from.as_deref().map(named).transpose()?;
        return Ok(["-c".to_string(), name].into_iter().chain(from.map(str::to_string)).collect());
    }
    if checkout.remote {
        let (_, own) = split(top, &name)?;
        return Ok(if local(top, &own)? { vec![own] } else { vec!["--track".to_string(), name] });
    }
    // A commit rather than a branch is checked out with no branch, which git asks to be told.
    Ok(if local(top, &name)? { vec![name] } else { vec!["--detach".to_string(), name] })
}

fn checkout(checkout: Checkout) -> Answer {
    let top = repository(&checkout.root)?;
    let args = target(&top, &checkout)?;
    if checkout.changes == Changes::Keep {
        return answer(Switched { blocked: switch(&top, &args)?, ..Switched::default() });
    }
    let aside = put_aside(&top)?;
    let blocked = match switch(&top, &args) {
        Ok(blocked) if blocked.is_empty() => blocked,
        held => {
            // The branch was not left, so the changes go back where they were.
            if aside && !bring_back(&top)? {
                return Err("切り替えられず、退避した変更も戻せませんでした。変更は「退避した変更」に残っています。".to_string());
            }
            return answer(Switched { blocked: held?, ..Switched::default() });
        }
    };
    if !aside || checkout.changes == Changes::Leave {
        return answer(Switched { blocked, aside, conflicted: false });
    }
    let back = bring_back(&top)?;
    answer(Switched { blocked, aside: !back, conflicted: !back })
}

#[derive(Deserialize)]
struct Rename {
    root: String,
    name: String,
    to: String,
}

fn rename(rename: Rename) -> Answer {
    let top = repository(&rename.root)?;
    git(&top, &["branch", "-m", named(&rename.name)?, named(&rename.to)?], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Follow {
    root: String,
    name: String,
    /// The remote's branch to follow; left out, the branch follows none.
    upstream: Option<String>,
}

fn follow(follow: Follow) -> Answer {
    let top = repository(&follow.root)?;
    let name = named(&follow.name)?;
    match &follow.upstream {
        Some(upstream) => git(&top, &["branch", &format!("--set-upstream-to={upstream}"), name], None)?,
        None => git(&top, &["branch", "--unset-upstream", name], None)?,
    };
    answer(true)
}

#[derive(Deserialize)]
struct Named {
    root: String,
    name: String,
}

/// The remote a local branch follows and the full name of the branch there; None when it follows none.
fn followed(top: &Path, name: &str) -> Result<Option<(String, String)>, String> {
    let output = git(top, &["for-each-ref", "--format=%(upstream:remotename)%1f%(upstream:remoteref)", &format!("refs/heads/{name}")], None)?.text();
    let Some((remote, branch)) = output.trim().split_once('\x1f') else { return Ok(None) };
    Ok((!remote.is_empty() && !branch.is_empty()).then(|| (remote.to_string(), branch.to_string())))
}

/// Brings a branch that is not checked out up to the one it follows, when it only has to go forward.
fn update(update: Named) -> Answer {
    let top = repository(&update.root)?;
    let name = named(&update.name)?;
    let Some((remote, branch)) = followed(&top, name)? else { return Err(format!("{name} は、追いかけているリモートのブランチがありません。")) };
    let Err(said) = plain(&top, &["fetch", &remote, &format!("{branch}:refs/heads/{name}")]) else { return answer(true) };
    if said.contains("non-fast-forward") {
        return Err(format!("{name} はリモートと枝分かれしているので、進めるだけでは最新にできません。切り替えてから、マージかリベースをしてください。"));
    }
    Err(said.trim().to_string())
}

#[derive(Deserialize)]
struct Destination {
    remote: String,
    /// The branch's name there, made when there is none.
    branch: String,
    /// Has the branch follow it from now on.
    follow: bool,
}

#[derive(Deserialize)]
struct Push {
    root: String,
    name: String,
    /// Where it is sent; left out, where it follows.
    #[serde(default)]
    to: Option<Destination>,
}

/// Sends a branch, checked out or not, where it is told to, or to the one it follows, or to the
/// usual remote as a new one it then follows. One the remote has moved on from is refused, never written over.
fn push(push: Push) -> Answer {
    let top = repository(&push.root)?;
    let name = named(&push.name)?;
    let own = format!("refs/heads/{name}");
    if let Some(to) = &push.to {
        let there = format!("{own}:refs/heads/{}", named(&to.branch)?);
        let mut args = vec!["push"];
        if to.follow {
            args.push("-u");
        }
        args.extend([named(&to.remote)?, there.as_str()]);
        git(&top, &args, None)?;
        return answer(true);
    }
    match followed(&top, name)? {
        Some((remote, branch)) => git(&top, &["push", &remote, &format!("{own}:{branch}")], None)?,
        None => git(&top, &["push", "-u", &origin::usual(&top)?, &format!("{own}:{own}")], None)?,
    };
    answer(true)
}

#[derive(Deserialize)]
struct Target {
    name: String,
    /// A remote's branch, deleted there.
    remote: bool,
}

#[derive(Deserialize)]
struct Delete {
    root: String,
    branches: Vec<Target>,
    /// Deletes a local branch even when its commits are in no other branch.
    force: bool,
}

/// A branch that was not deleted, and why.
#[derive(Serialize)]
struct Refused {
    name: String,
    remote: bool,
    /// Whether it was held back only because its commits are in no other branch, which `force` overrides.
    unmerged: bool,
    reason: String,
}

fn delete_one(top: &Path, target: &Target, force: bool) -> Result<(), String> {
    let name = named(&target.name)?;
    if target.remote {
        let (remote, branch) = split(top, name)?;
        return plain(top, &["push", &remote, "--delete", &format!("refs/heads/{branch}")]);
    }
    plain(top, &["branch", if force { "-D" } else { "-d" }, name])
}

/// Deletes each branch it can; the ones it could not, each with why.
fn delete(delete: Delete) -> Answer {
    let top = repository(&delete.root)?;
    let refused: Vec<Refused> = delete
        .branches
        .iter()
        .filter_map(|target| {
            let reason = delete_one(&top, target, delete.force).err()?;
            Some(Refused { name: target.name.clone(), remote: target.remote, unmerged: !target.remote && reason.contains("not fully merged"), reason })
        })
        .collect();
    answer(refused)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::git::tests::{diverged, head, read, repo, save, sh};

    fn ask(name: &str, top: &Path, mut args: Value) -> Answer {
        args["root"] = json!(top.to_string_lossy());
        call(name, args)
    }

    fn go(top: &Path, name: &str, changes: &str) -> Value {
        ask("branch.checkout", top, json!({ "name": name, "create": false, "from": null, "remote": false, "changes": changes })).unwrap()
    }

    fn here(top: &Path) -> String {
        sh(top, &["rev-parse", "--abbrev-ref", "HEAD"])
    }

    /// A repository whose `origin` is another folder, with `main` pushed there.
    fn remoted() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
        let (folder, top, _) = repo();
        let remote = tempfile::tempdir().unwrap();
        sh(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        sh(&top, &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        sh(&top, &["push", "-q", "-u", "origin", "main"]);
        (folder, remote, top)
    }

    fn found(top: &Path, name: &str) -> Option<Value> {
        ask("branch.list", top, json!({})).unwrap().as_array().unwrap().iter().find(|branch| branch["name"] == name).cloned()
    }

    #[test]
    fn reads_branches_and_how_far_each_is_from_what_it_follows() {
        let output = "refs/heads/main\x1fmain\x1fabc1234\x1forigin/main\x1f[ahead 2, behind 1]\x1f1700000000\x1f*\x1f/work\x1fAdd a thing\n\
refs/heads/old\x1fold\x1fdef5678\x1forigin/old\x1f[gone]\x1f1600000000\x1f \x1f/other\x1fOld\n\
refs/remotes/origin/HEAD\x1forigin\x1fabc1234\x1f\x1f\x1f1700000000\x1f \x1f\x1fAdd a thing\n\
refs/remotes/origin/main\x1forigin/main\x1fabc1234\x1f\x1f\x1f1700000000\x1f \x1f\x1fAdd a thing\n";
        let branches = parse_branches(output);
        assert_eq!(branches.iter().map(|branch| branch.name.as_str()).collect::<Vec<_>>(), vec!["main", "old", "origin/main"]);
        assert!(branches[0].current && (branches[0].ahead, branches[0].behind) == (2, 1));
        assert!(branches[1].gone && !branches[1].current);
        assert_eq!((branches[0].worktree.as_deref(), branches[1].worktree.as_deref()), (None, Some("/other")));
        assert!(branches[2].remote);
    }

    #[test]
    fn says_which_branches_the_main_one_holds_already() {
        let (_folder, top, _) = repo();
        sh(&top, &["branch", "done"]);
        sh(&top, &["switch", "-q", "-c", "open"]);
        save(&top, "b.txt", "b\n", "not merged");
        let merged = |name: &str| found(&top, name).unwrap()["merged"].clone();
        assert_eq!((merged("done"), merged("open"), merged("main")), (json!(true), json!(false), json!(false)));
    }

    #[test]
    fn checks_out_a_commit_with_no_branch_and_a_branch_by_its_name() {
        let (_folder, top, first) = repo();
        save(&top, "a.txt", "two\n", "second");
        go(&top, &first, "keep");
        assert_eq!((head(&top), here(&top)), (first, "HEAD".to_string()));
        go(&top, "main", "keep");
        assert_eq!(here(&top), "main");
    }

    #[test]
    fn takes_changes_along_when_nothing_is_in_their_way_and_names_the_files_when_something_is() {
        let (_folder, top, _, _) = diverged();
        std::fs::write(top.join("new.txt"), "new\n").unwrap();
        assert_eq!(go(&top, "side", "keep")["blocked"], json!([]));
        assert_eq!((here(&top).as_str(), read(&top, "new.txt").as_str()), ("side", "new\n"));
        std::fs::write(top.join("a.txt"), "mine\n").unwrap();
        assert_eq!(go(&top, "main", "keep")["blocked"], json!(["a.txt"]));
        assert_eq!((here(&top).as_str(), read(&top, "a.txt").as_str()), ("side", "mine\n"));
    }

    #[test]
    fn leaves_changes_put_aside_on_the_branch_left() {
        let (_folder, top, _, _) = diverged();
        std::fs::write(top.join("a.txt"), "mine\n").unwrap();
        std::fs::write(top.join("new.txt"), "new\n").unwrap();
        assert_eq!(go(&top, "side", "leave"), json!({ "blocked": [], "aside": true, "conflicted": false }));
        assert_eq!((here(&top).as_str(), read(&top, "a.txt").as_str()), ("side", "side\n"));
        assert!(!top.join("new.txt").exists());
        assert!(sh(&top, &["stash", "list"]).contains("on main") || sh(&top, &["stash", "list"]).contains("main"));
    }

    #[test]
    fn carries_changes_staged_as_they_were_and_says_when_they_conflict() {
        let (_folder, top, _, _) = diverged();
        std::fs::write(top.join("new.txt"), "new\n").unwrap();
        sh(&top, &["add", "new.txt"]);
        assert_eq!(go(&top, "side", "carry"), json!({ "blocked": [], "aside": false, "conflicted": false }));
        assert_eq!(sh(&top, &["diff", "--cached", "--name-only"]), "new.txt");
        sh(&top, &["reset", "-q", "--hard"]);
        std::fs::write(top.join("a.txt"), "mine\n").unwrap();
        assert_eq!(go(&top, "main", "carry"), json!({ "blocked": [], "aside": true, "conflicted": true }));
        assert!(read(&top, "a.txt").contains("<<<<<<<"));
        assert!(!sh(&top, &["stash", "list"]).is_empty());
    }

    #[test]
    fn puts_changes_back_when_the_branch_could_not_be_left_and_touches_no_older_stash() {
        let (_folder, top, _, _) = diverged();
        std::fs::write(top.join("a.txt"), "older\n").unwrap();
        sh(&top, &["stash", "push", "-q", "-m", "older"]);
        // With nothing to put aside, what was put aside before stays there.
        assert_eq!(go(&top, "side", "carry"), json!({ "blocked": [], "aside": false, "conflicted": false }));
        assert_eq!(sh(&top, &["stash", "list"]).lines().count(), 1);
        std::fs::write(top.join("a.txt"), "mine\n").unwrap();
        assert!(ask("branch.checkout", &top, json!({ "name": "nowhere", "create": false, "from": null, "remote": false, "changes": "leave" })).is_err());
        assert_eq!((here(&top).as_str(), read(&top, "a.txt").as_str()), ("side", "mine\n"));
        assert_eq!(sh(&top, &["stash", "list"]).lines().count(), 1);
    }

    #[test]
    fn renames_a_branch_and_changes_what_it_follows() {
        let (_folder, _remote, top) = remoted();
        sh(&top, &["branch", "old"]);
        ask("branch.rename", &top, json!({ "name": "old", "to": "feature/new" })).unwrap();
        assert!(found(&top, "old").is_none());
        ask("branch.follow", &top, json!({ "name": "feature/new", "upstream": "origin/main" })).unwrap();
        assert_eq!(found(&top, "feature/new").unwrap()["upstream"], json!("origin/main"));
        ask("branch.follow", &top, json!({ "name": "feature/new", "upstream": null })).unwrap();
        assert_eq!(found(&top, "feature/new").unwrap()["upstream"], Value::Null);
        assert!(ask("branch.rename", &top, json!({ "name": "main", "to": "-D" })).is_err());
    }

    #[test]
    fn brings_a_branch_up_to_date_without_checking_it_out_unless_it_has_parted() {
        let (_folder, _remote, top) = remoted();
        let first = head(&top);
        let second = save(&top, "a.txt", "two\n", "second");
        sh(&top, &["push", "-q"]);
        sh(&top, &["switch", "-q", "-c", "work"]);
        sh(&top, &["branch", "-q", "-f", "main", &first]);
        ask("branch.update", &top, json!({ "name": "main" })).unwrap();
        assert_eq!((sh(&top, &["rev-parse", "main"]), here(&top)), (second, "work".to_string()));
        sh(&top, &["switch", "-q", "main"]);
        sh(&top, &["reset", "-q", "--hard", &first]);
        let own = save(&top, "c.txt", "c\n", "parted");
        sh(&top, &["switch", "-q", "work"]);
        assert!(ask("branch.update", &top, json!({ "name": "main" })).unwrap_err().contains("枝分かれ"));
        assert_eq!(sh(&top, &["rev-parse", "main"]), own);
        assert!(ask("branch.update", &top, json!({ "name": "work" })).is_err());
    }

    #[test]
    fn sends_a_branch_not_checked_out_and_checks_out_one_of_the_remote() {
        let (_folder, remote, top) = remoted();
        sh(&top, &["branch", "feature/x"]);
        ask("branch.push", &top, json!({ "name": "feature/x" })).unwrap();
        assert_eq!(sh(remote.path(), &["rev-parse", "feature/x"]), head(&top));
        assert_eq!(found(&top, "feature/x").unwrap()["upstream"], json!("origin/feature/x"));
        sh(&top, &["branch", "-q", "-D", "feature/x"]);
        ask("branch.checkout", &top, json!({ "name": "origin/feature/x", "create": false, "from": null, "remote": true })).unwrap();
        assert_eq!(here(&top), "feature/x");
    }

    #[test]
    fn sends_a_branch_to_another_remote_and_name_and_follows_it_only_when_told_to() {
        let (_folder, _remote, top) = remoted();
        let other = tempfile::tempdir().unwrap();
        sh(other.path(), &["init", "-q", "--bare", "-b", "main"]);
        sh(&top, &["remote", "add", "fork", &other.path().to_string_lossy()]);
        ask("branch.push", &top, json!({ "name": "main", "to": { "remote": "fork", "branch": "try/it", "follow": false } })).unwrap();
        assert_eq!(sh(other.path(), &["rev-parse", "try/it"]), head(&top));
        assert_eq!(found(&top, "main").unwrap()["upstream"], json!("origin/main"));
        ask("branch.push", &top, json!({ "name": "main", "to": { "remote": "fork", "branch": "try/it", "follow": true } })).unwrap();
        assert_eq!(found(&top, "main").unwrap()["upstream"], json!("fork/try/it"));
        // Where the remote's has commits of its own, it is not written over.
        let ahead = save(&top, "b.txt", "b\n", "ahead");
        ask("branch.push", &top, json!({ "name": "main" })).unwrap();
        sh(&top, &["reset", "-q", "--hard", "HEAD~1"]);
        save(&top, "c.txt", "c\n", "parted");
        assert!(ask("branch.push", &top, json!({ "name": "main" })).is_err());
        assert_eq!(sh(other.path(), &["rev-parse", "try/it"]), ahead);
        assert!(ask("branch.push", &top, json!({ "name": "main", "to": { "remote": "--force", "branch": "x", "follow": false } })).is_err());
    }

    #[test]
    fn deletes_branches_here_and_on_the_remote_and_says_which_were_held_back() {
        let (_folder, remote, top) = remoted();
        for name in ["done", "gone"] {
            sh(&top, &["branch", name]);
            sh(&top, &["push", "-q", "origin", name]);
        }
        sh(&top, &["switch", "-q", "-c", "open"]);
        save(&top, "b.txt", "b\n", "only here");
        sh(&top, &["switch", "-q", "main"]);
        let wanted = json!([{ "name": "done", "remote": false }, { "name": "origin/gone", "remote": true }, { "name": "open", "remote": false }, { "name": "main", "remote": false }]);
        let refused = ask("branch.delete", &top, json!({ "branches": wanted, "force": false })).unwrap();
        let held: Vec<(&str, bool)> = refused.as_array().unwrap().iter().map(|one| (one["name"].as_str().unwrap(), one["unmerged"].as_bool().unwrap())).collect();
        assert_eq!(held, vec![("open", true), ("main", false)]);
        assert!(found(&top, "done").is_none() && found(&top, "gone").is_some() && found(&top, "origin/gone").is_none());
        assert_eq!(sh(remote.path(), &["branch", "--list", "gone"]), "");
        ask("branch.delete", &top, json!({ "branches": [{ "name": "open", "remote": false }], "force": true })).unwrap();
        assert!(found(&top, "open").is_none());
    }
}
