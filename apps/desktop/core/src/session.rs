//! The agent's own record of a session. Claude Code keeps each session as one file of JSON lines
//! under its projects folder, named by the session's id, and goes on from whichever one it is
//! told to resume. The app reads a session's record and writes a session of its own beside it,
//! under a new id, which the agent then resumes: that is how what an answer leaves for the
//! answers after it (the harness's carry) reaches an agent whose context the app does not hold.
//! The core only reads and writes the file; which lines stay is the screen's to say.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::json;

use crate::{answer, Answer};

/// The largest record read: one larger is gone on with as it is.
const READ_LIMIT: u64 = 256 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Read {
    session: String,
}

#[derive(Deserialize)]
pub struct Write {
    /// The session the new one is written beside.
    from: String,
    /// The new session's id.
    session: String,
    text: String,
}

/// Whether a session's id is one: letters, digits and hyphens, so it names a file and nothing else.
fn named(session: &str) -> bool {
    !session.is_empty() && session.len() <= 64 && session.chars().all(|character| character.is_ascii_alphanumeric() || character == '-')
}

/// Where Claude Code keeps what it keeps: `CLAUDE_CONFIG_DIR`, or `.claude` in the home folder.
fn home() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".claude")).ok_or_else(|| "ホームフォルダが分かりません".to_string())
}

/// The file a session is recorded in, under whichever project's folder holds it.
fn find(projects: &Path, session: &str) -> Result<PathBuf, String> {
    if !named(session) {
        return Err("セッションの名前が正しくありません".to_string());
    }
    let name = format!("{session}.jsonl");
    let entries = fs::read_dir(projects).map_err(|error| format!("エージェントの記録を読めません: {error}"))?;
    for entry in entries.flatten() {
        let file = entry.path().join(&name);
        if file.is_file() {
            return Ok(file);
        }
    }
    Err("このセッションの記録が見つかりません".to_string())
}

fn read_in(projects: &Path, read: Read) -> Answer {
    let file = find(projects, &read.session)?;
    let size = fs::metadata(&file).map_err(|error| error.to_string())?.len();
    if size > READ_LIMIT {
        return Err("セッションの記録が大きすぎます".to_string());
    }
    let text = fs::read_to_string(&file).map_err(|error| format!("セッションの記録を読めません: {error}"))?;
    answer(json!({ "text": text }))
}

fn write_in(projects: &Path, write: Write) -> Answer {
    if !named(&write.session) {
        return Err("セッションの名前が正しくありません".to_string());
    }
    let from = find(projects, &write.from)?;
    let file = from.with_file_name(format!("{}.jsonl", write.session));
    if file.exists() {
        return Err("同じ名前のセッションがもうあります".to_string());
    }
    // Written whole under another name first, so the agent never resumes half a record.
    let partial = file.with_extension("jsonl.partial");
    fs::write(&partial, write.text).map_err(|error| format!("セッションの記録を書けません: {error}"))?;
    fs::rename(&partial, &file).map_err(|error| format!("セッションの記録を書けません: {error}"))?;
    answer(true)
}

/// A session's record, as its text.
pub fn read(read: Read) -> Answer {
    read_in(&home()?.join("projects"), read)
}

/// Writes a new session's record beside the one it was made from. The one it was made from stays as it is.
pub fn write(write: Write) -> Answer {
    write_in(&home()?.join("projects"), write)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_new_session_beside_the_one_it_was_made_from_and_reads_it_back() {
        let projects = tempfile::tempdir().unwrap();
        let project = projects.path().join("-Users-me-work");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("aaaa-1111.jsonl"), "{\"type\":\"user\"}\n").unwrap();

        let read = read_in(projects.path(), Read { session: "aaaa-1111".to_string() }).unwrap();
        assert_eq!(read["text"], "{\"type\":\"user\"}\n");

        write_in(projects.path(), Write { from: "aaaa-1111".to_string(), session: "bbbb-2222".to_string(), text: "{\"type\":\"assistant\"}\n".to_string() }).unwrap();
        assert_eq!(fs::read_to_string(project.join("bbbb-2222.jsonl")).unwrap(), "{\"type\":\"assistant\"}\n");
        // The session it was made from is left as it was, and a session is never written over.
        assert_eq!(fs::read_to_string(project.join("aaaa-1111.jsonl")).unwrap(), "{\"type\":\"user\"}\n");
        assert!(write_in(projects.path(), Write { from: "aaaa-1111".to_string(), session: "bbbb-2222".to_string(), text: String::new() }).is_err());
    }

    #[test]
    fn refuses_a_name_that_is_not_a_session_and_a_session_it_does_not_hold() {
        let projects = tempfile::tempdir().unwrap();
        fs::create_dir_all(projects.path().join("p")).unwrap();
        fs::write(projects.path().join("p").join("aaaa.jsonl"), "").unwrap();
        assert!(read_in(projects.path(), Read { session: "../p/aaaa".to_string() }).is_err());
        assert!(read_in(projects.path(), Read { session: "zzzz".to_string() }).is_err());
        assert!(write_in(projects.path(), Write { from: "aaaa".to_string(), session: "../../x".to_string(), text: String::new() }).is_err());
    }
}
