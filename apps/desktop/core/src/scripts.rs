//! The scripts of the project's `package.json` files, to run each with a click: the root's, and
//! every workspace's, with the package manager the project's lockfile names.

use std::fs;
use std::path::{Path, PathBuf};

use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{answer, Answer};

/// How far below the root a `package.json` is looked for, and the most that are read.
const DEPTH: usize = 5;
const PACKAGE_LIMIT: usize = 200;

#[derive(Deserialize)]
pub struct List {
    root: String,
}

#[derive(Serialize, Debug, PartialEq)]
struct Script {
    name: String,
    /// What the script runs, as `package.json` writes it.
    command: String,
}

#[derive(Serialize)]
struct Package {
    /// The package's name, or its folder's when it has none.
    name: String,
    /// Its folder from the root; empty for the root's own.
    dir: String,
    scripts: Vec<Script>,
}

#[derive(Serialize)]
struct Listed {
    /// `npm`, `pnpm`, `yarn`, or `bun`.
    manager: &'static str,
    packages: Vec<Package>,
}

/// The package manager: the one `packageManager` names, else the one whose lockfile is there, else npm.
fn manager(root: &Path, manifest: Option<&Value>) -> &'static str {
    let named = manifest.and_then(|manifest| manifest.get("packageManager")).and_then(Value::as_str).unwrap_or_default();
    for name in ["pnpm", "yarn", "bun", "npm"] {
        if named.starts_with(&format!("{name}@")) {
            return name;
        }
    }
    let locks: [(&str, &'static str); 5] = [("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lockb", "bun"), ("bun.lock", "bun"), ("package-lock.json", "npm")];
    locks.into_iter().find(|(file, _)| root.join(file).exists()).map_or("npm", |(_, name)| name)
}

fn scripts_of(manifest: &Value) -> Vec<Script> {
    let Some(scripts) = manifest.get("scripts").and_then(Value::as_object) else { return Vec::new() };
    scripts.iter().filter_map(|(name, command)| Some(Script { name: name.clone(), command: command.as_str()?.to_string() })).collect()
}

fn manifest(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

pub fn list(list: List) -> Answer {
    let root = PathBuf::from(&list.root);
    let own = manifest(&root.join("package.json"));
    let manager = manager(&root, own.as_ref());
    let mut packages: Vec<Package> = WalkBuilder::new(&root)
        .max_depth(Some(DEPTH))
        .filter_entry(|entry| entry.file_name() != "node_modules" && entry.file_name() != ".git")
        .build()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name() == "package.json" && entry.file_type().is_some_and(|kind| kind.is_file()))
        .take(PACKAGE_LIMIT)
        .filter_map(|entry| {
            let manifest = manifest(entry.path())?;
            let scripts = scripts_of(&manifest);
            let folder = entry.path().parent()?;
            let dir = folder.strip_prefix(&root).ok()?.to_string_lossy().replace('\\', "/");
            // The root's is listed even with no script, so the panel can say there is none; a workspace with none is left out.
            if scripts.is_empty() && !dir.is_empty() {
                return None;
            }
            let fallback = if dir.is_empty() { root.file_name()?.to_string_lossy().into_owned() } else { dir.clone() };
            let name = manifest.get("name").and_then(Value::as_str).map_or(fallback, str::to_string);
            Some(Package { name, dir, scripts })
        })
        .collect();
    packages.sort_by(|a, b| a.dir.cmp(&b.dir));
    answer(Listed { manager, packages })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_root_and_its_workspaces_in_the_order_they_are_written() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        fs::write(root.join("package.json"), r#"{"name":"app","packageManager":"pnpm@9.0.0","scripts":{"dev":"vite","build":"tsc && vite build","test":"vitest"}}"#).unwrap();
        fs::create_dir_all(root.join("apps/web")).unwrap();
        fs::write(root.join("apps/web/package.json"), r#"{"name":"@app/web","scripts":{"start":"vite"}}"#).unwrap();
        fs::create_dir_all(root.join("packages/empty")).unwrap();
        fs::write(root.join("packages/empty/package.json"), r#"{"name":"empty"}"#).unwrap();
        fs::create_dir_all(root.join("node_modules/dep")).unwrap();
        fs::write(root.join("node_modules/dep/package.json"), r#"{"name":"dep","scripts":{"x":"y"}}"#).unwrap();

        let listed = list(List { root: root.to_string_lossy().into_owned() }).unwrap();
        assert_eq!(listed["manager"], "pnpm");
        let names: Vec<&str> = listed["packages"].as_array().unwrap().iter().map(|package| package["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["app", "@app/web"]);
        let order: Vec<&str> = listed["packages"][0]["scripts"].as_array().unwrap().iter().map(|script| script["name"].as_str().unwrap()).collect();
        assert_eq!(order, vec!["dev", "build", "test"]);
    }

    #[test]
    fn names_the_manager_by_its_lockfile_when_the_manifest_names_none() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("yarn.lock"), "").unwrap();
        assert_eq!(manager(folder.path(), None), "yarn");
        assert_eq!(manager(tempfile::tempdir().unwrap().path(), None), "npm");
    }
}
