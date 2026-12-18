//! Git, by running `git` itself and reading what it prints: what a person does in a terminal and
//! what the app does are then the same commands on the same repository, with nothing kept apart.
//!
//! Every command takes the project's folder (`root`) and runs at the top of its repository; the
//! paths it answers with are from that top, as git names them.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{answer, arguments, process, Answer};

/// The largest patch the app is handed whole; a larger one is cut there and said to be cut.
const PATCH_LIMIT: usize = 3 * 1024 * 1024;

/// The tree with nothing in it, which a repository's first commit is compared against.
pub const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "git.status" => status(arguments(args)?),
        "git.diff" => diff(arguments(args)?),
        "git.stage" => paths(arguments(args)?, &["add", "-A", "--"]),
        "git.unstage" => paths(arguments(args)?, &["reset", "-q", "--"]),
        "git.discard" => discard(arguments(args)?),
        "git.apply" => apply(arguments(args)?),
        "git.commit" => commit(arguments(args)?),
        "git.log" => log(arguments(args)?),
        "git.message" => message(arguments(args)?),
        "git.range_files" => range_files(arguments(args)?),
        "git.range_diff" => range_diff(arguments(args)?),
        "git.branches" => branches(arguments(args)?),
        "git.checkout" => checkout(arguments(args)?),
        "git.branch_delete" => branch_delete(arguments(args)?),
        "git.base" => base(arguments(args)?),
        "git.fetch" => remote(arguments(args)?, &["fetch", "--all", "--prune"]),
        "git.pull" => remote(arguments(args)?, &["pull", "--ff-only"]),
        "git.push" => push(arguments(args)?),
        "git.stash" => remote(arguments(args)?, &["stash", "push", "--include-untracked"]),
        "git.stash_pop" => remote(arguments(args)?, &["stash", "pop"]),
        "git.init" => remote_at(arguments(args)?, &["init"]),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Deserialize)]
struct Root {
    root: String,
}

/// The top of the repository the folder is in, or None when it is in none.
fn top(root: &str) -> Option<PathBuf> {
    let output = process::run("git", Path::new(root), &["rev-parse", "--show-toplevel"], None).ok()?;
    if output.code != 0 {
        return None;
    }
    Some(PathBuf::from(output.text().trim_end_matches('\n')))
}

fn repository(root: &str) -> Result<PathBuf, String> {
    top(root).ok_or_else(|| "このフォルダは git のリポジトリではありません。".to_string())
}

/// Runs git to its end; what it printed, or what it said went wrong.
fn git(top: &Path, args: &[&str], input: Option<&[u8]>) -> Result<process::Output, String> {
    let output = process::run("git", top, args, input)?;
    if output.code != 0 {
        let said = if output.stderr.is_empty() { output.text().trim().to_string() } else { output.stderr.clone() };
        return Err(if said.is_empty() { format!("git {} が失敗しました。", args.first().copied().unwrap_or_default()) } else { said });
    }
    Ok(output)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[derive(Serialize, Default)]
struct Status {
    repository: bool,
    /// The top of the repository, which every path is from.
    top: String,
    /// The branch checked out; None when HEAD is detached.
    branch: Option<String>,
    oid: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    /// What git is in the middle of: `merge`, `rebase`, `cherry-pick`, or `revert`.
    state: Option<&'static str>,
    files: Vec<Change>,
}

#[derive(Serialize, Debug, PartialEq)]
struct Change {
    path: String,
    /// The path it was renamed or copied from.
    orig: Option<String>,
    /// The staged change as git writes it (`M`, `A`, `D`, `R`, `C`), `.` for none, `?` for a file git does not track.
    index: String,
    /// The change not yet staged, written the same way.
    work: String,
    conflicted: bool,
}

/// Reads `git status --porcelain=v2 --branch -z`.
fn parse_status(output: &[u8], status: &mut Status) {
    let mut records = output.split(|byte| *byte == 0).map(text);
    while let Some(record) = records.next() {
        if let Some(header) = record.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => status.oid = Some(value.to_string()),
                "branch.head" if value != "(detached)" => status.branch = Some(value.to_string()),
                "branch.upstream" => status.upstream = Some(value.to_string()),
                "branch.ab" => {
                    let mut counts = value.split(' ');
                    status.ahead = counts.next().and_then(|count| count.trim_start_matches('+').parse().ok()).unwrap_or(0);
                    status.behind = counts.next().and_then(|count| count.trim_start_matches('-').parse().ok()).unwrap_or(0);
                }
                _ => {}
            }
            continue;
        }
        let kind = record.chars().next();
        let change = match kind {
            Some('1') => {
                let fields: Vec<&str> = record.splitn(9, ' ').collect();
                let (Some(xy), Some(path)) = (fields.get(1), fields.get(8)) else { continue };
                Change { path: (*path).to_string(), orig: None, index: xy[..1].to_string(), work: xy[1..2].to_string(), conflicted: false }
            }
            Some('2') => {
                let fields: Vec<&str> = record.splitn(10, ' ').collect();
                let orig = records.next();
                let (Some(xy), Some(path)) = (fields.get(1), fields.get(9)) else { continue };
                Change { path: (*path).to_string(), orig, index: xy[..1].to_string(), work: xy[1..2].to_string(), conflicted: false }
            }
            Some('u') => {
                let fields: Vec<&str> = record.splitn(11, ' ').collect();
                let (Some(xy), Some(path)) = (fields.get(1), fields.get(10)) else { continue };
                Change { path: (*path).to_string(), orig: None, index: xy[..1].to_string(), work: xy[1..2].to_string(), conflicted: true }
            }
            Some('?') => Change { path: record[2..].to_string(), orig: None, index: "?".to_string(), work: "?".to_string(), conflicted: false },
            _ => continue,
        };
        status.files.push(change);
    }
}

/// What git is in the middle of, by the files it leaves in its own folder while it is.
fn state(top: &Path) -> Option<&'static str> {
    let output = process::run("git", top, &["rev-parse", "--absolute-git-dir"], None).ok()?;
    let folder = PathBuf::from(output.text().trim_end_matches('\n'));
    if folder.join("rebase-merge").exists() || folder.join("rebase-apply").exists() {
        return Some("rebase");
    }
    if folder.join("MERGE_HEAD").exists() {
        return Some("merge");
    }
    if folder.join("CHERRY_PICK_HEAD").exists() {
        return Some("cherry-pick");
    }
    if folder.join("REVERT_HEAD").exists() {
        return Some("revert");
    }
    None
}

fn status(root: Root) -> Answer {
    let Some(top) = top(&root.root) else { return answer(Status::default()) };
    let output = git(&top, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], None)?;
    let mut status = Status { repository: true, top: top.to_string_lossy().into_owned(), state: state(&top), ..Status::default() };
    parse_status(&output.stdout, &mut status);
    answer(status)
}

#[derive(Serialize)]
struct Patch {
    patch: String,
    /// Whether the patch was too large and is cut short.
    truncated: bool,
}

fn patch(bytes: &[u8]) -> Answer {
    if bytes.len() <= PATCH_LIMIT {
        return answer(Patch { patch: text(bytes), truncated: false });
    }
    let mut end = PATCH_LIMIT;
    while end > 0 && bytes[end] != b'\n' {
        end -= 1;
    }
    answer(Patch { patch: text(&bytes[..end]), truncated: true })
}

#[derive(Deserialize)]
struct Diff {
    root: String,
    path: String,
    orig: Option<String>,
    /// The staged change rather than the one not yet staged.
    staged: bool,
    /// A file git does not track, shown as all added.
    untracked: bool,
}

/// A file git does not track, as a patch that adds all of it. `git diff --no-index` ends with 1 when the two differ, which they always do.
fn untracked_patch(top: &Path, path: &str) -> Answer {
    let output = process::run("git", top, &["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", path], None)?;
    if output.code > 1 {
        return Err(output.stderr);
    }
    patch(&output.stdout)
}

fn diff(diff: Diff) -> Answer {
    let top = repository(&diff.root)?;
    if diff.untracked {
        return untracked_patch(&top, &diff.path);
    }
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "-M"];
    if diff.staged {
        args.push("--cached");
    }
    args.push("--");
    if let Some(orig) = &diff.orig {
        args.push(orig);
    }
    args.push(&diff.path);
    patch(&git(&top, &args, None)?.stdout)
}

#[derive(Deserialize)]
struct Paths {
    root: String,
    paths: Vec<String>,
}

fn paths(paths: Paths, command: &[&str]) -> Answer {
    if paths.paths.is_empty() {
        return answer(true);
    }
    let top = repository(&paths.root)?;
    let mut args: Vec<&str> = command.to_vec();
    args.extend(paths.paths.iter().map(String::as_str));
    git(&top, &args, None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Discard {
    root: String,
    /// Files git tracks, put back as they are staged.
    tracked: Vec<String>,
    /// Files git does not track, which are deleted.
    untracked: Vec<String>,
}

fn discard(discard: Discard) -> Answer {
    let top = repository(&discard.root)?;
    if !discard.tracked.is_empty() {
        let mut args = vec!["restore", "--worktree", "--"];
        args.extend(discard.tracked.iter().map(String::as_str));
        git(&top, &args, None)?;
    }
    if !discard.untracked.is_empty() {
        let mut args = vec!["clean", "-f", "-q", "--"];
        args.extend(discard.untracked.iter().map(String::as_str));
        git(&top, &args, None)?;
    }
    answer(true)
}

#[derive(Deserialize)]
struct Apply {
    root: String,
    patch: String,
    /// To what is staged rather than to the files.
    cached: bool,
    /// Taken out rather than put in.
    reverse: bool,
}

/// Applies part of a change, which is how one hunk or a few lines are staged, unstaged, or thrown away.
fn apply(apply: Apply) -> Answer {
    let top = repository(&apply.root)?;
    let mut args = vec!["apply", "--whitespace=nowarn", "--recount"];
    if apply.cached {
        args.push("--cached");
    }
    if apply.reverse {
        args.push("--reverse");
    }
    args.push("-");
    git(&top, &args, Some(apply.patch.as_bytes()))?;
    answer(true)
}

#[derive(Deserialize)]
struct Commit {
    root: String,
    message: String,
    /// Replaces the last commit rather than adding one; with no message, the last one's is kept.
    amend: bool,
}

fn commit(commit: Commit) -> Answer {
    let top = repository(&commit.root)?;
    let message = commit.message.trim();
    if message.is_empty() && !commit.amend {
        return Err("コミットメッセージを書いてください。".to_string());
    }
    let mut args = vec!["commit", "-q"];
    if commit.amend {
        args.push("--amend");
    }
    if message.is_empty() {
        args.push("--no-edit");
        git(&top, &args, None)?;
        return answer(true);
    }
    args.extend(["-F", "-"]);
    git(&top, &args, Some(message.as_bytes()))?;
    answer(true)
}

#[derive(Deserialize)]
struct Log {
    root: String,
    limit: u32,
    skip: u32,
    /// Every branch's commits rather than only those HEAD reaches.
    all: bool,
    /// Only commits that changed this path.
    path: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
struct Entry {
    hash: String,
    parents: Vec<String>,
    author: String,
    email: String,
    /// Seconds since 1970.
    time: i64,
    /// The branches and tags at the commit, as git names them (`HEAD -> main`, `origin/main`, `tag: v1`).
    refs: Vec<String>,
    subject: String,
}

const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e";

fn parse_log(output: &str) -> Vec<Entry> {
    output
        .split('\x1e')
        .filter_map(|record| {
            let fields: Vec<&str> = record.trim_start_matches('\n').split('\x1f').collect();
            let [hash, parents, author, email, time, refs, subject] = fields[..] else { return None };
            Some(Entry {
                hash: hash.to_string(),
                parents: parents.split(' ').filter(|parent| !parent.is_empty()).map(str::to_string).collect(),
                author: author.to_string(),
                email: email.to_string(),
                time: time.parse().unwrap_or(0),
                refs: refs.split(", ").filter(|name| !name.is_empty()).map(str::to_string).collect(),
                subject: subject.to_string(),
            })
        })
        .collect()
}

fn log(log: Log) -> Answer {
    let top = repository(&log.root)?;
    let limit = format!("--max-count={}", log.limit.clamp(1, 2000));
    let skip = format!("--skip={}", log.skip);
    let mut args = vec!["log", "--date-order", LOG_FORMAT, &limit, &skip];
    if log.all {
        args.extend(["--exclude=refs/stash", "--all"]);
    }
    if let Some(path) = &log.path {
        args.extend(["--", path]);
    }
    let output = process::run("git", &top, &args, None)?;
    // A repository with no commit yet has no log, which is not a failure.
    if output.code != 0 {
        return answer(Vec::<Entry>::new());
    }
    answer(parse_log(&output.text()))
}

#[derive(Deserialize)]
struct Hash {
    root: String,
    hash: String,
}

/// A commit's whole message.
fn message(hash: Hash) -> Answer {
    let top = repository(&hash.root)?;
    answer(git(&top, &["show", "-s", "--format=%B", &hash.hash], None)?.text().trim_end().to_string())
}

#[derive(Deserialize)]
struct Range {
    root: String,
    from: String,
    /// The commit compared to; left out, the files as they are now.
    to: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
struct Changed {
    path: String,
    orig: Option<String>,
    /// `A`, `M`, `D`, `R`, `C`, or `T`.
    status: String,
    /// Lines added and removed; None for a file that is not text.
    added: Option<u32>,
    removed: Option<u32>,
    /// A file git does not track yet, counted as added when comparing to the files as they are.
    untracked: bool,
}

/// Reads `git diff --name-status -z`.
fn parse_names(output: &[u8]) -> Vec<Changed> {
    let mut fields = output.split(|byte| *byte == 0).map(text);
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        let Some(kind) = status.chars().next() else { continue };
        let Some(first) = fields.next() else { break };
        let (path, orig) = if matches!(kind, 'R' | 'C') { (fields.next().unwrap_or_default(), Some(first)) } else { (first, None) };
        changes.push(Changed { path, orig, status: kind.to_string(), added: None, removed: None, untracked: false });
    }
    changes
}

/// Reads `git diff --numstat -z` into the counts of each path.
fn parse_counts(output: &[u8]) -> Vec<(String, Option<u32>, Option<u32>)> {
    let mut fields = output.split(|byte| *byte == 0).map(text);
    let mut counts = Vec::new();
    while let Some(record) = fields.next() {
        let mut parts = record.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        // A rename's paths follow as two fields of their own, the new one last.
        let path = if path.is_empty() {
            fields.next();
            fields.next().unwrap_or_default()
        } else {
            path.to_string()
        };
        counts.push((path, added.parse().ok(), removed.parse().ok()));
    }
    counts
}

fn range_args<'a>(range: &'a Range, option: &'a str) -> Vec<&'a str> {
    let mut args = vec!["diff", option, "-z", "-M", range.from.as_str()];
    if let Some(to) = &range.to {
        args.push(to);
    }
    args
}

/// The files that differ between two commits, or between a commit and the files as they are now.
fn range_files(range: Range) -> Answer {
    let top = repository(&range.root)?;
    let mut changes = parse_names(&git(&top, &range_args(&range, "--name-status"), None)?.stdout);
    let counts = parse_counts(&git(&top, &range_args(&range, "--numstat"), None)?.stdout);
    for change in &mut changes {
        if let Some((_, added, removed)) = counts.iter().find(|(path, _, _)| *path == change.path) {
            change.added = *added;
            change.removed = *removed;
        }
    }
    if range.to.is_none() {
        let others = git(&top, &["ls-files", "-z", "--others", "--exclude-standard"], None)?;
        for path in others.stdout.split(|byte| *byte == 0).filter(|path| !path.is_empty()) {
            changes.push(Changed { path: text(path), orig: None, status: "A".to_string(), added: None, removed: None, untracked: true });
        }
    }
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    answer(changes)
}

#[derive(Deserialize)]
struct RangeDiff {
    root: String,
    from: String,
    to: Option<String>,
    path: String,
    orig: Option<String>,
    untracked: bool,
}

fn range_diff(diff: RangeDiff) -> Answer {
    let top = repository(&diff.root)?;
    if diff.untracked {
        return untracked_patch(&top, &diff.path);
    }
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "-M", diff.from.as_str()];
    if let Some(to) = &diff.to {
        args.push(to);
    }
    args.push("--");
    if let Some(orig) = &diff.orig {
        args.push(orig);
    }
    args.push(&diff.path);
    patch(&git(&top, &args, None)?.stdout)
}

#[derive(Serialize, Debug, PartialEq)]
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
    subject: String,
}

const BRANCH_FORMAT: &str = "--format=%(refname)%1f%(refname:short)%1f%(objectname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:unix)%1f%(HEAD)%1f%(subject)";

/// The number after `word` in git's `[ahead 2, behind 1]`.
fn tracked(track: &str, word: &str) -> u32 {
    let Some(at) = track.find(word) else { return 0 };
    track[at + word.len()..].trim_start().chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0)
}

fn parse_branches(output: &str) -> Vec<Branch> {
    output
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.splitn(8, '\x1f').collect();
            let [full, name, hash, upstream, track, time, head, subject] = fields[..] else { return None };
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
                subject: subject.to_string(),
            })
        })
        .collect()
}

fn branches(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let output = git(&top, &["for-each-ref", "--sort=-committerdate", BRANCH_FORMAT, "refs/heads", "refs/remotes"], None)?;
    answer(parse_branches(&output.text()))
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
}

fn checkout(checkout: Checkout) -> Answer {
    let top = repository(&checkout.root)?;
    if checkout.create {
        let mut args = vec!["switch", "-c", checkout.name.as_str()];
        if let Some(from) = &checkout.from {
            args.push(from);
        }
        git(&top, &args, None)?;
        return answer(true);
    }
    if checkout.remote {
        let local = checkout.name.split_once('/').map_or(checkout.name.as_str(), |(_, local)| local);
        let exists = process::run("git", &top, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{local}")], None)?.code == 0;
        if exists {
            git(&top, &["switch", local], None)?;
        } else {
            git(&top, &["switch", "--track", &checkout.name], None)?;
        }
        return answer(true);
    }
    git(&top, &["switch", &checkout.name], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct BranchDelete {
    root: String,
    name: String,
    /// Deletes it even when its commits are in no other branch.
    force: bool,
}

fn branch_delete(delete: BranchDelete) -> Answer {
    let top = repository(&delete.root)?;
    git(&top, &["branch", if delete.force { "-D" } else { "-d" }, &delete.name], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Base {
    root: String,
    /// The branch to compare with; left out, the repository's main one.
    with: Option<String>,
}

#[derive(Serialize)]
struct Based {
    /// The branch compared with, or None when the repository has no main branch to name.
    branch: Option<String>,
    /// Where the current branch left it.
    fork: Option<String>,
}

fn exists(top: &Path, name: &str) -> bool {
    process::run("git", top, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")], None).is_ok_and(|output| output.code == 0)
}

/// The repository's main branch: the one its remote names, or the first of the usual names there is.
fn main_branch(top: &Path) -> Option<String> {
    let named = process::run("git", top, &["symbolic-ref", "--short", "--quiet", "refs/remotes/origin/HEAD"], None).ok()?;
    let name = named.text().trim().to_string();
    if named.code == 0 && !name.is_empty() && exists(top, &name) {
        return Some(name);
    }
    ["origin/main", "origin/master", "main", "master", "origin/develop", "develop"].into_iter().find(|name| exists(top, name)).map(str::to_string)
}

/// The branch the current one is compared with, and the commit where the two parted.
fn base(base: Base) -> Answer {
    let top = repository(&base.root)?;
    let branch = base.with.filter(|name| exists(&top, name)).or_else(|| main_branch(&top));
    let fork = branch.as_ref().and_then(|name| {
        let output = process::run("git", &top, &["merge-base", name, "HEAD"], None).ok()?;
        (output.code == 0).then(|| output.text().trim().to_string())
    });
    answer(Based { branch, fork })
}

/// A command that talks to a remote or moves the whole tree, answered with what git said.
fn remote(root: Root, args: &[&str]) -> Answer {
    let top = repository(&root.root)?;
    let output = git(&top, args, None)?;
    answer(format!("{}\n{}", output.text().trim(), output.stderr).trim().to_string())
}

/// The same, run in the folder itself, for one that is not a repository yet.
fn remote_at(root: Root, args: &[&str]) -> Answer {
    let output = git(Path::new(&root.root), args, None)?;
    answer(output.text().trim().to_string())
}

#[derive(Deserialize)]
struct Push {
    root: String,
    /// Replaces the remote's branch, unless someone else has pushed to it since it was last fetched.
    force: bool,
}

fn push(push: Push) -> Answer {
    let top = repository(&push.root)?;
    let branch = git(&top, &["rev-parse", "--abbrev-ref", "HEAD"], None)?.text().trim().to_string();
    if branch == "HEAD" {
        return Err("ブランチをチェックアウトしていないので push できません。".to_string());
    }
    let follows = process::run("git", &top, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], None)?.code == 0;
    let mut args = vec!["push"];
    if push.force {
        args.push("--force-with-lease");
    }
    if !follows {
        args.extend(["-u", "origin", branch.as_str()]);
    }
    let output = git(&top, &args, None)?;
    answer(format!("{}\n{}", output.text().trim(), output.stderr).trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_status_with_a_rename_a_conflict_and_a_path_with_spaces() {
        let output = b"# branch.oid 1234\0# branch.head feature/x\0# branch.upstream origin/feature/x\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaaa bbbb src/a file.ts\0\
2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.ts\0old name.ts\0\
u UU N... 100644 100644 100644 100644 aaaa bbbb cccc both.ts\0\
? notes/todo.md\0";
        let mut status = Status::default();
        parse_status(output, &mut status);

        assert_eq!(status.branch.as_deref(), Some("feature/x"));
        assert_eq!(status.upstream.as_deref(), Some("origin/feature/x"));
        assert_eq!((status.ahead, status.behind), (2, 1));
        assert_eq!(
            status.files,
            vec![
                Change { path: "src/a file.ts".into(), orig: None, index: ".".into(), work: "M".into(), conflicted: false },
                Change { path: "new name.ts".into(), orig: Some("old name.ts".into()), index: "R".into(), work: ".".into(), conflicted: false },
                Change { path: "both.ts".into(), orig: None, index: "U".into(), work: "U".into(), conflicted: true },
                Change { path: "notes/todo.md".into(), orig: None, index: "?".into(), work: "?".into(), conflicted: false },
            ]
        );
    }

    #[test]
    fn reads_a_detached_head_of_a_repository_with_no_commit() {
        let mut status = Status::default();
        parse_status(b"# branch.oid (initial)\0# branch.head (detached)\0", &mut status);
        assert_eq!((status.oid, status.branch), (None, None));
    }

    #[test]
    fn reads_a_log_entry_with_two_parents_and_refs() {
        let entries = parse_log("aaa\x1fbbb ccc\x1fKen\x1fken@example.com\x1f1700000000\x1fHEAD -> main, origin/main, tag: v1\x1fMerge, with a comma\x1e\nddd\x1f\x1fKen\x1fken@example.com\x1f1600000000\x1f\x1ffirst\x1e\n");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].parents, vec!["bbb", "ccc"]);
        assert_eq!(entries[0].refs, vec!["HEAD -> main", "origin/main", "tag: v1"]);
        assert_eq!(entries[0].subject, "Merge, with a comma");
        assert!(entries[1].parents.is_empty() && entries[1].refs.is_empty());
    }

    #[test]
    fn reads_the_files_of_a_range_with_a_rename() {
        let changes = parse_names(b"M\0src/a.ts\0R087\0old.ts\0new.ts\0D\0gone.ts\0");
        assert_eq!(changes.iter().map(|change| (change.status.as_str(), change.path.as_str(), change.orig.as_deref())).collect::<Vec<_>>(), vec![("M", "src/a.ts", None), ("R", "new.ts", Some("old.ts")), ("D", "gone.ts", None)]);
        let counts = parse_counts(b"3\t1\tsrc/a.ts\x002\t0\t\0old.ts\0new.ts\0-\t-\timage.png\0");
        assert_eq!(counts, vec![("src/a.ts".to_string(), Some(3), Some(1)), ("new.ts".to_string(), Some(2), Some(0)), ("image.png".to_string(), None, None)]);
    }

    #[test]
    fn reads_branches_and_how_far_each_is_from_what_it_follows() {
        let output = "refs/heads/main\x1fmain\x1fabc1234\x1forigin/main\x1f[ahead 2, behind 1]\x1f1700000000\x1f*\x1fAdd a thing\n\
refs/heads/old\x1fold\x1fdef5678\x1forigin/old\x1f[gone]\x1f1600000000\x1f \x1fOld\n\
refs/remotes/origin/HEAD\x1forigin\x1fabc1234\x1f\x1f\x1f1700000000\x1f \x1fAdd a thing\n\
refs/remotes/origin/main\x1forigin/main\x1fabc1234\x1f\x1f\x1f1700000000\x1f \x1fAdd a thing\n";
        let branches = parse_branches(output);
        assert_eq!(branches.iter().map(|branch| branch.name.as_str()).collect::<Vec<_>>(), vec!["main", "old", "origin/main"]);
        assert!(branches[0].current && (branches[0].ahead, branches[0].behind) == (2, 1));
        assert!(branches[1].gone && !branches[1].current);
        assert!(branches[2].remote);
    }
}
