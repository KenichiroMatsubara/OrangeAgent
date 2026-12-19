//! Terminals. Each is a shell on a pseudo-terminal: what it writes is emitted as it comes
//! (`pty:data`, base64 of the bytes, since a chunk may end inside a character), and its end is
//! emitted once (`pty:exit`).

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use serde_json::json;

use crate::{answer, environment, Answer, Sink};

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

pub struct Ptys {
    sink: Arc<dyn Sink>,
    next: AtomicU32,
    open: Arc<Mutex<HashMap<u32, Pty>>>,
}

#[derive(Deserialize)]
pub struct Open {
    cwd: String,
    cols: u16,
    rows: u16,
    /// A command line the shell runs and then ends with; left out, the shell waits for a person.
    command: Option<String>,
}

#[derive(Deserialize)]
pub struct Write_ {
    id: u32,
    data: String,
}

#[derive(Deserialize)]
pub struct Resize {
    id: u32,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
pub struct Close {
    id: u32,
}

const fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

impl Ptys {
    pub fn new(sink: Arc<dyn Sink>) -> Self {
        Self { sink, next: AtomicU32::new(1), open: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub fn open(&self, open: Open) -> Answer {
        let pair = native_pty_system().openpty(size(open.cols.max(2), open.rows.max(2))).map_err(|error| format!("ターミナルを開けませんでした: {error}"))?;
        let mut command = CommandBuilder::new(environment::shell());
        // A login shell, so the person's profile sets it up as their own terminal does. A command
        // is run by an interactive one as well, since tools such as nvm are set up only there.
        command.arg("-l");
        if let Some(line) = &open.command {
            command.args(["-i", "-c", line]);
        }
        command.cwd(&open.cwd);
        command.env("PATH", environment::path());
        if let Some((name, value)) = environment::locale() {
            command.env(name, value);
        }
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "OrangeDesk");
        let mut child = pair.slave.spawn_command(command).map_err(|error| format!("シェルを起動できませんでした: {error}"))?;
        drop(pair.slave);
        let killer = child.clone_killer();
        let mut reader = pair.master.try_clone_reader().map_err(|error| error.to_string())?;
        let writer = pair.master.take_writer().map_err(|error| error.to_string())?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.open.lock().map_err(|error| error.to_string())?.insert(id, Pty { master: pair.master, writer, killer });

        let sink = self.sink.clone();
        let all = self.open.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            // The read fails once the shell and everything it started have closed the terminal.
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                let data = base64::engine::general_purpose::STANDARD.encode(&buffer[..count]);
                sink.emit("pty:data", json!({ "id": id, "data": data }));
            }
            let code = child.wait().ok().map(|status| status.exit_code());
            if let Ok(mut open) = all.lock() {
                open.remove(&id);
            }
            sink.emit("pty:exit", json!({ "id": id, "code": code }));
        });
        answer(json!({ "id": id }))
    }

    pub fn write(&self, write: Write_) -> Answer {
        let mut open = self.open.lock().map_err(|error| error.to_string())?;
        // A terminal that has ended takes no more; what was typed into it is dropped.
        let Some(pty) = open.get_mut(&write.id) else { return answer(false) };
        pty.writer.write_all(write.data.as_bytes()).map_err(|error| error.to_string())?;
        pty.writer.flush().map_err(|error| error.to_string())?;
        answer(true)
    }

    pub fn resize(&self, resize: Resize) -> Answer {
        let open = self.open.lock().map_err(|error| error.to_string())?;
        let Some(pty) = open.get(&resize.id) else { return answer(false) };
        pty.master.resize(size(resize.cols.max(2), resize.rows.max(2))).map_err(|error| error.to_string())?;
        answer(true)
    }

    pub fn close(&self, close: Close) -> Answer {
        let removed = self.open.lock().map_err(|error| error.to_string())?.remove(&close.id);
        let Some(mut pty) = removed else { return answer(false) };
        let _ = pty.killer.kill();
        answer(true)
    }

    pub fn close_all(&self) {
        let Ok(mut open) = self.open.lock() else { return };
        for (_, mut pty) in open.drain() {
            let _ = pty.killer.kill();
        }
    }
}
