//! What the desktop app does on the machine. The window (Tauri) and the development host
//! (`serve`) both reach it the same way: a command by name with JSON arguments, answered with
//! JSON, and events it emits on its own (a terminal's output, the agent's lines, what an
//! OrangeAgent Account sends down its socket).

pub mod agent;
pub mod branch;
mod conflict;
pub mod environment;
pub mod files;
pub mod git;
pub mod large;
pub mod origin;
pub mod patch;
pub mod process;
pub mod pty;
pub mod remote;
pub mod repositories;
pub mod rework;
pub mod scripts;
pub mod search;
pub mod session;
pub mod store;
pub mod submodule;
pub mod worktree;

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

/// Where the core's events go: the window, or a development host's socket.
pub trait Sink: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: Value);
}

/// A command's answer, or why it failed, in words a person reads.
pub type Answer = Result<Value, String>;

pub struct Core {
    ptys: pty::Ptys,
    agents: agent::Agents,
    searches: search::Searches,
    remotes: remote::Remotes,
}

/// Reads a command's arguments into the shape it takes.
pub fn arguments<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|error| format!("引数が正しくありません: {error}"))
}

/// A command's answer as JSON.
pub fn answer<T: Serialize>(value: T) -> Answer {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

impl Core {
    pub fn new(sink: Arc<dyn Sink>) -> Self {
        Self { ptys: pty::Ptys::new(sink.clone()), agents: agent::Agents::new(sink.clone()), searches: search::Searches::default(), remotes: remote::Remotes::new(sink) }
    }

    /// Runs one command to its answer. It blocks for as long as the command takes, so a caller
    /// runs it off the thread that draws.
    pub fn call(&self, command: &str, args: Value) -> Answer {
        match command {
            "app.info" => environment::info(),
            "app.open" => environment::open(arguments(args)?),
            "app.reveal" => environment::reveal(arguments(args)?),
            // A screen that starts knows no terminal or agent: whatever an earlier screen left running is ended.
            "app.reset" => {
                self.shutdown();
                answer(true)
            }
            "pty.open" => self.ptys.open(arguments(args)?),
            "pty.write" => self.ptys.write(arguments(args)?),
            "pty.resize" => self.ptys.resize(arguments(args)?),
            "pty.close" => self.ptys.close(arguments(args)?),
            "files.list" => files::list(arguments(args)?),
            "files.all" => files::all(arguments(args)?),
            "files.read" => files::read(arguments(args)?),
            "files.write" => files::write(arguments(args)?),
            "files.create" => files::create(arguments(args)?),
            "files.rename" => files::rename(arguments(args)?),
            "files.remove" => files::remove(arguments(args)?),
            "search.run" => self.searches.run(arguments(args)?),
            "scripts.list" => scripts::list(arguments(args)?),
            "agent.start" => self.agents.start(arguments(args)?),
            "agent.send" => self.agents.send(arguments(args)?),
            "agent.stop" => self.agents.stop(arguments(args)?),
            "session.read" => session::read(arguments(args)?),
            "session.write" => session::write(arguments(args)?),
            "remote.open" => self.remotes.open(arguments(args)?),
            "remote.send" => self.remotes.send(arguments(args)?),
            "remote.close" => self.remotes.close(),
            "remote.post" => remote::post(arguments(args)?),
            "store.read" => store::read(arguments(args)?),
            "store.write" => store::write(arguments(args)?),
            "store.append" => store::append(arguments(args)?),
            "store.remove" => store::remove(arguments(args)?),
            "store.list" => store::list(arguments(args)?),
            name if name.starts_with("branch.") => branch::call(name, args),
            name if name.starts_with("repositories.") => repositories::call(name, args),
            name if name.starts_with("origin.") => origin::call(name, args),
            name if name.starts_with("worktree.") => worktree::call(name, args),
            name if name.starts_with("rework.") => rework::call(name, args),
            name if name.starts_with("submodule.") => submodule::call(name, args),
            name if name.starts_with("large.") => large::call(name, args),
            name if name.starts_with("patch.") => patch::call(name, args),
            name if name.starts_with("git.") => git::call(name, args),
            other => Err(format!("知らないコマンドです: {other}")),
        }
    }

    /// Ends every process the core started, when the window closes.
    pub fn shutdown(&self) {
        self.ptys.close_all();
        self.agents.stop_all();
        self.remotes.close_all();
    }
}
