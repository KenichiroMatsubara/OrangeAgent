//! The app's window. The screen is the web app in `../src`; what it does on the machine it asks
//! of the core, which runs in this same process: one command (`call`) carries the core's command
//! by name, and the core's events are emitted to the screen as they come.
//!
//! The browser pane is a webview of its own laid over the screen where the screen says. Such a
//! page is some site's, so it is given no way to ask anything of the app: every command here
//! refuses a caller that is not the app's own screen.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod update;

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

/// The version running, and the version of a newer build put where it was started from, if any.
#[tauri::command]
async fn app_update(webview: Webview, running: State<'_, update::Running>) -> Result<update::Update, String> {
    own(&webview)?;
    Ok(update::check(running.inner()))
}

/// Ends this app and starts the build on disk in its place. Terminals and agents end with it, as
/// when the app is quit; conversations are kept.
#[tauri::command]
async fn app_relaunch(app: AppHandle, webview: Webview, running: State<'_, update::Running>) -> Result<(), String> {
    own(&webview)?;
    update::relaunch(running.inner())?;
    app.exit(0);
    Ok(())
}

/// The menu bar of a Mac. A key held with ⌘ is offered to the menu bar before the screen hears
/// it, and the menu Tauri puts there when given none closes the window at ⌘W, which ends the app
/// and every terminal and agent with it. So the window's own commands are the menu's items: one
/// chosen, by pointer or by key, is told to the screen by its name (`menu`), and the screen does
/// it (`src/keys.ts`). Copying, pasting, and undoing stay the system's own.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID};

    let item = |name: &str, text: &str, keys: &str| MenuItem::with_id(app, name, text, true, Some(keys));
    let line = || PredefinedMenuItem::separator(app);
    let own = Submenu::with_items(
        app,
        "OrangeDesk",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("OrangeDesk について"), None)?,
            &line()?,
            &PredefinedMenuItem::services(app, Some("サービス"))?,
            &line()?,
            &PredefinedMenuItem::hide(app, Some("OrangeDesk を隠す"))?,
            &PredefinedMenuItem::hide_others(app, Some("ほかを隠す"))?,
            &PredefinedMenuItem::show_all(app, Some("すべてを表示"))?,
            &line()?,
            &PredefinedMenuItem::quit(app, Some("OrangeDesk を終了"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "ファイル",
        true,
        &[
            &item("thread", "新しい会話", "CmdOrCtrl+N")?,
            &item("terminal", "新しいターミナル", "CmdOrCtrl+T")?,
            &line()?,
            &item("finder", "ファイルを開く…", "CmdOrCtrl+P")?,
            &item("repositories", "リポジトリを切り替える…", "CmdOrCtrl+Shift+O")?,
            &item("branches", "ブランチを切り替える…", "CmdOrCtrl+Shift+B")?,
            &line()?,
            &item("close", "タブを閉じる", "CmdOrCtrl+W")?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "編集",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("取り消す"))?,
            &PredefinedMenuItem::redo(app, Some("やり直す"))?,
            &line()?,
            &PredefinedMenuItem::cut(app, Some("カット"))?,
            &PredefinedMenuItem::copy(app, Some("コピー"))?,
            &PredefinedMenuItem::paste(app, Some("ペースト"))?,
            &PredefinedMenuItem::select_all(app, Some("すべてを選択"))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "表示",
        true,
        &[
            &item("side", "サイドバー", "CmdOrCtrl+B")?,
            &item("tools", "右のパネル", "CmdOrCtrl+L")?,
            &item("dock", "ターミナル", "CmdOrCtrl+J")?,
            &line()?,
            &item("files", "ファイル", "CmdOrCtrl+Shift+E")?,
            &item("search", "プロジェクト全体を検索", "CmdOrCtrl+Shift+F")?,
            &item("git", "Git", "CmdOrCtrl+Shift+G")?,
            &line()?,
            &PredefinedMenuItem::fullscreen(app, Some("フルスクリーン"))?,
        ],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "ウィンドウ",
        true,
        &[&PredefinedMenuItem::minimize(app, Some("しまう"))?, &PredefinedMenuItem::maximize(app, Some("拡大／縮小"))?],
    )?;
    Menu::with_items(app, &[&own, &file, &edit, &view, &window])
}

fn main() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu).on_menu_event(|app, event| {
        let _ = app.emit_to(SCREEN, "menu", event.id().as_ref());
    });
    let app = builder
        .setup(|app| {
            let core = Arc::new(Core::new(Arc::new(Screen(app.handle().clone()))));
            app.manage(core);
            app.manage(update::Running::new(app.package_info().version.to_string()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, browser_open, browser_place, browser_navigate, browser_go, browser_close, browser_reset, app_update, app_relaunch])
        .build(tauri::generate_context!())
        .expect("the app starts");
    app.run(|app, event| {
        // Terminals and agents the app started end with it.
        if let RunEvent::Exit = event {
            app.state::<Arc<Core>>().shutdown();
        }
    });
}
