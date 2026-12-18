//! The development host: the core behind a WebSocket on this machine, so the app's screen can be
//! run and tested in an ordinary browser with the real core behind it. The app itself never
//! opens this socket; it reaches the core inside its own process.
//!
//! A page that knows the address could otherwise run commands here, so the socket takes only a
//! connection that carries the token printed at start.

use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use desk_core::{Core, Sink};
use serde_json::{json, Value};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::{accept_hdr, Message};

#[derive(Default)]
struct Sockets {
    writers: Mutex<Vec<Sender<String>>>,
}

impl Sink for Sockets {
    fn emit(&self, event: &str, payload: Value) {
        let text = json!({ "event": event, "payload": payload }).to_string();
        let Ok(mut writers) = self.writers.lock() else { return };
        writers.retain(|writer| writer.send(text.clone()).is_ok());
    }
}

fn token() -> String {
    if let Ok(token) = std::env::var("DESK_TOKEN") {
        return token;
    }
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("{:x}{:x}", nanos, std::process::id())
}

/// One screen's connection, from its first word to its last. When the last screen leaves, what it
/// started is ended, as the app ends it when its window closes.
fn serve(stream: TcpStream, core: Arc<Core>, sockets: Arc<Sockets>, token: String) {
    converse(stream, &core, &sockets, &token);
    let left = sockets.writers.lock().map(|mut writers| {
        writers.retain(|writer| writer.send(String::new()).is_ok());
        writers.is_empty()
    });
    if left.unwrap_or(false) {
        core.shutdown();
    }
}

fn converse(stream: TcpStream, core: &Arc<Core>, sockets: &Arc<Sockets>, token: &str) {
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        let asked = request.uri().query().unwrap_or_default();
        if asked.split('&').any(|pair| pair == format!("token={token}")) {
            return Ok(response);
        }
        Err(tungstenite::http::Response::builder().status(403).body(Some("token".to_string())).unwrap_or_default())
    };
    let Ok(mut socket) = accept_hdr(stream, check) else { return };
    if socket.get_ref().set_read_timeout(Some(Duration::from_millis(15))).is_err() {
        return;
    }
    let (writer, written) = channel::<String>();
    if let Ok(mut writers) = sockets.writers.lock() {
        writers.push(writer.clone());
    }
    loop {
        // An empty text only asks whether this screen is still there.
        for text in written.try_iter().filter(|text| !text.is_empty()) {
            if socket.send(Message::Text(text)).is_err() {
                return;
            }
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                let Ok(request) = serde_json::from_str::<Value>(&text) else { continue };
                let core = core.clone();
                let writer = writer.clone();
                std::thread::spawn(move || {
                    let command = request["command"].as_str().unwrap_or_default();
                    let reply = match core.call(command, request["args"].clone()) {
                        Ok(value) => json!({ "id": request["id"], "ok": true, "value": value }),
                        Err(error) => json!({ "id": request["id"], "ok": false, "error": error }),
                    };
                    let _ = writer.send(reply.to_string());
                });
            }
            Ok(Message::Close(_)) => return,
            Ok(_) => {}
            Err(tungstenite::Error::Io(error)) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => return,
        }
    }
}

fn main() {
    let port = std::env::var("DESK_PORT").ok().and_then(|port| port.parse::<u16>().ok()).unwrap_or(4455);
    let token = token();
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the port is free");
    let sockets = Arc::new(Sockets::default());
    let core = Arc::new(Core::new(sockets.clone()));
    println!("ws://127.0.0.1:{port}/?token={token}");
    for stream in listener.incoming().flatten() {
        let (core, sockets, token) = (core.clone(), sockets.clone(), token.clone());
        std::thread::spawn(move || serve(stream, core, sockets, token));
    }
}
