//! Running a program to its end and reading what it wrote.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::environment;

pub struct Output {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

impl Output {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

/// A program as every one the app starts is set up: the person's PATH, and no question asked on a
/// terminal that is not there.
pub fn command(program: &str, cwd: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(cwd).env("PATH", environment::path()).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
    if let Some((name, value)) = environment::locale() {
        command.env(name, value);
    }
    command
}

/// Runs a program with what it reads on its input, to its end.
pub fn run(program: &str, cwd: &Path, args: &[&str], input: Option<&[u8]>) -> Result<Output, String> {
    let mut child = command(program, cwd)
        .args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{program} を起動できませんでした: {error}"))?;
    if let Some(input) = input {
        let mut stdin = child.stdin.take().ok_or("入力を渡せませんでした")?;
        let bytes = input.to_vec();
        // Written from its own thread: a program that writes much before it reads would otherwise wait on us while we wait on it.
        std::thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
        });
    }
    let output = child.wait_with_output().map_err(|error| error.to_string())?;
    Ok(Output { code: output.status.code().unwrap_or(-1), stdout: output.stdout, stderr: String::from_utf8_lossy(&output.stderr).trim().to_string() })
}
