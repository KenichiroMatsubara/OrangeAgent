//! The coding agent's process. The agent is Claude Code run without its own screen
//! (`claude -p` reading and writing JSON lines); the app is its screen. Each line it writes is
//! emitted as it comes (`agent:line`), lines the app writes are passed to it (`agent.send`), and
//! its end is emitted once with what it wrote to its error output (`agent:exit`).
//!
//! The process asks the app before it uses a tool it has no leave for
//! (`--permission-prompt-tool stdio`): the question comes as a line and the answer goes back as
//! one. The core passes both through without reading them.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::json;

use crate::{answer, process, Answer, Sink};

struct Agent {
    child: Child,
    stdin: ChildStdin,
}

pub struct Agents {
    sink: Arc<dyn Sink>,
    next: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Agent>>>,
}

#[derive(Deserialize)]
pub struct Start {
    cwd: String,
    /// The program to run; left out, `claude`.
    program: Option<String>,
    /// Claude Code's permission mode: `manual`, `acceptEdits`, `plan`, `auto`, or `bypassPermissions`.
    mode: String,
    model: Option<String>,
    effort: Option<String>,
    /// The session to go on with, as an earlier run named it.
    resume: Option<String>,
    /// The message of that session to go on from, by the id the agent gave it; what came after it is left behind.
    resume_at: Option<String>,
    /// Goes on as a new session, leaving the one resumed as it is.
    fork: Option<bool>,
}

#[derive(Deserialize)]
pub struct Send_ {
    id: u32,
    line: String,
}

#[derive(Deserialize)]
pub struct Stop {
    id: u32,
}

const MODES: [&str; 6] = ["manual", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk"];

impl Agents {
    pub fn new(sink: Arc<dyn Sink>) -> Self {
        Self { sink, next: AtomicU32::new(1), running: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub fn start(&self, start: Start) -> Answer {
        if !MODES.contains(&start.mode.as_str()) {
            return Err(format!("知らない承認モードです: {}", start.mode));
        }
        let program = start.program.filter(|program| !program.trim().is_empty()).unwrap_or_else(|| "claude".to_string());
        let mut command = process::command(&program, Path::new(&start.cwd));
        // `--replay-user-messages` has each message written back when the agent reads it, which says when one sent while it worked was taken up.
        command.args(["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--include-partial-messages", "--replay-user-messages", "--permission-prompt-tool", "stdio", "--permission-mode", &start.mode]);
        // Claude in Chrome is off without a screen unless asked for; with it the agent works in the person's own Chrome, through the extension.
        command.arg("--chrome");
        if let Some(model) = start.model.filter(|model| !model.is_empty()) {
            command.args(["--model", &model]);
        }
        if let Some(effort) = start.effort.filter(|effort| !effort.is_empty()) {
            command.args(["--effort", &effort]);
        }
        if let Some(resume) = start.resume.filter(|resume| !resume.is_empty()) {
            command.args(["--resume", &resume]);
            if let Some(at) = start.resume_at.filter(|at| !at.is_empty()) {
                command.args(["--resume-session-at", &at]);
            }
            if start.fork == Some(true) {
                command.arg("--fork-session");
            }
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("{program} を起動できませんでした。Claude Code が入っているか確かめてください: {error}"))?;
        let stdin = child.stdin.take().ok_or("エージェントに書き込めません")?;
        let stdout = child.stdout.take().ok_or("エージェントの出力を読めません")?;
        let mut stderr = child.stderr.take().ok_or("エージェントの出力を読めません")?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.running.lock().map_err(|error| error.to_string())?.insert(id, Agent { child, stdin });

        // Read apart from the lines, so a process that writes much to its error output never waits on a full pipe.
        let errors = std::thread::spawn(move || {
            let mut said = String::new();
            let _ = stderr.read_to_string(&mut said);
            said
        });
        let sink = self.sink.clone();
        let running = self.running.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if !line.is_empty() {
                    sink.emit("agent:line", json!({ "id": id, "line": line }));
                }
            }
            let said = errors.join().unwrap_or_default();
            let ended = running.lock().ok().and_then(|mut running| running.remove(&id));
            let code = ended.and_then(|mut agent| agent.child.wait().ok()).and_then(|status| status.code());
            let tail: String = said.chars().rev().take(4000).collect::<Vec<char>>().into_iter().rev().collect();
            sink.emit("agent:exit", json!({ "id": id, "code": code, "stderr": tail.trim() }));
        });
        answer(json!({ "id": id }))
    }

    pub fn send(&self, send: Send_) -> Answer {
        let mut running = self.running.lock().map_err(|error| error.to_string())?;
        let Some(agent) = running.get_mut(&send.id) else { return answer(false) };
        agent.stdin.write_all(send.line.as_bytes()).and_then(|()| agent.stdin.write_all(b"\n")).and_then(|()| agent.stdin.flush()).map_err(|error| error.to_string())?;
        answer(true)
    }

    pub fn stop(&self, stop: Stop) -> Answer {
        let mut running = self.running.lock().map_err(|error| error.to_string())?;
        // Killed and left in the table: the thread reading its lines sees the end, takes it out, and says it ended.
        let Some(agent) = running.get_mut(&stop.id) else { return answer(false) };
        let _ = agent.child.kill();
        answer(true)
    }

    pub fn stop_all(&self) {
        let Ok(mut running) = self.running.lock() else { return };
        for agent in running.values_mut() {
            let _ = agent.child.kill();
        }
    }
}
