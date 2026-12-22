//! The remotes of a repository: where it fetches from and pushes to, by the names git keeps them
//! under. (`remote.rs` is something else: the socket to an OrangeAgent Account.)

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git::{git, named, repository, Root};
use crate::{answer, arguments, process, Answer};

pub fn call(name: &str, args: Value) -> Answer {
    match name {
        "origin.list" => list(arguments(args)?),
        "origin.add" => add(arguments(args)?),
        "origin.address" => address(arguments(args)?),
        "origin.rename" => rename(arguments(args)?),
        "origin.remove" => remove(arguments(args)?),
        other => Err(format!("知らないコマンドです: {other}")),
    }
}

#[derive(Serialize, Debug, PartialEq)]
struct Origin {
    name: String,
    /// The address as it is written in the repository's settings; empty when there is none.
    url: String,
    /// The address pushed to, when it is another one.
    push: Option<String>,
}

fn names(top: &Path) -> Result<Vec<String>, String> {
    Ok(git(top, &["remote"], None)?.text().lines().map(str::to_string).collect())
}

/// The remote a branch that follows none is sent to: `origin`, or the only one there is.
pub(crate) fn usual(top: &Path) -> Result<String, String> {
    let names = names(top)?;
    if let [only] = &names[..] {
        return Ok(only.clone());
    }
    if names.is_empty() {
        return Err("リモートがありません。Git のパネルの「ブランチ」で、リモートを足してください。".to_string());
    }
    if names.iter().any(|name| name == "origin") {
        return Ok("origin".to_string());
    }
    Err("リモートが複数あります。送り先を選んで push してください。".to_string())
}

/// One setting of a remote, as written rather than as git would rewrite it (`insteadOf`).
fn setting(top: &Path, name: &str, key: &str) -> Option<String> {
    let output = process::run("git", top, &["config", "--get", &format!("remote.{name}.{key}")], None).ok()?;
    (output.code == 0).then(|| output.text().trim_end_matches('\n').to_string())
}

fn list(root: Root) -> Answer {
    let top = repository(&root.root)?;
    let origins: Vec<Origin> = names(&top)?.into_iter().map(|name| Origin { url: setting(&top, &name, "url").unwrap_or_default(), push: setting(&top, &name, "pushurl"), name }).collect();
    answer(origins)
}

#[derive(Deserialize)]
struct Addressed {
    root: String,
    name: String,
    url: String,
}

fn add(add: Addressed) -> Answer {
    let top = repository(&add.root)?;
    git(&top, &["remote", "add", named(&add.name)?, addressed(&add.url)?], None)?;
    answer(true)
}

/// An address git would not read as an option.
fn addressed(url: &str) -> Result<&str, String> {
    let url = url.trim();
    if url.is_empty() || url.starts_with('-') {
        return Err(format!("リモートのアドレスとして使えません: {url}"));
    }
    Ok(url)
}

fn address(address: Addressed) -> Answer {
    let top = repository(&address.root)?;
    git(&top, &["remote", "set-url", named(&address.name)?, addressed(&address.url)?], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Rename {
    root: String,
    name: String,
    to: String,
}

fn rename(rename: Rename) -> Answer {
    let top = repository(&rename.root)?;
    git(&top, &["remote", "rename", named(&rename.name)?, named(&rename.to)?], None)?;
    answer(true)
}

#[derive(Deserialize)]
struct Named {
    root: String,
    name: String,
}

/// Forgets a remote with what was fetched from it. The remote itself is left as it is.
fn remove(remove: Named) -> Answer {
    let top = repository(&remove.root)?;
    git(&top, &["remote", "remove", named(&remove.name)?], None)?;
    answer(true)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::git::tests::{repo, sh};

    #[test]
    fn adds_changes_renames_and_forgets_a_remote() {
        let (_folder, top, _) = repo();
        let ask = |name: &str, mut args: Value| {
            args["root"] = json!(top.to_string_lossy());
            call(name, args)
        };
        assert_eq!(ask("origin.list", json!({})).unwrap(), json!([]));
        assert!(usual(&top).is_err());
        ask("origin.add", json!({ "name": "home", "url": "/a b/c.git" })).unwrap();
        assert_eq!(usual(&top).unwrap(), "home");
        assert!(ask("origin.add", json!({ "name": "home", "url": "/x" })).is_err());
        assert!(ask("origin.add", json!({ "name": "bad", "url": "--upload-pack=x" })).is_err());
        ask("origin.address", json!({ "name": "home", "url": "https://example.com/c.git" })).unwrap();
        ask("origin.rename", json!({ "name": "home", "to": "work" })).unwrap();
        sh(&top, &["remote", "set-url", "--push", "work", "/push.git"]);
        assert_eq!(ask("origin.list", json!({})).unwrap(), json!([{ "name": "work", "url": "https://example.com/c.git", "push": "/push.git" }]));
        ask("origin.add", json!({ "name": "other", "url": "/x" })).unwrap();
        assert!(usual(&top).is_err());
        ask("origin.add", json!({ "name": "origin", "url": "/y" })).unwrap();
        assert_eq!(usual(&top).unwrap(), "origin");
        ask("origin.remove", json!({ "name": "work" })).unwrap();
        assert_eq!(sh(&top, &["remote"]), "origin\nother");
    }
}
