//! The project's files: one folder's entries for the tree, every file's path for the finder, and
//! a file's text for the editor.

use std::fs;
use std::path::{Path, PathBuf};

use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};

use crate::{answer, process, Answer};

/// The largest file the editor opens.
const READ_LIMIT: u64 = 5 * 1024 * 1024;
/// The most paths the finder is given.
const ALL_LIMIT: usize = 200_000;

#[derive(Deserialize)]
pub struct List {
    root: String,
    /// The folder to list, from the root; empty for the root itself.
    dir: String,
}

#[derive(Deserialize)]
pub struct Root {
    root: String,
}

#[derive(Deserialize)]
pub struct Read {
    path: String,
}

#[derive(Deserialize)]
pub struct Write {
    path: String,
    text: String,
}

#[derive(Deserialize)]
pub struct Create {
    path: String,
    dir: bool,
}

#[derive(Deserialize)]
pub struct Rename {
    from: String,
    to: String,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    /// From the root, with `/` between folders.
    path: String,
    dir: bool,
    /// Whether git leaves it out (`.gitignore`); such an entry is shown dimmed.
    ignored: bool,
}

/// Which of `paths` (from the root) git ignores; none when the folder is not in a repository.
fn ignored(root: &Path, paths: &[String]) -> Vec<bool> {
    if paths.is_empty() {
        return Vec::new();
    }
    let input = paths.join("\0");
    let Ok(output) = process::run("git", root, &["check-ignore", "-z", "--stdin"], Some(input.as_bytes())) else { return vec![false; paths.len()] };
    let named: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    paths.iter().map(|path| named.contains(&path.as_bytes())).collect()
}

pub fn list(list: List) -> Answer {
    let root = PathBuf::from(&list.root);
    let folder = if list.dir.is_empty() { root.clone() } else { root.join(&list.dir) };
    let mut entries: Vec<Entry> = fs::read_dir(&folder)
        .map_err(|error| format!("フォルダを読めませんでした: {error}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name == ".git" || name == ".DS_Store" {
                return None;
            }
            // A link to a folder is listed as a folder; one that leads nowhere as a file.
            let dir = fs::metadata(entry.path()).map(|meta| meta.is_dir()).unwrap_or(false);
            let path = if list.dir.is_empty() { name.clone() } else { format!("{}/{}", list.dir, name) };
            Some(Entry { name, path, dir, ignored: false })
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let paths: Vec<String> = entries.iter().map(|entry| entry.path.clone()).collect();
    for (entry, ignored) in entries.iter_mut().zip(ignored(&root, &paths)) {
        entry.ignored = ignored;
    }
    answer(entries)
}

/// Every file of the project git does not ignore, from the root: asked of git in a repository, walked otherwise.
pub fn all(root: Root) -> Answer {
    let folder = PathBuf::from(&root.root);
    let listed = process::run("git", &folder, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"], None);
    if let Ok(output) = listed {
        if output.code == 0 {
            let mut paths: Vec<String> = output.stdout.split(|byte| *byte == 0).filter(|path| !path.is_empty()).take(ALL_LIMIT).map(|path| String::from_utf8_lossy(path).into_owned()).collect();
            // A file deleted but not yet committed is still listed by git; the finder offers only what can be opened.
            if paths.len() < 20_000 {
                paths.retain(|path| folder.join(path).exists());
            }
            return answer(paths);
        }
    }
    let paths: Vec<String> = WalkBuilder::new(&folder)
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .filter_map(|entry| Some(entry.path().strip_prefix(&folder).ok()?.to_string_lossy().replace('\\', "/")))
        .take(ALL_LIMIT)
        .collect();
    answer(paths)
}

#[derive(Serialize)]
struct Contents {
    /// The file's text; empty when it is not text or is too large to open.
    text: String,
    binary: bool,
    large: bool,
    size: u64,
}

pub fn read(read: Read) -> Answer {
    let path = Path::new(&read.path);
    let size = fs::metadata(path).map_err(|error| format!("ファイルを読めませんでした: {error}"))?.len();
    if size > READ_LIMIT {
        return answer(Contents { text: String::new(), binary: false, large: true, size });
    }
    let bytes = fs::read(path).map_err(|error| format!("ファイルを読めませんでした: {error}"))?;
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => answer(Contents { text, binary: false, large: false, size }),
        _ => answer(Contents { text: String::new(), binary: true, large: false, size }),
    }
}

pub fn write(write: Write) -> Answer {
    fs::write(&write.path, write.text).map_err(|error| format!("保存できませんでした: {error}"))?;
    answer(true)
}

pub fn create(create: Create) -> Answer {
    let path = Path::new(&create.path);
    if path.exists() {
        return Err("同じ名前のものがすでにあります。".to_string());
    }
    if create.dir {
        fs::create_dir_all(path).map_err(|error| error.to_string())?;
        return answer(true);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(path, "").map_err(|error| error.to_string())?;
    answer(true)
}

pub fn rename(rename: Rename) -> Answer {
    if Path::new(&rename.to).exists() {
        return Err("同じ名前のものがすでにあります。".to_string());
    }
    fs::rename(&rename.from, &rename.to).map_err(|error| format!("名前を変えられませんでした: {error}"))?;
    answer(true)
}

pub fn remove(read: Read) -> Answer {
    let path = Path::new(&read.path);
    let removed = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
    removed.map_err(|error| format!("削除できませんでした: {error}"))?;
    answer(true)
}
