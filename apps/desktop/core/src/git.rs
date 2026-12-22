//! Git, by running `git` itself and reading what it prints: what a person does in a terminal and
//! what the app does are then the same commands on the same repository, with nothing kept apart.
//!
//! Every command takes the project's folder (`root`) and runs at the top of its repository; the
//! paths it answers with are from that top, as git names them.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{answer, arguments, conflict, origin, process, Answer};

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
        "git.merge" => merge(arguments(args)?),
        "git.rebase" => rebase(arguments(args)?),
        "git.cherry_pick" => pick(arguments(args)?, &["cherry-pick"]),
        "git.revert" => pick(arguments(args)?, &["revert", "--no-edit"]),
        "git.reset" => reset(arguments(args)?),
        "git.continue" => resume(arguments(args)?, "--continue"),
        "git.abort" => resume(arguments(args)?, "--abort"),
        "git.mark" => mark(arguments(args)?),
        "git.undo" => undo(arguments(args)?),
        "git.stashes" => stashes(arguments(args)?),
        "git.stash_at" => stash_at(arguments(args)?),
        "git.blame" => blame(arguments(args)?),
        "git.base" => base(arguments(args)?),
        "git.fetch" => remote(arguments(args)?, &["fetch", "--all", "--prune"]),
        "git.pull" => pull(arguments(args)?),
        "git.push" => push(arguments(args)?),
        "git.stash" => remote(arguments(args)?, &["stash", "push", "--include-untracked"]),
        "git.stash_pop" => remote(arguments(args)?, &["stash", "pop"]),
        "git.conflict" => conflict::read(arguments(args)?),
        "git.resolve" => conflict::resolve(arguments(args)?),
        "git.settle" => conflict::settle(arguments(args)?),
        "git.blob" => blob(arguments(args)?),
        "git.ignore" => ignore(arguments(args)?),
        "git.untrack" => untrack(arguments(args)?),
        "git.restore" => restore(arguments(args)?),
        "git.init" => remote_at(arguments(args)?, &["init"]),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Deserialize)]
pub(crate) struct Root {
    pub(crate) root: String,
}

/// The top of the repository the folder is in, or None when it is in none.
fn top(root: &str) -> Option<PathBuf> {
    let output = process::run("git", Path::new(root), &["rev-parse", "--show-toplevel"], None).ok()?;
    if output.code != 0 {
        return None;
    }
    Some(PathBuf::from(output.text().trim_end_matches('\n')))
}

pub(crate) fn repository(root: &str) -> Result<PathBuf, String> {
    top(root).ok_or_else(|| "このフォルダは git のリポジトリではありません。".to_string())
}

/// Runs git to its end; what it printed, or what it said went wrong.
pub(crate) fn git(top: &Path, args: &[&str], input: Option<&[u8]>) -> Result<process::Output, String> {
    let output = process::run("git", top, args, input)?;
    if output.code != 0 {
        let said = if output.stderr.is_empty() { output.text().trim().to_string() } else { output.stderr.clone() };
        return Err(if said.is_empty() { format!("git {} が失敗しました。", args.first().copied().unwrap_or_default()) } else { said });
    }
    Ok(output)
}

pub(crate) fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[derive(Serialize, Default)]
pub(crate) struct Status {
    repository: bool,
    /// The top of the repository, which every path is from.
    top: String,
    /// The branch checked out; None when HEAD is detached.
    pub(crate) branch: Option<String>,
    oid: Option<String>,
    upstream: Option<String>,
    pub(crate) ahead: u32,
    pub(crate) behind: u32,
    /// What git is in the middle of: `merge`, `rebase`, `cherry-pick`, `revert`, or `am` (commits read from a patch).
    state: Option<&'static str>,
    pub(crate) files: Vec<Change>,
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Change {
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
pub(crate) fn parse_status(output: &[u8], status: &mut Status) {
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
pub(crate) fn state(top: &Path) -> Option<&'static str> {
    let output = process::run("git", top, &["rev-parse", "--absolute-git-dir"], None).ok()?;
    let folder = PathBuf::from(output.text().trim_end_matches('\n'));
    // The same folder is used by a rebase of the older kind and by commits read from a patch.
    if folder.join("rebase-apply/applying").exists() {
        return Some("am");
    }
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
    /// Leaves out changes of nothing but white space.
    #[serde(default)]
    blank: bool,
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
    if diff.blank {
        args.push("-w");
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
    /// Only commits whose message or author holds these words, whatever their case.
    search: Option<String>,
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

/// The commits whose message holds the words and those whose author does, as one list, newest first.
/// Git has no "either" between the two, so each is asked for and the answers are put together.
fn searched(top: &Path, log: &Log, words: &str) -> Answer {
    let reach = format!("--max-count={}", log.limit.clamp(1, 2000) + log.skip);
    let mut found: Vec<Entry> = Vec::new();
    for by in [format!("--grep={words}"), format!("--author={words}")] {
        let mut args = vec!["log", "--date-order", LOG_FORMAT, &reach, "-i", "--fixed-strings", &by];
        if log.all {
            args.extend(["--exclude=refs/stash", "--all"]);
        }
        if let Some(path) = &log.path {
            args.extend(["--", path]);
        }
        let output = process::run("git", top, &args, None)?;
        if output.code != 0 {
            continue;
        }
        for entry in parse_log(&output.text()) {
            if !found.iter().any(|known| known.hash == entry.hash) {
                found.push(entry);
            }
        }
    }
    found.sort_by(|a, b| b.time.cmp(&a.time));
    answer(found.into_iter().skip(log.skip as usize).take(log.limit.clamp(1, 2000) as usize).collect::<Vec<_>>())
}

fn log(log: Log) -> Answer {
    let top = repository(&log.root)?;
    if let Some(words) = log.search.as_deref().map(str::trim).filter(|words| !words.is_empty()) {
        return searched(&top, &log, words);
    }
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
    /// Counts no change of nothing but white space.
    #[serde(default)]
    blank: bool,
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
    if range.blank {
        args.push("-w");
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
    #[serde(default)]
    blank: bool,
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
    if diff.blank {
        args.push("-w");
    }
    args.push("--");
    if let Some(orig) = &diff.orig {
        args.push(orig);
    }
    args.push(&diff.path);
    patch(&git(&top, &args, None)?.stdout)
}

/// Runs a command that makes commits or moves the branch, answered with what git said. No editor
/// is waited on: a message git would have opened one for is taken as git wrote it. Git's advice on
/// what to type next at a conflict is left out, since the screen is where it is continued or aborted.
pub(crate) fn unattended(top: &Path, args: &[&str]) -> Answer {
    unattended_with(top, args, &[])
}

/// The same, with what else git and the programs it starts are told by their environment.
pub(crate) fn unattended_with(top: &Path, args: &[&str], environment: &[(&str, &str)]) -> Answer {
    let output = process::command("git", top)
        .args(["-c", "advice.mergeConflict=false", "-c", "advice.resolveConflict=false"])
        .args(args)
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .envs(environment.iter().copied())
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("git を起動できませんでした: {error}"))?;
    // A stop at a conflict names the files on one stream and what went wrong on the other.
    let said = format!("{}\n{}", text(&output.stdout).trim(), text(&output.stderr).trim()).trim().to_string();
    if !output.status.success() {
        return Err(if said.is_empty() { format!("git {} が失敗しました。", args.first().copied().unwrap_or_default()) } else { said });
    }
    answer(said)
}

/// A commit or branch as the screen names it; one that begins with `-` git would read as an option.
pub(crate) fn named(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.starts_with('-') {
        return Err(format!("コミットやブランチの名前として使えません: {name}"));
    }
    Ok(name)
}

#[derive(Deserialize)]
struct Onto {
    root: String,
    /// The branch or commit the current branch is merged with, or rebased onto.
    target: String,
}

/// Merges into the branch checked out. A conflict stops it there, to be continued or aborted.
fn merge(onto: Onto) -> Answer {
    let top = repository(&onto.root)?;
    unattended(&top, &["merge", "--no-edit", named(&onto.target)?])
}

/// Moves the commits of the branch checked out onto the target.
fn rebase(onto: Onto) -> Answer {
    let top = repository(&onto.root)?;
    unattended(&top, &["rebase", named(&onto.target)?])
}

/// Whether the commit is a merge, which is picked or reverted as its change from its first parent.
fn merged(top: &Path, hash: &str) -> bool {
    process::run("git", top, &["rev-list", "--parents", "-n", "1", hash], None).is_ok_and(|output| output.text().split_whitespace().count() > 2)
}

/// Cherry-picks a commit onto the branch checked out, or reverts it there.
fn pick(hash: Hash, command: &[&str]) -> Answer {
    let top = repository(&hash.root)?;
    let commit = named(&hash.hash)?;
    let mut args = command.to_vec();
    if merged(&top, commit) {
        args.extend(["-m", "1"]);
    }
    args.push(commit);
    unattended(&top, &args)
}

#[derive(Deserialize)]
struct Reset {
    root: String,
    hash: String,
    /// `soft` keeps what the commits changed staged, `mixed` keeps it in the files, `hard` throws it away with every change not committed.
    mode: String,
}

/// Moves the branch checked out back to a commit.
fn reset(reset: Reset) -> Answer {
    let top = repository(&reset.root)?;
    let mode = match reset.mode.as_str() {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        other => return Err(format!("知らないリセットの種類です: {other}")),
    };
    unattended(&top, &["reset", mode, named(&reset.hash)?])
}

/// Continues or aborts what git is in the middle of (`--continue`, `--abort`).
fn resume(root: Root, how: &str) -> Answer {
    let top = repository(&root.root)?;
    let Some(state) = state(&top) else { return Err("途中の操作はありません。".to_string()) };
    unattended(&top, &[state, how])
}

#[derive(Deserialize)]
struct Mark {
    root: String,
    /// Keeps the changes not committed too, for something that throws them away (a hard reset).
    snapshot: bool,
}

#[derive(Serialize)]
struct Marked {
    head: String,
    branch: Option<String>,
    /// The changes not committed, as a commit no branch holds; None when there are none or they were not asked for.
    snapshot: Option<String>,
}

/// Where the branch is before something moves it, so that it can be put back there (`git.undo`).
fn mark(mark: Mark) -> Answer {
    let top = repository(&mark.root)?;
    let head = git(&top, &["rev-parse", "HEAD"], None)?.text().trim().to_string();
    let named = process::run("git", &top, &["symbolic-ref", "--short", "--quiet", "HEAD"], None)?;
    let branch = (named.code == 0).then(|| named.text().trim().to_string());
    let snapshot = if mark.snapshot { Some(git(&top, &["stash", "create"], None)?.text().trim().to_string()).filter(|hash| !hash.is_empty()) } else { None };
    answer(Marked { head, branch, snapshot })
}

#[derive(Deserialize)]
struct Undo {
    root: String,
    /// The branch that was moved, and where it was before and after: nothing is undone once it has moved again.
    branch: String,
    before: String,
    after: String,
    /// `soft` and `mixed` put back a reset of that kind; `keep` puts the files back too, and stops rather than lose a change made since.
    mode: String,
    snapshot: Option<String>,
}

/// Puts the branch back where a mark found it, with the changes the mark kept.
fn undo(undo: Undo) -> Answer {
    let top = repository(&undo.root)?;
    if state(&top).is_some() {
        return Err("途中の操作があるので、取り消せません。".to_string());
    }
    let branch = git(&top, &["rev-parse", "--abbrev-ref", "HEAD"], None)?.text().trim().to_string();
    let head = git(&top, &["rev-parse", "HEAD"], None)?.text().trim().to_string();
    if branch != undo.branch || head != undo.after {
        return Err("そのあとにブランチが動いたので、取り消せません。".to_string());
    }
    let mode = match undo.mode.as_str() {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "keep" => "--keep",
        other => return Err(format!("知らない取り消しの種類です: {other}")),
    };
    unattended(&top, &["reset", mode, named(&undo.before)?])?;
    if let Some(snapshot) = &undo.snapshot {
        unattended(&top, &["stash", "apply", "--index", named(snapshot)?])?;
    }
    answer(true)
}

/// The changes put aside, newest first, each as the commit git keeps it in: its first parent is where it was made.
fn stashes(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let output = process::run("git", &top, &["stash", "list", LOG_FORMAT], None)?;
    if output.code != 0 {
        return answer(Vec::<Entry>::new());
    }
    answer(parse_log(&output.text()))
}

#[derive(Deserialize)]
struct StashAt {
    root: String,
    /// The commit of the changes put aside; their place in the list moves as others come and go.
    hash: String,
    /// `apply` keeps them in the list, `pop` takes them out of it, `drop` throws them away.
    action: String,
}

fn stash_at(stash: StashAt) -> Answer {
    let top = repository(&stash.root)?;
    let action = match stash.action.as_str() {
        "apply" => "apply",
        "pop" => "pop",
        "drop" => "drop",
        other => return Err(format!("知らない操作です: {other}")),
    };
    let listed = git(&top, &["stash", "list", "--format=%H"], None)?.text();
    let Some(index) = listed.lines().position(|hash| hash == stash.hash) else { return Err("その退避は、もうありません。".to_string()) };
    unattended(&top, &["stash", action, &format!("stash@{{{index}}}")])
}

#[derive(Deserialize)]
struct Blame {
    root: String,
    path: String,
}

#[derive(Serialize, Debug, PartialEq, Default)]
struct Author {
    hash: String,
    author: String,
    /// Seconds since 1970.
    time: i64,
    summary: String,
}

#[derive(Serialize, Debug, PartialEq, Default)]
struct Blamed {
    /// The commits the file's lines come from; a hash of zeros is the changes not committed.
    commits: Vec<Author>,
    /// For each line of the file, in order, which of the commits it comes from.
    lines: Vec<usize>,
}

/// Reads `git blame --porcelain`: a commit is described where it first appears, and each line of the file follows a tab.
fn parse_blame(output: &str) -> Blamed {
    let mut blamed = Blamed::default();
    let mut current: Option<usize> = None;
    for line in output.lines() {
        if line.starts_with('\t') {
            if let Some(at) = current {
                blamed.lines.push(at);
            }
            continue;
        }
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        if key.len() >= 40 && key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            let known = blamed.commits.iter().position(|commit| commit.hash == key);
            current = Some(known.unwrap_or_else(|| {
                blamed.commits.push(Author { hash: key.to_string(), ..Author::default() });
                blamed.commits.len() - 1
            }));
            continue;
        }
        let Some(commit) = current.and_then(|at| blamed.commits.get_mut(at)) else { continue };
        match key {
            "author" => commit.author = value.to_string(),
            "author-time" => commit.time = value.parse().unwrap_or(0),
            "summary" => commit.summary = value.to_string(),
            _ => {}
        }
    }
    blamed
}

/// Which commit each line of a file comes from, the file as it is on the disk.
fn blame(blame: Blame) -> Answer {
    let top = repository(&blame.root)?;
    answer(parse_blame(&git(&top, &["blame", "--porcelain", "--", &blame.path], None)?.text()))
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

pub(crate) fn exists(top: &Path, name: &str) -> bool {
    process::run("git", top, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")], None).is_ok_and(|output| output.code == 0)
}

/// The repository's main branch: the one its remote names, or the first of the usual names there is.
pub(crate) fn main_branch(top: &Path) -> Option<String> {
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

/// How what the remote has is brought in when both sides have commits of their own.
#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Pulling {
    /// Only goes forward; nothing is done when the two have parted.
    #[default]
    Forward,
    Merge,
    Rebase,
}

#[derive(Deserialize)]
struct Pull {
    root: String,
    #[serde(default)]
    how: Pulling,
}

#[derive(Serialize)]
struct Pulled {
    /// Whether the branch and the one it follows have parted, so that going forward was not enough and nothing was brought in.
    parted: bool,
}

/// Whether both the branch checked out and the one it follows have commits the other does not.
fn parted(top: &Path) -> bool {
    let Ok(output) = process::run("git", top, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], None) else { return false };
    let counts: Vec<u32> = output.text().split_whitespace().filter_map(|count| count.parse().ok()).collect();
    matches!(counts[..], [ahead, behind] if ahead > 0 && behind > 0)
}

/// Brings in what the followed branch has. What the person's own settings say of pulling is passed over for what was asked.
fn pull(pull: Pull) -> Answer {
    let top = repository(&pull.root)?;
    let done = match pull.how {
        Pulling::Forward => unattended(&top, &["pull", "--no-rebase", "--ff-only"]),
        Pulling::Merge => unattended(&top, &["pull", "--no-rebase", "--ff", "--no-edit"]),
        Pulling::Rebase => unattended(&top, &["pull", "--rebase"]),
    };
    // The remote was asked by then, so where the two stand is known here.
    if done.is_err() && pull.how == Pulling::Forward && parted(&top) {
        return answer(Pulled { parted: true });
    }
    done?;
    answer(Pulled { parted: false })
}

/// The largest file handed over as it is, to be drawn.
const BLOB_LIMIT: usize = 25 * 1024 * 1024;

/// Where a file is read from.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum From {
    Work,
    Index,
    Commit(String),
}

#[derive(Deserialize)]
struct Blob {
    root: String,
    path: String,
    from: From,
}

#[derive(Serialize)]
struct Held {
    /// The file in base64; None when it is too large.
    data: Option<String>,
    size: usize,
}

/// A file as it is, or was, whatever it holds; null where there is none.
fn blob(blob: Blob) -> Answer {
    let top = repository(&blob.root)?;
    let named = match &blob.from {
        From::Work => None,
        From::Index => Some(format!(":{}", blob.path)),
        From::Commit(hash) => Some(format!("{}:{}", self::named(hash)?, blob.path)),
    };
    let bytes = match named {
        None => std::fs::read(top.join(&blob.path)).ok(),
        // With the filters a checkout goes through, so that a file kept elsewhere (LFS) is the file and not the note of where it is.
        Some(name) => Some(process::run("git", &top, &["cat-file", "--filters", &name], None)?).filter(|output| output.code == 0).map(|output| output.stdout),
    };
    let Some(bytes) = bytes else { return answer(Value::Null) };
    let size = bytes.len();
    answer(Held { data: (size <= BLOB_LIMIT).then(|| BASE64.encode(&bytes)), size })
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Ignored {
    /// This one file.
    File,
    /// Every file whose name ends as this one's does.
    Extension,
    /// This one folder.
    Folder,
}

#[derive(Deserialize)]
struct Ignore {
    root: String,
    path: String,
    kind: Ignored,
}

/// A name as `.gitignore` takes it literally.
fn literal(name: &str) -> String {
    let mut written = String::new();
    for letter in name.chars() {
        if matches!(letter, '*' | '?' | '[' | '\\') {
            written.push('\\');
        }
        written.push(letter);
    }
    // White space at the end of a line is dropped unless it is written as meant.
    let kept = written.trim_end_matches(' ').len();
    format!("{}{}", &written[..kept], "\\ ".repeat(written.len() - kept))
}

fn ignoring(path: &str, kind: Ignored) -> Result<String, String> {
    match kind {
        Ignored::File => Ok(format!("/{}", literal(path))),
        Ignored::Folder => Ok(format!("/{}/", literal(path.trim_end_matches('/')))),
        Ignored::Extension => {
            let extension = Path::new(path).extension().and_then(|extension| extension.to_str()).ok_or("拡張子がないファイルです。")?;
            Ok(format!("*.{}", literal(extension)))
        }
    }
}

/// Adds a line to the `.gitignore` at the top of the repository; the line, whether it was added or there already.
fn ignore(ignore: Ignore) -> Answer {
    let top = repository(&ignore.root)?;
    let line = ignoring(&ignore.path, ignore.kind)?;
    let file = top.join(".gitignore");
    let before = match std::fs::read_to_string(&file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!(".gitignore を読めませんでした: {error}")),
    };
    if before.lines().any(|known| known == line) {
        return answer(line);
    }
    let between = if before.is_empty() || before.ends_with('\n') { "" } else { "\n" };
    std::fs::write(&file, format!("{before}{between}{line}\n")).map_err(|error| format!(".gitignore に書けませんでした: {error}"))?;
    answer(line)
}

#[derive(Deserialize)]
struct Untrack {
    root: String,
    /// A file, or a folder with all that is in it.
    path: String,
}

/// Has git track a file no longer, the file itself left where it is.
fn untrack(untrack: Untrack) -> Answer {
    let top = repository(&untrack.root)?;
    git(&top, &["--literal-pathspecs", "rm", "-r", "-q", "--cached", "--", &untrack.path], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Restore {
    root: String,
    hash: String,
    path: String,
}

/// Puts a file back as a commit has it, staged. What it holds now is written over.
fn restore(restore: Restore) -> Answer {
    let top = repository(&restore.root)?;
    git(&top, &["--literal-pathspecs", "checkout", "-q", named(&restore.hash)?, "--", &restore.path], None)?;
    answer(true)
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
    let usual = if follows { String::new() } else { origin::usual(&top)? };
    if !follows {
        args.extend(["-u", usual.as_str(), branch.as_str()]);
    }
    let output = git(&top, &args, None)?;
    answer(format!("{}\n{}", output.text().trim(), output.stderr).trim().to_string())
}

#[cfg(test)]
pub(crate) mod tests {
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

    use serde_json::json;

    /// Runs git in a test's repository; what it printed.
    pub(crate) fn sh(top: &Path, args: &[&str]) -> String {
        let output = process::run("git", top, args, None).unwrap();
        assert_eq!(output.code, 0, "git {args:?}: {}", output.stderr);
        output.text().trim().to_string()
    }

    /// Writes a file and commits it; the commit's hash.
    pub(crate) fn save(top: &Path, file: &str, content: &str, subject: &str) -> String {
        std::fs::write(top.join(file), content).unwrap();
        sh(top, &["add", "-A"]);
        sh(top, &["commit", "-q", "-m", subject]);
        sh(top, &["rev-parse", "HEAD"])
    }

    /// A repository with one commit on `main`, which the machine's own git settings do not reach.
    pub(crate) fn repo() -> (tempfile::TempDir, PathBuf, String) {
        let folder = tempfile::tempdir().unwrap();
        sh(folder.path(), &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false"), ("core.hooksPath", "/dev/null"), ("rerere.enabled", "false"), ("merge.ff", "true"), ("gc.auto", "0"), ("maintenance.auto", "false")] {
            sh(folder.path(), &["config", key, value]);
        }
        let first = save(folder.path(), "a.txt", "one\n", "first");
        let top = top(&folder.path().to_string_lossy()).unwrap();
        (folder, top, first)
    }

    /// The same, where `main` and `side` have each changed the one line of `a.txt` their own way; `main` is checked out.
    pub(crate) fn diverged() -> (tempfile::TempDir, PathBuf, String, String) {
        let (folder, top, _) = repo();
        sh(&top, &["switch", "-q", "-c", "side"]);
        let side = save(&top, "a.txt", "side\n", "on side");
        sh(&top, &["switch", "-q", "main"]);
        let main = save(&top, "a.txt", "main\n", "on main");
        (folder, top, main, side)
    }

    fn ask(name: &str, top: &Path, mut args: Value) -> Answer {
        args["root"] = json!(top.to_string_lossy());
        call(name, args)
    }

    pub(crate) fn head(top: &Path) -> String {
        sh(top, &["rev-parse", "HEAD"])
    }

    fn parents(top: &Path) -> Vec<String> {
        sh(top, &["rev-list", "--parents", "-n", "1", "HEAD"]).split(' ').skip(1).map(str::to_string).collect()
    }

    pub(crate) fn read(top: &Path, file: &str) -> String {
        std::fs::read_to_string(top.join(file)).unwrap()
    }

    /// Writes the file as resolved and stages it, as the screen does.
    fn resolve(top: &Path, content: &str) {
        std::fs::write(top.join("a.txt"), content).unwrap();
        ask("git.stage", top, json!({ "paths": ["a.txt"] })).unwrap();
    }

    #[test]
    fn merges_a_branch_with_the_message_git_writes() {
        let (_folder, top, _) = repo();
        sh(&top, &["switch", "-q", "-c", "side"]);
        let side = save(&top, "b.txt", "side\n", "on side");
        sh(&top, &["switch", "-q", "main"]);
        let main = save(&top, "c.txt", "main\n", "on main");

        ask("git.merge", &top, json!({ "target": "side" })).unwrap();
        assert_eq!(parents(&top), vec![main, side]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%s"]), "Merge branch 'side'");
        assert_eq!(state(&top), None);
    }

    #[test]
    fn continues_a_merge_stopped_at_a_conflict_once_it_is_resolved() {
        let (_folder, top, main, side) = diverged();
        let said = ask("git.merge", &top, json!({ "target": "side" })).unwrap_err();
        assert!(said.contains("a.txt"), "{said}");
        assert_eq!(state(&top), Some("merge"));

        // Not while the conflict is still there.
        assert!(ask("git.continue", &top, json!({})).is_err());
        assert_eq!((state(&top), head(&top)), (Some("merge"), main.clone()));

        resolve(&top, "both\n");
        ask("git.continue", &top, json!({})).unwrap();
        assert_eq!(state(&top), None);
        assert_eq!(parents(&top), vec![main, side]);
        assert_eq!(read(&top, "a.txt"), "both\n");
    }

    #[test]
    fn aborts_a_merge_stopped_at_a_conflict() {
        let (_folder, top, main, _) = diverged();
        assert!(ask("git.merge", &top, json!({ "target": "side" })).is_err());
        ask("git.abort", &top, json!({})).unwrap();
        assert_eq!((state(&top), head(&top)), (None, main));
        assert_eq!(read(&top, "a.txt"), "main\n");
        assert_eq!(sh(&top, &["status", "--porcelain"]), "");
    }

    #[test]
    fn rebases_the_branch_and_continues_past_a_conflict() {
        let (_folder, top, main, _) = diverged();
        sh(&top, &["switch", "-q", "side"]);
        save(&top, "b.txt", "more\n", "more on side");

        assert!(ask("git.rebase", &top, json!({ "target": "main" })).is_err());
        assert_eq!(state(&top), Some("rebase"));
        assert!(ask("git.continue", &top, json!({})).is_err());
        assert_eq!(state(&top), Some("rebase"));

        resolve(&top, "both\n");
        ask("git.continue", &top, json!({})).unwrap();
        assert_eq!(state(&top), None);
        assert_eq!(sh(&top, &["rev-parse", "--abbrev-ref", "HEAD"]), "side");
        assert_eq!(sh(&top, &["log", "--format=%s", "main..HEAD"]), "more on side\non side");
        assert_eq!(sh(&top, &["merge-base", "main", "HEAD"]), main);
        assert_eq!((read(&top, "a.txt"), read(&top, "b.txt")), ("both\n".to_string(), "more\n".to_string()));
    }

    #[test]
    fn aborts_a_rebase_back_to_the_branch_as_it_was() {
        let (_folder, top, _, side) = diverged();
        sh(&top, &["switch", "-q", "side"]);
        assert!(ask("git.rebase", &top, json!({ "target": "main" })).is_err());
        ask("git.abort", &top, json!({})).unwrap();
        assert_eq!((state(&top), head(&top)), (None, side));
        assert_eq!(sh(&top, &["rev-parse", "--abbrev-ref", "HEAD"]), "side");
    }

    #[test]
    fn picks_a_commit_and_reverts_one() {
        let (_folder, top, first) = repo();
        sh(&top, &["switch", "-q", "-c", "side"]);
        let side = save(&top, "b.txt", "side\n", "on side");
        sh(&top, &["switch", "-q", "main"]);

        ask("git.cherry_pick", &top, json!({ "hash": side })).unwrap();
        assert_eq!(parents(&top), vec![first]);
        assert_eq!((sh(&top, &["log", "-1", "--format=%s"]), read(&top, "b.txt")), ("on side".to_string(), "side\n".to_string()));

        let picked = head(&top);
        ask("git.revert", &top, json!({ "hash": picked })).unwrap();
        assert_eq!(parents(&top), vec![picked]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%s"]), "Revert \"on side\"");
        assert!(!top.join("b.txt").exists());
        assert_eq!(state(&top), None);
    }

    #[test]
    fn picks_and_reverts_a_merge_as_its_change_from_its_first_parent() {
        let (_folder, top, _) = repo();
        sh(&top, &["switch", "-q", "-c", "x"]);
        save(&top, "x.txt", "x\n", "on x");
        sh(&top, &["switch", "-q", "-c", "y", "main"]);
        save(&top, "y.txt", "y\n", "on y");
        sh(&top, &["switch", "-q", "x"]);
        ask("git.merge", &top, json!({ "target": "y" })).unwrap();
        let merge = head(&top);
        assert_eq!(parents(&top).len(), 2);

        sh(&top, &["switch", "-q", "main"]);
        ask("git.cherry_pick", &top, json!({ "hash": merge })).unwrap();
        assert!(top.join("y.txt").exists() && !top.join("x.txt").exists());

        sh(&top, &["switch", "-q", "x"]);
        ask("git.revert", &top, json!({ "hash": merge })).unwrap();
        assert!(top.join("x.txt").exists() && !top.join("y.txt").exists());
    }

    #[test]
    fn stops_a_pick_and_a_revert_at_a_conflict_to_be_continued_or_aborted() {
        let (_folder, top, main, side) = diverged();
        assert!(ask("git.cherry_pick", &top, json!({ "hash": side })).is_err());
        assert_eq!(state(&top), Some("cherry-pick"));
        ask("git.abort", &top, json!({})).unwrap();
        assert_eq!((state(&top), head(&top)), (None, main.clone()));

        assert!(ask("git.cherry_pick", &top, json!({ "hash": side })).is_err());
        resolve(&top, "both\n");
        ask("git.continue", &top, json!({})).unwrap();
        assert_eq!((state(&top), parents(&top)), (None, vec![main.clone()]));
        assert_eq!(sh(&top, &["log", "-1", "--format=%s"]), "on side");

        // Taking `main`'s change back out no longer fits what the pick left in the file.
        let picked = head(&top);
        assert!(ask("git.revert", &top, json!({ "hash": main })).is_err());
        assert_eq!(state(&top), Some("revert"));
        ask("git.abort", &top, json!({})).unwrap();
        assert_eq!((state(&top), head(&top)), (None, picked.clone()));

        assert!(ask("git.revert", &top, json!({ "hash": main })).is_err());
        resolve(&top, "one\n");
        ask("git.continue", &top, json!({})).unwrap();
        assert_eq!((state(&top), parents(&top)), (None, vec![picked]));
        assert_eq!(sh(&top, &["log", "-1", "--format=%s"]), "Revert \"on main\"");
    }

    #[test]
    fn resets_the_branch_keeping_as_much_as_the_mode_says() {
        let (_folder, top, first) = repo();
        let second = save(&top, "a.txt", "two\n", "second");
        let staged = |top: &Path| sh(top, &["diff", "--cached", "--name-only"]);
        let changed = |top: &Path| sh(top, &["diff", "--name-only"]);

        ask("git.reset", &top, json!({ "hash": first, "mode": "soft" })).unwrap();
        assert_eq!((head(&top), staged(&top), read(&top, "a.txt")), (first.clone(), "a.txt".to_string(), "two\n".to_string()));

        sh(&top, &["reset", "-q", "--hard", &second]);
        ask("git.reset", &top, json!({ "hash": first, "mode": "mixed" })).unwrap();
        assert_eq!((head(&top), staged(&top), changed(&top), read(&top, "a.txt")), (first.clone(), String::new(), "a.txt".to_string(), "two\n".to_string()));

        sh(&top, &["reset", "-q", "--hard", &second]);
        std::fs::write(top.join("a.txt"), "not committed\n").unwrap();
        ask("git.reset", &top, json!({ "hash": first, "mode": "hard" })).unwrap();
        assert_eq!((head(&top), read(&top, "a.txt"), sh(&top, &["status", "--porcelain"])), (first.clone(), "one\n".to_string(), String::new()));
        assert_eq!(sh(&top, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");

        assert!(ask("git.reset", &top, json!({ "hash": second, "mode": "keep" })).is_err());
        assert!(ask("git.reset", &top, json!({ "hash": "--hard", "mode": "soft" })).is_err());
        assert_eq!(head(&top), first);
    }

    #[test]
    fn has_nothing_to_continue_or_abort_when_git_is_in_the_middle_of_nothing() {
        let (_folder, top, first) = repo();
        assert!(ask("git.continue", &top, json!({})).is_err());
        assert!(ask("git.abort", &top, json!({})).is_err());
        assert_eq!(head(&top), first);
    }

    #[test]
    fn puts_a_merge_back_where_it_began_unless_the_branch_has_moved_since() {
        let (_folder, top, _) = repo();
        sh(&top, &["switch", "-q", "-c", "side"]);
        save(&top, "b.txt", "side\n", "on side");
        sh(&top, &["switch", "-q", "main"]);
        let main = save(&top, "c.txt", "main\n", "on main");
        std::fs::write(top.join("note.txt"), "not committed\n").unwrap();

        let marked = ask("git.mark", &top, json!({ "snapshot": false })).unwrap();
        assert_eq!((marked["head"].as_str(), marked["branch"].as_str(), marked["snapshot"].as_str()), (Some(main.as_str()), Some("main"), None));
        ask("git.merge", &top, json!({ "target": "side" })).unwrap();
        let merged = head(&top);

        // Once the branch has moved again, there is nothing to put back.
        let moved = json!({ "branch": "main", "before": main, "after": main, "mode": "keep", "snapshot": null });
        assert!(ask("git.undo", &top, moved).is_err());
        assert_eq!(head(&top), merged);

        ask("git.undo", &top, json!({ "branch": "main", "before": main, "after": merged, "mode": "keep", "snapshot": null })).unwrap();
        assert_eq!(head(&top), main);
        assert!(!top.join("b.txt").exists());
        assert_eq!(read(&top, "note.txt"), "not committed\n");
    }

    #[test]
    fn puts_back_a_hard_reset_with_the_changes_it_threw_away() {
        let (_folder, top, first) = repo();
        let second = save(&top, "a.txt", "two\n", "second");
        std::fs::write(top.join("b.txt"), "staged\n").unwrap();
        sh(&top, &["add", "b.txt"]);
        std::fs::write(top.join("a.txt"), "not staged\n").unwrap();

        let marked = ask("git.mark", &top, json!({ "snapshot": true })).unwrap();
        let snapshot = marked["snapshot"].as_str().unwrap().to_string();
        ask("git.reset", &top, json!({ "hash": first, "mode": "hard" })).unwrap();
        assert_eq!((head(&top), read(&top, "a.txt"), top.join("b.txt").exists()), (first.clone(), "one\n".to_string(), false));

        ask("git.undo", &top, json!({ "branch": "main", "before": second, "after": first, "mode": "keep", "snapshot": snapshot })).unwrap();
        assert_eq!((head(&top), read(&top, "a.txt"), read(&top, "b.txt")), (second, "not staged\n".to_string(), "staged\n".to_string()));
        assert_eq!(sh(&top, &["diff", "--cached", "--name-only"]), "b.txt");
        assert_eq!(sh(&top, &["diff", "--name-only"]), "a.txt");
    }

    #[test]
    fn puts_back_a_soft_and_a_mixed_reset_and_a_rebase() {
        let (_folder, top, first) = repo();
        let second = save(&top, "a.txt", "two\n", "second");
        for mode in ["soft", "mixed"] {
            ask("git.reset", &top, json!({ "hash": first, "mode": mode })).unwrap();
            ask("git.undo", &top, json!({ "branch": "main", "before": second, "after": first, "mode": mode, "snapshot": null })).unwrap();
            assert_eq!((head(&top), sh(&top, &["status", "--porcelain"])), (second.clone(), String::new()));
        }

        sh(&top, &["switch", "-q", "-c", "side", &first]);
        let side = save(&top, "b.txt", "side\n", "on side");
        ask("git.rebase", &top, json!({ "target": "main" })).unwrap();
        let rebased = head(&top);
        assert_ne!(rebased, side);
        ask("git.undo", &top, json!({ "branch": "side", "before": side, "after": rebased, "mode": "keep", "snapshot": null })).unwrap();
        assert_eq!((head(&top), sh(&top, &["rev-parse", "--abbrev-ref", "HEAD"])), (side, "side".to_string()));
    }

    #[test]
    fn lists_the_changes_put_aside_and_applies_pops_and_drops_one_by_its_commit() {
        let (_folder, top, _) = repo();
        assert_eq!(ask("git.stashes", &top, json!({})).unwrap(), json!([]));
        std::fs::write(top.join("a.txt"), "older\n").unwrap();
        sh(&top, &["stash", "push", "-q", "-m", "older"]);
        std::fs::write(top.join("a.txt"), "newer\n").unwrap();
        sh(&top, &["stash", "push", "-q", "-m", "newer"]);

        let listed = ask("git.stashes", &top, json!({})).unwrap();
        assert_eq!((listed[0]["subject"].as_str(), listed[1]["subject"].as_str()), (Some("On main: newer"), Some("On main: older")));
        assert_eq!(listed[1]["parents"][0].as_str(), Some(head(&top).as_str()));
        let (newer, older) = (listed[0]["hash"].as_str().unwrap().to_string(), listed[1]["hash"].as_str().unwrap().to_string());

        // The older one, though it is not at the top of the list.
        ask("git.stash_at", &top, json!({ "hash": older, "action": "apply" })).unwrap();
        assert_eq!(read(&top, "a.txt"), "older\n");
        assert_eq!(ask("git.stashes", &top, json!({})).unwrap().as_array().map(Vec::len), Some(2));
        sh(&top, &["checkout", "-q", "--", "a.txt"]);

        ask("git.stash_at", &top, json!({ "hash": older, "action": "drop" })).unwrap();
        assert!(ask("git.stash_at", &top, json!({ "hash": older, "action": "apply" })).is_err());
        ask("git.stash_at", &top, json!({ "hash": newer, "action": "pop" })).unwrap();
        assert_eq!(read(&top, "a.txt"), "newer\n");
        assert_eq!(ask("git.stashes", &top, json!({})).unwrap(), json!([]));
    }

    #[test]
    fn searches_the_log_by_message_and_by_author_and_keeps_to_a_path() {
        let (_folder, top, _) = repo();
        // Dated apart: the two answers are put together by the commits' times.
        let commit = |file: &str, name: &str, date: &str, subject: &str| {
            std::fs::write(top.join(file), subject).unwrap();
            sh(&top, &["add", "-A"]);
            sh(&top, &["-c", &format!("user.name={name}"), "commit", "-q", "--date", date, "-m", subject]);
        };
        commit("b.txt", "Test", "2030-01-01T00:00:00", "Add the Parser");
        commit("c.txt", "Parsons", "2030-01-02T00:00:00", "other work");
        commit("a.txt", "Test", "2030-01-03T00:00:00", "unrelated");
        let subjects = |args: Value| -> Vec<String> {
            let mut all = json!({ "limit": 50, "skip": 0, "all": false, "path": null, "search": null });
            all.as_object_mut().unwrap().extend(args.as_object().unwrap().clone());
            ask("git.log", &top, all).unwrap().as_array().unwrap().iter().map(|entry| entry["subject"].as_str().unwrap().to_string()).collect()
        };

        assert_eq!(subjects(json!({ "search": "pars" })), vec!["other work", "Add the Parser"]);
        assert_eq!(subjects(json!({ "search": "pars", "skip": 1 })), vec!["Add the Parser"]);
        assert_eq!(subjects(json!({ "search": "nothing like it" })), Vec::<String>::new());
        assert_eq!(subjects(json!({ "path": "a.txt" })), vec!["unrelated", "first"]);
        assert_eq!(subjects(json!({ "path": "a.txt", "search": "FIRST" })), vec!["first"]);
    }

    #[test]
    fn reads_which_commit_each_line_comes_from() {
        let zeros = "0".repeat(40);
        let output = format!("{a} 1 1 2\nauthor Ken\nauthor-mail <ken@example.com>\nauthor-time 1700000000\nauthor-tz +0900\nsummary Add a thing\nfilename a.txt\n\tfirst line\n{a} 2 2\n\tauthor of nothing\n{zeros} 3 3 1\nauthor Not Committed Yet\nauthor-time 1700000100\nsummary Version of a.txt from a.txt\nfilename a.txt\n\t\n", a = "a".repeat(40));
        let blamed = parse_blame(&output);
        assert_eq!(blamed.lines, vec![0, 0, 1]);
        assert_eq!(blamed.commits[0], Author { hash: "a".repeat(40), author: "Ken".into(), time: 1_700_000_000, summary: "Add a thing".into() });
        assert_eq!(blamed.commits[1].hash, zeros);
    }

    #[test]
    fn blames_a_file_with_lines_from_two_commits_and_one_not_committed() {
        let (_folder, top, first) = repo();
        std::fs::write(top.join("a.txt"), "one\ntwo\n").unwrap();
        sh(&top, &["-c", "user.name=Other", "commit", "-q", "-am", "second"]);
        let second = head(&top);
        std::fs::write(top.join("a.txt"), "one\ntwo\nthree\n").unwrap();

        let blamed = ask("git.blame", &top, json!({ "path": "a.txt" })).unwrap();
        let of = |line: usize| blamed["commits"][blamed["lines"][line].as_u64().unwrap() as usize].clone();
        assert_eq!((of(0)["hash"].as_str(), of(0)["author"].as_str()), (Some(first.as_str()), Some("Test")));
        assert_eq!((of(1)["hash"].as_str(), of(1)["author"].as_str(), of(1)["summary"].as_str()), (Some(second.as_str()), Some("Other"), Some("second")));
        assert!(of(2)["hash"].as_str().unwrap().bytes().all(|byte| byte == b'0'));
        assert_eq!(blamed["lines"].as_array().map(Vec::len), Some(3));
    }

    /// Two clones of one remote, each with `main` following it: `(folders, here, there)`.
    fn shared() -> (Vec<tempfile::TempDir>, PathBuf, PathBuf) {
        let (folder, top, _) = repo();
        let [remote, other] = [0, 1].map(|_| tempfile::tempdir().unwrap());
        sh(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        sh(&top, &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        sh(&top, &["push", "-q", "-u", "origin", "main"]);
        sh(other.path(), &["clone", "-q", &remote.path().to_string_lossy(), "."]);
        for (key, value) in [("user.name", "Other"), ("user.email", "other@example.com"), ("commit.gpgsign", "false"), ("core.hooksPath", "/dev/null")] {
            sh(other.path(), &["config", key, value]);
        }
        let there = other.path().to_path_buf();
        (vec![folder, remote, other], top, there)
    }

    #[test]
    fn pulls_forward_and_says_when_the_two_have_parted() {
        let (_folders, top, there) = shared();
        let first = save(&there, "b.txt", "theirs\n", "theirs");
        sh(&there, &["push", "-q"]);
        // What the person's settings say does not turn one into another.
        sh(&top, &["config", "pull.rebase", "true"]);
        assert_eq!(ask("git.pull", &top, json!({})).unwrap(), json!({ "parted": false }));
        assert_eq!(head(&top), first);

        let theirs = save(&there, "b.txt", "theirs again\n", "theirs again");
        sh(&there, &["push", "-q"]);
        let mine = save(&top, "c.txt", "mine\n", "mine");
        assert_eq!(ask("git.pull", &top, json!({})).unwrap(), json!({ "parted": true }));
        assert_eq!((head(&top), state(&top)), (mine.clone(), None));

        sh(&top, &["config", "pull.ff", "only"]);
        ask("git.pull", &top, json!({ "how": "merge" })).unwrap();
        assert_eq!(parents(&top), vec![mine.clone(), theirs.clone()]);
        sh(&top, &["reset", "-q", "--hard", &mine]);
        ask("git.pull", &top, json!({ "how": "rebase" })).unwrap();
        assert_eq!((parents(&top), sh(&top, &["log", "-1", "--format=%s"])), (vec![theirs], "mine".to_string()));
    }

    #[test]
    fn fails_a_pull_that_could_not_be_asked_for_and_stops_one_at_a_conflict() {
        let (_folders, top, there) = shared();
        save(&there, "a.txt", "theirs\n", "theirs");
        sh(&there, &["push", "-q"]);
        save(&top, "a.txt", "mine\n", "mine");
        assert!(ask("git.pull", &top, json!({ "how": "merge" })).is_err());
        assert_eq!(state(&top), Some("merge"));
        ask("git.abort", &top, json!({})).unwrap();
        let (_folder, alone, _) = repo();
        assert!(ask("git.pull", &alone, json!({})).is_err());
    }

    #[test]
    fn leaves_white_space_out_of_a_change_when_asked_to() {
        let (_folder, top, first) = repo();
        std::fs::write(top.join("a.txt"), "  one\n").unwrap();
        let patch = |blank: bool| ask("git.diff", &top, json!({ "path": "a.txt", "orig": null, "staged": false, "untracked": false, "blank": blank })).unwrap()["patch"].as_str().unwrap().contains("@@");
        assert_eq!((patch(false), patch(true)), (true, false));
        let range = |blank: bool| ask("git.range_diff", &top, json!({ "from": first, "to": null, "path": "a.txt", "orig": null, "untracked": false, "blank": blank })).unwrap()["patch"].as_str().unwrap().contains("@@");
        assert_eq!((range(false), range(true)), (true, false));
    }

    #[test]
    fn reads_a_file_as_a_commit_the_index_and_the_disk_have_it() {
        let (_folder, top, first) = repo();
        std::fs::write(top.join("a.txt"), "two\n").unwrap();
        sh(&top, &["add", "a.txt"]);
        std::fs::write(top.join("a.txt"), "three\n").unwrap();
        let of = |from: Value, path: &str| ask("git.blob", &top, json!({ "path": path, "from": from })).unwrap();
        let held = |from: Value| String::from_utf8(BASE64.decode(of(from, "a.txt")["data"].as_str().unwrap()).unwrap()).unwrap();
        assert_eq!((held(json!({ "commit": first })), held(json!("index")), held(json!("work"))), ("one\n".to_string(), "two\n".to_string(), "three\n".to_string()));
        assert_eq!((of(json!("work"), "none"), of(json!("index"), "none")), (Value::Null, Value::Null));
    }

    #[test]
    fn ignores_a_file_an_extension_and_a_folder_by_what_they_are_called() {
        let (_folder, top, _) = repo();
        std::fs::write(top.join(".gitignore"), "/old").unwrap();
        std::fs::create_dir_all(top.join("out/deep")).unwrap();
        for path in ["odd [1]*.txt", "odd 1.txt", "end ", "x.log", "out/deep/y.txt"] {
            std::fs::write(top.join(path), "x\n").unwrap();
        }
        let ignore = |path: &str, kind: &str| ask("git.ignore", &top, json!({ "path": path, "kind": kind }));
        ignore("odd [1]*.txt", "file").unwrap();
        ignore("end ", "file").unwrap();
        ignore("x.log", "extension").unwrap();
        ignore("out/deep", "folder").unwrap();
        ignore("out/deep", "folder").unwrap();
        assert!(ignore("a", "extension").is_err());
        assert_eq!(read(&top, ".gitignore"), "/old\n/odd \\[1]\\*.txt\n/end\\ \n*.log\n/out/deep/\n");
        let left = sh(&top, &["ls-files", "--others", "--exclude-standard"]);
        assert_eq!(left, ".gitignore\nodd 1.txt");
    }

    #[test]
    fn stops_tracking_a_file_that_stays_and_puts_one_back_as_a_commit_has_it() {
        let (_folder, top, first) = repo();
        save(&top, "a.txt", "two\n", "second");
        std::fs::write(top.join("a.txt"), "not committed\n").unwrap();
        ask("git.restore", &top, json!({ "hash": first, "path": "a.txt" })).unwrap();
        assert_eq!((read(&top, "a.txt").as_str(), sh(&top, &["diff", "--cached", "--name-only"]).as_str()), ("one\n", "a.txt"));
        assert!(ask("git.restore", &top, json!({ "hash": first, "path": "none.txt" })).is_err());
        assert!(ask("git.restore", &top, json!({ "hash": "--force", "path": "a.txt" })).is_err());

        ask("git.untrack", &top, json!({ "path": "a.txt" })).unwrap();
        assert_eq!((read(&top, "a.txt").as_str(), sh(&top, &["ls-files"]).as_str()), ("one\n", ""));
        assert!(ask("git.untrack", &top, json!({ "path": "a.txt" })).is_err());
    }
}
