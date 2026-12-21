//! What the app keeps between runs: small named texts in its own folder (settings, and each
//! conversation with the agent as a log of lines).

use std::fs;
use std::io::Write;
use std::path::PathBuf;

use serde::Deserialize;

use crate::{answer, environment, Answer};

/// The app's own folder, made when first needed.
pub fn folder() -> Result<PathBuf, String> {
    let home = environment::home();
    let folder = match std::env::var_os("ORANGEDESK_DATA") {
        Some(named) => PathBuf::from(named),
        None if cfg!(target_os = "macos") => home.join("Library/Application Support/OrangeDesk"),
        None => std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local/share")).join("orangedesk"),
    };
    fs::create_dir_all(&folder).map_err(|error| format!("保存先を作れませんでした: {error}"))?;
    Ok(folder)
}

/// A name is a file name of the app's own choosing: letters, digits, `.`, `-`, and `_` only, so it never leaves the folder.
fn file(name: &str) -> Result<PathBuf, String> {
    let plain = !name.is_empty() && !name.starts_with('.') && name.len() <= 200 && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if !plain {
        return Err(format!("保存できない名前です: {name}"));
    }
    Ok(folder()?.join(name))
}

#[derive(Deserialize)]
pub struct Named {
    name: String,
}

#[derive(Deserialize)]
pub struct Text {
    name: String,
    text: String,
    /// Whether only the person the app runs as may read it, as a text that holds a key must be.
    private: Option<bool>,
}

/// Lets only its owner read and write a file, where the system has such a thing.
fn keep_private(path: &std::path::Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|error| error.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[derive(Deserialize)]
pub struct Prefix {
    prefix: String,
}

pub fn read(named: Named) -> Answer {
    match fs::read_to_string(file(&named.name)?) {
        Ok(text) => answer(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => answer(None::<String>),
        Err(error) => Err(error.to_string()),
    }
}

/// Replaces the text whole: written beside it first and then moved over it, so a crash leaves the old text.
pub fn write(text: Text) -> Answer {
    let path = file(&text.name)?;
    let beside = path.with_extension("writing");
    fs::write(&beside, text.text).map_err(|error| error.to_string())?;
    // Before it takes the name it is read by, so the key is never under that name for all to read.
    if text.private == Some(true) {
        keep_private(&beside)?;
    }
    fs::rename(&beside, &path).map_err(|error| error.to_string())?;
    answer(true)
}

pub fn append(text: Text) -> Answer {
    let mut file = fs::OpenOptions::new().create(true).append(true).open(file(&text.name)?).map_err(|error| error.to_string())?;
    file.write_all(text.text.as_bytes()).map_err(|error| error.to_string())?;
    answer(true)
}

pub fn remove(named: Named) -> Answer {
    match fs::remove_file(file(&named.name)?) {
        Ok(()) => answer(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => answer(false),
        Err(error) => Err(error.to_string()),
    }
}

/// The names kept that begin with `prefix`.
pub fn list(prefix: Prefix) -> Answer {
    let mut names: Vec<String> = fs::read_dir(folder()?)
        .map_err(|error| error.to_string())?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.starts_with(&prefix.prefix) && !name.ends_with(".writing"))
        .collect();
    names.sort();
    answer(names)
}
