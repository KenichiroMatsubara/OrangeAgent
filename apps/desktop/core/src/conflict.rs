//! A file two sides changed in the same place: what each side has of it, one side taken for the
//! whole file, and the file as the person put it together. Git keeps the sides in its index, as
//! stages: 1 is what both began from, 2 is ours, 3 is theirs.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git::{git, repository};
use crate::{answer, process, Answer};

/// The largest file whose text is handed to the screen; a larger one is taken whole from a side.
const TEXT_LIMIT: usize = 5 * 1024 * 1024;

#[derive(Deserialize)]
pub(crate) struct At {
    root: String,
    path: String,
}

/// The file as one side has it.
#[derive(Serialize, Default, Debug, PartialEq)]
struct Side {
    /// Whether the side has the file at all; a side that deleted it does not.
    there: bool,
    /// Its text; None when it is not text or is too large.
    text: Option<String>,
}

#[derive(Serialize)]
struct Conflict {
    base: Side,
    ours: Side,
    theirs: Side,
    /// The file as it is on the disk, with git's marks where the sides differ.
    work: Side,
    /// The sides merged again with what was there before written in each mark, whatever style the person's git writes; None when git cannot.
    remade: Option<String>,
}

fn readable(bytes: Vec<u8>) -> Option<String> {
    if bytes.len() > TEXT_LIMIT || bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// The object of each stage the file has in the index, by its number less one.
fn stages(top: &Path, path: &str) -> Result<[Option<String>; 3], String> {
    let output = git(top, &["--literal-pathspecs", "ls-files", "-u", "-z", "--", path], None)?.text();
    let mut found = [None, None, None];
    for record in output.split('\0') {
        let Some((facts, name)) = record.split_once('\t') else { continue };
        let fields: Vec<&str> = facts.split(' ').collect();
        let [_, object, stage] = fields[..] else { continue };
        let Some(slot) = stage.parse::<usize>().ok().and_then(|stage| found.get_mut(stage.wrapping_sub(1))) else { continue };
        if name == path {
            *slot = Some(object.to_string());
        }
    }
    if found.iter().all(Option::is_none) {
        return Err(format!("{path} は競合していません。"));
    }
    Ok(found)
}

fn side(top: &Path, object: Option<&String>) -> Side {
    let Some(object) = object else { return Side::default() };
    let text = process::run("git", top, &["cat-file", "blob", object], None).ok().filter(|output| output.code == 0).and_then(|output| readable(output.stdout));
    Side { there: true, text }
}

/// The three sides merged again, each mark holding what was there before too. Git answers with how many marks it left.
fn remade(top: &Path, stages: &[Option<String>; 3]) -> Option<String> {
    let [Some(base), Some(ours), Some(theirs)] = stages else { return None };
    let output = process::run("git", top, &["merge-file", "-p", "--diff3", "--object-id", ours, base, theirs], None).ok()?;
    if !(0..128).contains(&output.code) {
        return None;
    }
    readable(output.stdout)
}

pub(crate) fn read(at: At) -> Answer {
    let top = repository(&at.root)?;
    let stages = stages(&top, &at.path)?;
    let [base, ours, theirs] = [0, 1, 2].map(|stage| side(&top, stages[stage].as_ref()));
    let work = match fs::read(top.join(&at.path)) {
        Ok(bytes) => Side { there: true, text: readable(bytes) },
        Err(_) => Side::default(),
    };
    answer(Conflict { remade: remade(&top, &stages), base, ours, theirs, work })
}

#[derive(Deserialize)]
pub(crate) struct Resolve {
    root: String,
    path: String,
    /// `ours` or `theirs`.
    side: String,
}

/// Takes one side for the whole file and stages it. Where that side deleted the file, it is deleted.
pub(crate) fn resolve(resolve: Resolve) -> Answer {
    let top = repository(&resolve.root)?;
    let (flag, stage) = match resolve.side.as_str() {
        "ours" => ("--ours", 1),
        "theirs" => ("--theirs", 2),
        other => return Err(format!("知らない側です: {other}")),
    };
    let path = resolve.path.as_str();
    if stages(&top, path)?[stage].is_none() {
        git(&top, &["--literal-pathspecs", "rm", "-q", "-f", "--", path], None)?;
        return answer(true);
    }
    git(&top, &["--literal-pathspecs", "checkout", "-q", flag, "--", path], None)?;
    git(&top, &["--literal-pathspecs", "add", "--", path], None)?;
    answer(true)
}

#[derive(Deserialize)]
pub(crate) struct Settle {
    root: String,
    path: String,
    /// The file as it was read: nothing is written over what someone else has written since.
    was: String,
    text: String,
    /// Stages it too, which is how git is told the conflict is over.
    stage: bool,
}

/// Writes the file as the person put it together.
pub(crate) fn settle(settle: Settle) -> Answer {
    let top = repository(&settle.root)?;
    stages(&top, &settle.path)?;
    let file = top.join(&settle.path);
    let now = fs::read(&file).map_err(|error| format!("ファイルを読めませんでした: {error}"))?;
    if now != settle.was.as_bytes() {
        return Err("読み込んだあとにファイルが変わったので、保存しませんでした。新しい内容を確かめてください。".to_string());
    }
    fs::write(&file, &settle.text).map_err(|error| format!("保存できませんでした: {error}"))?;
    if settle.stage {
        git(&top, &["--literal-pathspecs", "add", "--", &settle.path], None)?;
    }
    answer(true)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::git::call;
    use crate::git::tests::{diverged, read as text_of, save, sh};

    fn ask(name: &str, top: &Path, mut args: Value) -> Answer {
        args["root"] = json!(top.to_string_lossy());
        call(name, args)
    }

    fn unmerged(top: &Path) -> String {
        sh(top, &["ls-files", "-u"])
    }

    #[test]
    fn reads_the_three_sides_and_takes_either_for_the_whole_file() {
        for (side, content) in [("ours", "main\n"), ("theirs", "side\n")] {
            let (_folder, top, _, _) = diverged();
            assert!(ask("git.merge", &top, json!({ "target": "side" })).is_err());
            let read = ask("git.conflict", &top, json!({ "path": "a.txt" })).unwrap();
            assert_eq!((&read["base"]["text"], &read["ours"]["text"], &read["theirs"]["text"]), (&json!("one\n"), &json!("main\n"), &json!("side\n")));
            assert!(read["work"]["text"].as_str().unwrap().contains("<<<<<<<"));
            ask("git.resolve", &top, json!({ "path": "a.txt", "side": side })).unwrap();
            assert_eq!((text_of(&top, "a.txt").as_str(), unmerged(&top).as_str()), (content, ""));
            assert!(ask("git.conflict", &top, json!({ "path": "a.txt" })).is_err());
        }
    }

    #[test]
    fn takes_the_side_that_deleted_the_file_by_deleting_it() {
        for (side, there) in [("ours", true), ("theirs", false)] {
            let (_folder, top, _) = crate::git::tests::repo();
            sh(&top, &["switch", "-q", "-c", "side"]);
            sh(&top, &["rm", "-q", "a.txt"]);
            sh(&top, &["commit", "-q", "-m", "gone"]);
            sh(&top, &["switch", "-q", "main"]);
            save(&top, "a.txt", "main\n", "on main");
            assert!(ask("git.merge", &top, json!({ "target": "side" })).is_err());
            let read = ask("git.conflict", &top, json!({ "path": "a.txt" })).unwrap();
            assert_eq!((&read["ours"]["there"], &read["theirs"]["there"], &read["remade"]), (&json!(true), &json!(false), &Value::Null));
            ask("git.resolve", &top, json!({ "path": "a.txt", "side": side })).unwrap();
            assert_eq!((top.join("a.txt").exists(), unmerged(&top).as_str()), (there, ""));
        }
    }

    #[test]
    fn writes_what_was_put_together_unless_the_file_has_changed_since() {
        let (_folder, top, _, _) = diverged();
        assert!(ask("git.merge", &top, json!({ "target": "side" })).is_err());
        let was = text_of(&top, "a.txt");
        assert!(ask("git.settle", &top, json!({ "path": "a.txt", "was": "other", "text": "both\n", "stage": true })).is_err());
        assert_eq!(text_of(&top, "a.txt"), was);
        ask("git.settle", &top, json!({ "path": "a.txt", "was": was, "text": "both\n", "stage": false })).unwrap();
        assert!(!unmerged(&top).is_empty());
        ask("git.settle", &top, json!({ "path": "a.txt", "was": "both\n", "text": "both\n", "stage": true })).unwrap();
        assert_eq!((text_of(&top, "a.txt").as_str(), unmerged(&top).as_str()), ("both\n", ""));
        ask("git.continue", &top, json!({})).unwrap();
    }
}
