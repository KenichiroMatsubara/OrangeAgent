//! The last commits of the branch checked out, made again as the person arranges them: in another
//! order, one put together with the one before it, one left out, one with another message. It is
//! git's own interactive rebase, handed the list the person made in place of an editor.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::{git, named, repository, state, unattended_with};
use crate::{answer, arguments, process, Answer};

/// How many commits are made again at once; more is a history no one arranges by hand.
const LIMIT: usize = 300;

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "rework.read" => read(arguments(args)?),
        "rework.run" => run(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Deserialize)]
struct From {
    root: String,
    /// The oldest commit to be made again.
    hash: String,
}

#[derive(Serialize)]
struct Made {
    hash: String,
    author: String,
    time: i64,
    message: String,
    /// Whether a branch of a remote has it already.
    sent: bool,
}

#[derive(Serialize)]
struct Plan {
    /// Where the branch is; what is made of the plan is done only while it is still there.
    head: String,
    /// The commit all of them come after; None when the first of them is the repository's first.
    base: Option<String>,
    /// Oldest first.
    commits: Vec<Made>,
}

fn head(top: &Path) -> Result<String, String> {
    Ok(git(top, &["rev-parse", "HEAD"], None)?.text().trim().to_string())
}

fn hashes(top: &Path, args: &[&str]) -> Result<Vec<String>, String> {
    Ok(git(top, args, None)?.text().split_whitespace().map(str::to_string).collect())
}

fn planned(top: &Path, from: &str) -> Result<Plan, String> {
    let head = head(top)?;
    let line = hashes(top, &["rev-list", "--parents", "-n", "1", named(from)?])?;
    let (Some(first), parents) = (line.first().cloned(), line.get(1..).unwrap_or_default()) else { return Err("コミットが見つかりません。".to_string()) };
    if process::run("git", top, &["merge-base", "--is-ancestor", &first, &head], None)?.code != 0 {
        return Err("いまのブランチにないコミットです。".to_string());
    }
    if parents.len() > 1 {
        return Err("マージコミットは編集できません。マージより後のコミットから選んでください。".to_string());
    }
    let base = parents.first().cloned();
    let range = base.as_ref().map_or_else(|| head.clone(), |base| format!("{base}..{head}"));
    let count = git(top, &["rev-list", "--count", &range], None)?.text().trim().parse::<usize>().unwrap_or(usize::MAX);
    if count > LIMIT {
        return Err(format!("コミットが多すぎます（{count} 個）。{LIMIT} 個までです。"));
    }
    if !hashes(top, &["rev-list", "--min-parents=2", &range])?.is_empty() {
        return Err("このコミットから先頭までの間にマージがあるので、編集できません。マージより後のコミットから選んでください。".to_string());
    }
    let unsent: HashSet<String> = hashes(top, &["rev-list", &range, "--not", "--remotes"])?.into_iter().collect();
    let output = git(top, &["log", "--reverse", "--topo-order", "-z", "--format=%H%x1f%an%x1f%at%x1f%B", &range], None)?.text();
    let commits = output.split('\0').filter_map(|entry| {
        let mut fields = entry.splitn(4, '\x1f');
        let hash = fields.next().filter(|hash| !hash.is_empty())?.to_string();
        let (author, time, message) = (fields.next()?, fields.next()?, fields.next()?);
        Some(Made { sent: !unsent.contains(&hash), hash, author: author.to_string(), time: time.parse().unwrap_or(0), message: message.trim_end().to_string() })
    });
    let commits = commits.collect();
    Ok(Plan { head, base, commits })
}

fn read(from: From) -> Answer {
    let top = repository(&from.root)?;
    answer(planned(&top, &from.hash)?)
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum How {
    Keep,
    /// Put together with the one kept before it, whose message stands for both.
    Fold,
    Drop,
}

#[derive(Deserialize)]
struct Step {
    hash: String,
    how: How,
    /// The message in place of its own.
    message: Option<String>,
}

#[derive(Deserialize)]
struct Run {
    root: String,
    /// The oldest commit the plan was read from, and where the branch was then.
    from: String,
    head: String,
    /// Every commit of the plan, in the order they are to be made.
    steps: Vec<Step>,
}

/// The same commit with another message, held by no branch yet. Made before the rebase begins
/// rather than amended in the middle of it: a commit that a conflict leaves nothing of is passed
/// over by git, and an amend after it would then rewrite the message of the one before.
fn reworded(top: &Path, hash: &str, message: &str) -> Result<String, String> {
    let output = git(top, &["show", "-s", "--format=%T%x1f%P%x1f%an%x1f%ae%x1f%aI", hash], None)?.text();
    let fields: Vec<&str> = output.trim_end().split('\x1f').collect();
    let [tree, parents, author, email, date] = fields[..] else { return Err("コミットを読めませんでした。".to_string()) };
    let mut command = process::command("git", top);
    command.args(["commit-tree", tree]);
    for parent in parents.split_whitespace() {
        command.args(["-p", parent]);
    }
    if process::run("git", top, &["config", "--type=bool", "commit.gpgsign"], None)?.text().trim() == "true" {
        command.arg("-S");
    }
    let output = command
        .args(["-m", message.trim_end()])
        .env("GIT_AUTHOR_NAME", author)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_AUTHOR_DATE", date)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("git を起動できませんでした: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// The list git's rebase works through, a line to a commit.
fn list(top: &Path, plan: &Plan, steps: &[Step]) -> Result<String, String> {
    let messages: HashMap<&str, &str> = plan.commits.iter().map(|commit| (commit.hash.as_str(), commit.message.as_str())).collect();
    let mut kept = false;
    let mut lines = String::new();
    for step in steps {
        let own = messages.get(step.hash.as_str()).copied().unwrap_or_default();
        let line = match step.how {
            How::Drop => format!("drop {}\n", step.hash),
            How::Fold if !kept => return Err("いちばん古いコミットは、前のコミットにまとめられません。".to_string()),
            How::Fold => format!("fixup {}\n", step.hash),
            How::Keep => {
                kept = true;
                match step.message.as_deref().map(str::trim_end).filter(|message| *message != own) {
                    Some(message) if message.trim().is_empty() => return Err("コミットメッセージが空です。".to_string()),
                    Some(message) => format!("pick {}\n", reworded(top, &step.hash, message)?),
                    None => format!("pick {}\n", step.hash),
                }
            }
        };
        lines.push_str(&line);
    }
    if !kept {
        return Err("コミットを1つは残してください。".to_string());
    }
    Ok(lines)
}

/// Makes the commits again as the steps say. A conflict stops it there, to be continued or aborted as any rebase is.
fn run(run: Run) -> Answer {
    let top = repository(&run.root)?;
    if state(&top).is_some() {
        return Err("途中の操作を先に終えてください。".to_string());
    }
    let plan = planned(&top, &run.from)?;
    let mut asked: Vec<&str> = run.steps.iter().map(|step| step.hash.as_str()).collect();
    let mut there: Vec<&str> = plan.commits.iter().map(|commit| commit.hash.as_str()).collect();
    asked.sort_unstable();
    there.sort_unstable();
    if plan.head != run.head || asked != there {
        return Err("そのあとにブランチが動いたので、やり直してください。".to_string());
    }
    let lines = list(&top, &plan, &run.steps)?;
    // Git runs its editor with the path of its own list; this one puts ours there.
    let editor = "printf '%s' \"$DESK_REWORK\" >";
    let mut args = vec!["rebase", "-i", "--no-autosquash", "--no-update-refs", "--no-rebase-merges", "--empty=keep"];
    args.push(plan.base.as_deref().unwrap_or("--root"));
    unattended_with(&top, &args, &[("GIT_SEQUENCE_EDITOR", editor), ("DESK_REWORK", &lines)])
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::git::tests::{read as content, repo, save, sh};

    fn ask(name: &str, top: &Path, mut args: Value) -> Answer {
        args["root"] = json!(top.to_string_lossy());
        call(name, args)
    }

    /// Four commits, each of a file of its own, after the repository's first.
    fn four() -> (tempfile::TempDir, PathBuf, Vec<String>) {
        let (folder, top, _) = repo();
        let made = ["b", "c", "d", "e"].iter().map(|name| save(&top, &format!("{name}.txt"), &format!("{name}\n"), name)).collect();
        (folder, top, made)
    }

    fn work(top: &Path, from: &str, steps: Value) -> Answer {
        let head = sh(top, &["rev-parse", "HEAD"]);
        ask("rework.run", top, json!({ "from": from, "head": head.trim(), "steps": steps }))
    }

    fn step(hash: &str, how: &str, message: Option<&str>) -> Value {
        json!({ "hash": hash, "how": how, "message": message })
    }

    fn subjects(top: &Path) -> Vec<String> {
        sh(top, &["log", "--format=%s"]).trim().lines().map(str::to_string).collect()
    }

    #[test]
    fn reads_the_commits_from_one_to_the_newest_and_which_were_sent() {
        let (_folder, top, made) = four();
        sh(&top, &["update-ref", "refs/remotes/origin/main", &made[1]]);
        let plan = ask("rework.read", &top, json!({ "hash": made[1] })).unwrap();
        assert_eq!(plan["base"], json!(made[0]));
        let read: Vec<(&str, bool)> = plan["commits"].as_array().unwrap().iter().map(|commit| (commit["message"].as_str().unwrap(), commit["sent"].as_bool().unwrap())).collect();
        assert_eq!(read, [("c", true), ("d", false), ("e", false)]);
        assert!(ask("rework.read", &top, json!({ "hash": "--all" })).is_err());
    }

    #[test]
    fn reorders_folds_drops_and_rewords_and_keeps_who_wrote_each() {
        let (_folder, top, made) = four();
        sh(&top, &["commit", "-q", "--amend", "--no-edit", "--author=Other <o@example.com>", "--date=2020-01-02T03:04:05+09:00"]);
        let last = sh(&top, &["rev-parse", "HEAD"]).trim().to_string();
        let message = "it's \"d\" and b\n\n# not a comment $HOME %s";
        work(&top, &made[0], json!([step(&last, "keep", Some("e again")), step(&made[2], "keep", Some(message)), step(&made[0], "fold", None), step(&made[1], "drop", None)])).unwrap();
        assert_eq!(subjects(&top)[..2], ["it's \"d\" and b".to_string(), "e again".to_string()]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%B"]).trim_end(), message);
        assert_eq!(sh(&top, &["show", "--name-only", "--format=", "HEAD"]).split_whitespace().collect::<Vec<_>>(), ["b.txt", "d.txt"]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%an %aI", "HEAD~1"]).trim(), "Other 2020-01-02T03:04:05+09:00");
        assert!(!top.join("c.txt").exists());
    }

    #[test]
    fn makes_the_first_commit_again_and_leaves_those_unchanged_as_they_were() {
        let (_folder, top, made) = four();
        let first = sh(&top, &["rev-list", "--max-parents=0", "HEAD"]).trim().to_string();
        work(&top, &made[0], json!([step(&made[0], "keep", None), step(&made[1], "keep", None), step(&made[2], "keep", None), step(&made[3], "keep", Some("new"))])).unwrap();
        assert_eq!(sh(&top, &["rev-parse", "HEAD~1"]).trim(), made[2]);
        let last = sh(&top, &["rev-parse", "HEAD"]).trim().to_string();
        work(&top, &first, json!([step(&first, "keep", Some("root")), step(&made[0], "keep", None), step(&made[1], "fold", None), step(&made[2], "keep", None), step(&last, "keep", None)])).unwrap();
        assert_eq!(subjects(&top), ["new", "d", "b", "root"]);
    }

    #[test]
    fn rewrites_no_other_message_when_a_conflict_leaves_nothing_of_a_commit() {
        let (_folder, top, _) = repo();
        let one = save(&top, "a.txt", "1\n", "one");
        let two = save(&top, "a.txt", "2\n", "two");
        let three = save(&top, "z.txt", "z\n", "three");
        assert!(work(&top, &one, json!([step(&three, "keep", None), step(&two, "keep", Some("two again")), step(&one, "drop", None)])).is_err());
        assert_eq!(state(&top), Some("rebase"));
        sh(&top, &["checkout", "-q", "--ours", "a.txt"]);
        sh(&top, &["add", "a.txt"]);
        crate::git::call("git.continue", json!({ "root": top.to_string_lossy() })).unwrap();
        assert_eq!(state(&top), None);
        assert_eq!(subjects(&top)[0], "three");
        assert_ne!(content(&top, "a.txt"), "2\n");
    }

    #[test]
    fn refuses_a_merge_a_moved_branch_and_a_plan_that_keeps_nothing() {
        let (_folder, top, made) = four();
        assert!(work(&top, &made[3], json!([step(&made[3], "drop", None)])).is_err());
        assert!(work(&top, &made[2], json!([step(&made[2], "fold", None), step(&made[3], "keep", None)])).is_err());
        assert!(work(&top, &made[2], json!([step(&made[3], "keep", None)])).is_err());
        assert!(work(&top, &made[3], json!([step(&made[3], "keep", Some("  "))])).is_err());
        assert!(ask("rework.run", &top, json!({ "from": made[3], "head": made[2], "steps": [step(&made[3], "keep", None)] })).is_err());
        sh(&top, &["switch", "-q", "-c", "side", &made[2]]);
        save(&top, "s.txt", "s\n", "s");
        sh(&top, &["merge", "-q", "--no-edit", "main"]);
        assert!(ask("rework.read", &top, json!({ "hash": made[2] })).unwrap_err().contains("マージ"));
        assert_eq!(sh(&top, &["rev-parse", "main"]).trim(), made[3]);
    }
}
