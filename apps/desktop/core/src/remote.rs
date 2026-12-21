//! The one WebSocket the app holds open to an OrangeAgent Account, so that Account can hand the
//! agent here work (`src/remote.ts`). The core only carries it: it connects with the key the
//! screen gives it, emits what arrives (`remote`), and sends what the screen says. What a
//! message means, when to connect again, and whether a task is done at all are the screen's.
//!
//! The key goes in the Authorization header, which a screen's own WebSocket cannot set; that is
//! why the socket is here.

use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

use crate::{answer, Answer, Sink};

/// How long one read waits before the socket looks for something to send.
const TURN: Duration = Duration::from_millis(50);

struct Link {
    id: u32,
    sender: Sender<String>,
    stop: Arc<AtomicBool>,
}

pub struct Remotes {
    sink: Arc<dyn Sink>,
    next: AtomicU32,
    link: Arc<Mutex<Option<Link>>>,
}

#[derive(Deserialize)]
pub struct Open {
    /// Where the Account takes its computer's socket, as `wss://…/local`.
    url: String,
    key: String,
}

#[derive(Deserialize)]
pub struct Text {
    text: String,
}

#[derive(Deserialize)]
pub struct Post {
    /// An address of OrangeAgent's: where a Login Code is exchanged.
    url: String,
    /// The JSON to send.
    body: serde_json::Value,
    /// What goes in the Authorization header, when the request presents something.
    bearer: Option<String>,
}

/// Posts JSON to OrangeAgent and answers the status and the body as they came, whatever the
/// status. The screen may reach no address but the app's own, so the one request it needs
/// before it holds a socket is made here: exchanging a Login Code.
pub fn post(post: Post) -> Answer {
    let connector = native_tls::TlsConnector::new().map_err(|error| error.to_string())?;
    let agent = ureq::AgentBuilder::new().tls_connector(Arc::new(connector)).timeout(Duration::from_secs(20)).build();
    let body = post.body.to_string();
    let request = agent.post(&post.url).set("Content-Type", "application/json");
    let request = match &post.bearer {
        Some(bearer) => request.set("Authorization", &format!("Bearer {bearer}")),
        None => request,
    };
    match request.send_string(&body) {
        Ok(response) => answer(json!({ "status": response.status(), "body": response.into_string().unwrap_or_default() })),
        Err(ureq::Error::Status(status, response)) => answer(json!({ "status": status, "body": response.into_string().unwrap_or_default() })),
        Err(error) => Err(format!("OrangeAgent につながりませんでした: {error}")),
    }
}

/// Why a socket could not be opened, as the screen tells a refusal from a network that is away: the HTTP status when the Account answered with one.
fn refusal(error: &tungstenite::Error) -> serde_json::Value {
    match error {
        tungstenite::Error::Http(response) => json!({ "status": response.status().as_u16(), "reason": format!("{}", response.status()) }),
        other => json!({ "status": null, "reason": other.to_string() }),
    }
}

fn timeout(socket: &WebSocket<MaybeTlsStream<TcpStream>>) -> std::io::Result<()> {
    match socket.get_ref() {
        MaybeTlsStream::Plain(stream) => stream.set_read_timeout(Some(TURN)),
        MaybeTlsStream::NativeTls(stream) => stream.get_ref().set_read_timeout(Some(TURN)),
        _ => Ok(()),
    }
}

/// One socket from its opening to its end. Every event names the link it is of, so the screen never takes an old socket's end for the new one's.
fn carry(sink: Arc<dyn Sink>, id: u32, open: Open, written: Receiver<String>, stop: Arc<AtomicBool>) {
    let closed = |detail: serde_json::Value| sink.emit("remote", json!({ "link": id, "kind": "closed", "detail": detail }));
    let request = match open.url.as_str().into_client_request() {
        Ok(mut request) => match format!("Bearer {}", open.key).parse() {
            Ok(value) => {
                request.headers_mut().insert("Authorization", value);
                request
            }
            Err(_) => return closed(json!({ "status": null, "reason": "鍵を送れる形にできませんでした。" })),
        },
        Err(error) => return closed(refusal(&error)),
    };
    let mut socket = match tungstenite::connect(request) {
        Ok((socket, _)) => socket,
        Err(error) => return closed(refusal(&error)),
    };
    if let Err(error) = timeout(&socket) {
        return closed(json!({ "status": null, "reason": error.to_string() }));
    }
    sink.emit("remote", json!({ "link": id, "kind": "opened" }));
    loop {
        if stop.load(Ordering::Relaxed) {
            let _ = socket.close(None);
            return closed(json!({ "status": null, "reason": "closed here" }));
        }
        for text in written.try_iter() {
            if socket.send(Message::Text(text)).is_err() {
                return closed(json!({ "status": null, "reason": "送れませんでした。" }));
            }
        }
        match socket.read() {
            Ok(Message::Text(text)) => sink.emit("remote", json!({ "link": id, "kind": "message", "text": text.to_string() })),
            Ok(Message::Close(frame)) => return closed(json!({ "status": null, "reason": frame.map(|frame| frame.reason.to_string()).unwrap_or_default() })),
            Ok(_) => {}
            Err(tungstenite::Error::Io(error)) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(error) => return closed(json!({ "status": null, "reason": error.to_string() })),
        }
    }
}

impl Remotes {
    pub fn new(sink: Arc<dyn Sink>) -> Self {
        Self { sink, next: AtomicU32::new(1), link: Arc::new(Mutex::new(None)) }
    }

    /// Opens the socket, letting go of one opened before. Answers the link's number, which its events carry.
    pub fn open(&self, open: Open) -> Answer {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, written) = channel::<String>();
        let stop = Arc::new(AtomicBool::new(false));
        let mut link = self.link.lock().map_err(|_| "接続の状態を読めませんでした。".to_string())?;
        if let Some(earlier) = link.take() {
            earlier.stop.store(true, Ordering::Relaxed);
        }
        *link = Some(Link { id, sender, stop: stop.clone() });
        let sink = self.sink.clone();
        std::thread::spawn(move || carry(sink, id, open, written, stop));
        answer(id)
    }

    /// Sends one text down the socket; false when there is none to send it down.
    pub fn send(&self, text: Text) -> Answer {
        let link = self.link.lock().map_err(|_| "接続の状態を読めませんでした。".to_string())?;
        answer(link.as_ref().map(|link| link.sender.send(text.text).is_ok()).unwrap_or(false))
    }

    pub fn close(&self) -> Answer {
        self.close_all();
        answer(true)
    }

    pub fn close_all(&self) {
        if let Ok(mut link) = self.link.lock() {
            if let Some(earlier) = link.take() {
                earlier.stop.store(true, Ordering::Relaxed);
                let _ = earlier.id;
            }
        }
    }
}
