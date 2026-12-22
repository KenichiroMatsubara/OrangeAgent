//! The repositories a repository holds at a commit of each: which are there, whether each is at the
//! commit recorded, and bringing them to it.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::{git, repository, Root};
use crate::{answer, arguments, process, Answer};

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "submodule.list" => list(arguments(args)?),
        "submodule.update" => update(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Serialize, Debug, PartialEq)]
struct Submodule {
    /// From the top of the repository.
    path: String,
    url: Option<String>,
    /// The commit the repository says it is to be at.
    recorded: String,
    /// The commit it is at; None when it has not been fetched yet.
    at: Option<String>,
}

/// The path and commit of each entry of `git ls-files -s -z` that is a repository. One in conflict has several; the first is taken.
fn parse(output: &str) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    for entry in output.split('\0') {
        let Some((head, path)) = entry.split_once('\t') else { continue };
        let mut fields = head.split(' ');
        let (Some("160000"), Some(hash)) = (fields.next(), fields.next()) else { continue };
        if found.last().is_none_or(|(last, _)| last != path) {
            found.push((path.to_string(), hash.to_string()));
        }
    }
    found
}

/// The address of each by its path, as `.gitmodules` has them.
fn addresses(top: &Path) -> HashMap<String, String> {
    let Ok(output) = process::run("git", top, &["config", "-z", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.(path|url)$"], None) else { return HashMap::new() };
    let text = output.text();
    let values: HashMap<&str, &str> = text.split('\0').filter_map(|entry| entry.split_once('\n')).collect();
    values.iter().filter_map(|(key, path)| Some((path.to_string(), values.get(format!("{}.url", key.strip_suffix(".path")?).as_str())?.to_string()))).collect()
}

fn at(top: &Path, path: &str) -> Option<String> {
    let folder = top.join(path);
    // With nothing of its own there, git would answer for the repository around it.
    if !folder.join(".git").exists() {
        return None;
    }
    let output = process::run("git", &folder, &["rev-parse", "HEAD"], None).ok()?;
    (output.code == 0).then(|| output.text().trim().to_string())
}

fn list(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let entries = parse(&git(&top, &["ls-files", "-s", "-z"], None)?.text());
    if entries.is_empty() {
        return answer(Vec::<Submodule>::new());
    }
    let mut urls = addresses(&top);
    answer(entries.into_iter().map(|(path, recorded)| Submodule { url: urls.remove(&path), at: at(&top, &path), path, recorded }).collect::<Vec<_>>())
}

#[derive(Deserialize)]
struct Update {
    root: String,
    /// The one to bring to its commit; all of them when it is left out.
    path: Option<String>,
}

/// Fetches what is not there yet and checks out the commit recorded, and the same for those inside.
fn update(update: Update) -> Answer {
    let top = repository(&update.root)?;
    let mut args = vec!["submodule", "update", "--init", "--recursive", "--checkout"];
    if let Some(path) = &update.path {
        args.extend(["--", path]);
    }
    git(&top, &args, None)?;
    answer(true)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::git::tests::{repo, save, sh};

    #[test]
    fn lists_what_a_repository_holds_and_brings_it_to_its_commit() {
        let (_inner, inner, _) = repo();
        let (_folder, top, _) = repo();
        let ask = |name: &str, path: Value| call(name, json!({ "root": top.to_string_lossy(), "path": path }));
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), json!([]));
        let url = inner.to_string_lossy().into_owned();
        sh(&top, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &url, "lib/in side"]);
        sh(&top, &["commit", "-qm", "holds"]);
        let recorded = sh(&inner, &["rev-parse", "HEAD"]).trim().to_string();
        let listed = |at: Value| json!([{ "path": "lib/in side", "url": url, "recorded": recorded, "at": at }]);
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), listed(json!(recorded)));

        let within = top.join("lib/in side");
        sh(&within, &["config", "user.name", "T"]);
        sh(&within, &["config", "user.email", "t@example.com"]);
        let moved = save(&within, "n.txt", "n\n", "moved");
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), listed(json!(moved)));
        ask("submodule.update", json!("lib/in side")).unwrap();
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), listed(json!(recorded)));

        sh(&top, &["submodule", "deinit", "-q", "-f", "lib/in side"]);
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), listed(json!(null)));
        ask("submodule.update", json!(null)).unwrap();
        assert_eq!(ask("submodule.list", json!(null)).unwrap(), listed(json!(recorded)));
    }
}
