//! The app's window. The screen is the web app in `../src`; what it does on the machine it asks
//! of the core, which runs in this same process: one command (`call`) carries the core's command
//! by name, and the core's events are emitted to the screen as they come.
//!
//! The browser pane is a webview of its own laid over the screen where the screen says. Such a
//! page is some site's, so it is given no way to ask anything of the app: every command here
//! refuses a caller that is not the app's own screen.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use desk_core::{Core, Sink};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, RunEvent, State, Url, Webview, WebviewUrl};

/// The label of the app's own screen.
const SCREEN: &str = "main";
/// What every browser pane's label begins with.
const PANE: &str = "browser-";

struct Screen(AppHandle);

impl Sink for Screen {
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.0.emit_to(SCREEN, event, payload);
    }
}

fn own(webview: &Webview) -> Result<(), String> {
    if webview.label() == SCREEN {
        return Ok(());
    }
    Err("この画面からは呼べません。".to_string())
}

#[tauri::command]
async fn call(webview: Webview, core: State<'_, Arc<Core>>, command: String, args: Value) -> Result<Value, String> {
    own(&webview)?;
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || core.call(&command, args)).await.map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// An address a pane may show: a web page's, and nothing of the machine's own.
fn address(url: &str) -> Result<Url, String> {
    let parsed: Url = url.parse().map_err(|_| format!("開けないアドレスです: {url}"))?;
    if matches!(parsed.scheme(), "http" | "https") {
        return Ok(parsed);
    }
    Err(format!("開けないアドレスです: {url}"))
}

fn pane(app: &AppHandle, label: &str) -> Result<Webview, String> {
    if !label.starts_with(PANE) {
        return Err("ブラウザではありません。".to_string());
    }
    app.get_webview(label).ok_or_else(|| "そのブラウザは閉じられています。".to_string())
}

#[tauri::command]
async fn browser_open(app: AppHandle, webview: Webview, label: String, url: String, bounds: Bounds) -> Result<(), String> {
    own(&webview)?;
    if !label.starts_with(PANE) {
        return Err("ブラウザではありません。".to_string());
    }
    let window = app.get_window(SCREEN).ok_or("ウィンドウがありません。")?;
    let (moved, loaded) = (app.clone(), app.clone());
    let (moving, loading) = (label.clone(), label.clone());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(address(&url)?))
        .on_navigation(move |url| {
            let _ = moved.emit_to(SCREEN, "browser:url", json!({ "label": moving, "url": url.as_str() }));
            true
        })
        .on_page_load(move |webview, payload| {
            let started = matches!(payload.event(), PageLoadEvent::Started);
            let _ = loaded.emit_to(SCREEN, "browser:load", json!({ "label": loading, "url": payload.url().as_str(), "loading": started }));
            let _ = webview;
        });
    window
        .add_child(builder, LogicalPosition::new(bounds.x, bounds.y), LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)))
        .map_err(|error| format!("ブラウザを開けませんでした: {error}"))?;
    Ok(())
}

/// Moves a pane to where the screen now shows it, or out of sight while another tab is in front.
#[tauri::command]
async fn browser_place(app: AppHandle, webview: Webview, label: String, bounds: Option<Bounds>) -> Result<(), String> {
    own(&webview)?;
    let pane = pane(&app, &label)?;
    let Some(bounds) = bounds else { return pane.hide().map_err(|error| error.to_string()) };
    pane.set_position(LogicalPosition::new(bounds.x, bounds.y)).map_err(|error| error.to_string())?;
    pane.set_size(LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0))).map_err(|error| error.to_string())?;
    pane.show().map_err(|error| error.to_string())
}

#[tauri::command]
async fn browser_navigate(app: AppHandle, webview: Webview, label: String, url: String) -> Result<(), String> {
    own(&webview)?;
    pane(&app, &label)?.navigate(address(&url)?).map_err(|error| error.to_string())
}

/// Goes `back`, `forward`, or loads the page again (`reload`).
#[tauri::command]
async fn browser_go(app: AppHandle, webview: Webview, label: String, to: String) -> Result<(), String> {
    own(&webview)?;
    let script = match to.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        _ => return Err("知らない操作です。".to_string()),
    };
    pane(&app, &label)?.eval(script).map_err(|error| error.to_string())
}

#[tauri::command]
async fn browser_close(app: AppHandle, webview: Webview, label: String) -> Result<(), String> {
    own(&webview)?;
    let Ok(pane) = pane(&app, &label) else { return Ok(()) };
    pane.close().map_err(|error| error.to_string())
}

/// Closes every pane, for a screen that starts and knows of none.
#[tauri::command]
async fn browser_reset(app: AppHandle, webview: Webview) -> Result<(), String> {
    own(&webview)?;
    for (label, pane) in app.webviews() {
        if label.starts_with(PANE) {
            let _ = pane.close();
        }
    }
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let core = Arc::new(Core::new(Arc::new(Screen(app.handle().clone()))));
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, browser_open, browser_place, browser_navigate, browser_go, browser_close, browser_reset])
        .build(tauri::generate_context!())
        .expect("the app starts");
    app.run(|app, event| {
        // Terminals and agents the app started end with it.
        if let RunEvent::Exit = event {
            app.state::<Arc<Core>>().shutdown();
        }
    });
}
