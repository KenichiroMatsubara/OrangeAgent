//! The files a repository keeps apart with Git LFS, and whether what is on the disk is each file or
//! only the few lines that stand for it. It is read from git's attributes and the files themselves,
//! so it can be told on a machine without `git lfs`, which is when it matters most.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::git::{git, repository, Root};
use crate::{answer, arguments, process, Answer};

/// What the lines that stand for a file begin with, and more than they ever come to.
const POINTER: &[u8] = b"version https://git-lfs.github.com/spec/v1\n";
const POINTER_LIMIT: u64 = 1024;

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "large.list" => list(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Serialize)]
struct Large {
    path: String,
    /// In bytes, of the file itself even when only its pointer is here; None when it is not on the disk.
    size: Option<u64>,
    /// Whether the file itself is here rather than the lines that stand for it.
    here: bool,
}

#[derive(Serialize)]
struct Kept {
    /// Whether `git lfs` can be run on this machine.
    installed: bool,
    files: Vec<Large>,
}

/// Whether anything in the repository is said to be kept apart, which spares asking of every file when nothing is.
fn used(top: &Path) -> Result<bool, String> {
    let output = process::run("git", top, &["grep", "-q", "-I", "--untracked", "-e", "filter=lfs", "--", ":(glob)**/.gitattributes"], None)?;
    if output.code == 0 {
        return Ok(true);
    }
    let own = git(top, &["rev-parse", "--git-path", "info/attributes"], None)?.text();
    Ok(std::fs::read_to_string(top.join(own.trim_end_matches('\n'))).is_ok_and(|text| text.contains("filter=lfs")))
}

/// The paths of `git check-attr -z --stdin filter`, which answers three fields for each, that LFS keeps.
fn parse(output: &str) -> Vec<String> {
    let fields: Vec<&str> = output.split('\0').collect();
    fields.chunks_exact(3).filter(|entry| entry[2] == "lfs").map(|entry| entry[0].to_string()).collect()
}

fn look(top: &Path, path: String) -> Large {
    let file = top.join(&path);
    let Some(size) = std::fs::symlink_metadata(&file).ok().filter(|meta| meta.is_file()).map(|meta| meta.len()) else { return Large { path, size: None, here: false } };
    if size > POINTER_LIMIT {
        return Large { path, size: Some(size), here: true };
    }
    let mut bytes = Vec::new();
    let read = File::open(&file).and_then(|mut file| file.read_to_end(&mut bytes));
    if read.is_err() || !bytes.starts_with(POINTER) {
        return Large { path, size: Some(size), here: true };
    }
    let size = String::from_utf8_lossy(&bytes).lines().find_map(|line| line.strip_prefix("size ")?.parse().ok());
    Large { path, size, here: false }
}

fn list(root: Root) -> Answer {
    let top = repository(&root.root)?;
    if !used(&top)? {
        return answer(Kept { installed: false, files: Vec::new() });
    }
    let tracked = git(&top, &["ls-files", "-z"], None)?.stdout;
    let output = git(&top, &["check-attr", "-z", "--stdin", "filter"], Some(&tracked))?.text();
    let files: Vec<Large> = parse(&output).into_iter().map(|path| look(&top, path)).collect();
    let installed = process::run("git", &top, &["lfs", "version"], None).is_ok_and(|output| output.code == 0);
    answer(Kept { installed, files })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::git::tests::{repo, sh};

    #[test]
    fn tells_a_file_from_the_lines_that_stand_for_it() {
        let (_folder, top, _) = repo();
        let ask = || call("large.list", json!({ "root": top.to_string_lossy() })).unwrap();
        assert_eq!(ask()["files"], json!([]));
        std::fs::write(top.join(".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n").unwrap();
        std::fs::write(top.join("a b.bin"), "version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 12345\n").unwrap();
        std::fs::write(top.join("c.bin"), "real").unwrap();
        // The filter itself may not be on this machine, and is not what is tested.
        sh(&top, &["-c", "filter.lfs.clean=cat", "-c", "filter.lfs.required=false", "-c", "filter.lfs.process=", "add", "-A"]);
        assert_eq!(ask()["files"], json!([{ "path": "a b.bin", "size": 12345, "here": false }, { "path": "c.bin", "size": 4, "here": true }]));
    }
}
