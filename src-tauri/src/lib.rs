pub mod core;
mod bandwidth;
mod engine_http;
mod engine_ytdlp;
mod geoip;
mod engine_torrent;
mod torrent_map;
pub mod ext;
mod grab;
pub mod host;
mod jobs;
mod labels;
mod probe;
mod queue_hold;
pub mod register;
mod settings;
mod tools;
mod update;
mod util;

use crate::core::{core, ConfirmRequest, StartRequest};
use crate::settings::Settings;
use serde_json::Value;
use std::sync::Arc;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

/// Brings a window in front of the browser. Windows doesn't let an app in the background take
/// the focus, so the window goes on top for a moment (which it does allow) and then back to
/// normal, unless the person had pinned it on top.
pub fn bring_forward(w: &tauri::WebviewWindow) {
    let _ = w.show();
    let _ = w.unminimize();
    let pinned = w.is_always_on_top().unwrap_or(false);
    if !pinned {
        let _ = w.set_always_on_top(true);
    }
    let _ = w.set_focus();
    if !pinned {
        let w2 = w.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            let _ = w2.set_always_on_top(false);
        });
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        bring_forward(&w);
    }
}

/// One window per download: it asks first, then shows that download's progress.
pub fn open_download_window(app: &AppHandle, job_id: &str) {
    let label = format!("dl-{job_id}");
    if let Some(w) = app.get_webview_window(&label) {
        bring_forward(&w);
        return;
    }
    let app2 = app.clone();
    let id = job_id.to_string();
    // Built off the main thread: on Windows, creating a webview from the main thread's own
    // event handling deadlocks.
    tauri::async_runtime::spawn(async move {
        let url = WebviewUrl::App(format!("index.html#/download/{id}").into());
        let builder = WebviewWindowBuilder::new(&app2, &label, url)
            .title("Spool")
            .inner_size(480.0, 720.0)
            .min_inner_size(420.0, 520.0)
            .resizable(true)
            .center()
            .focused(true);
        if let Ok(w) = with_title_bar(builder).build() {
            bring_forward(&w);
        }
    });
}

/// The "Grab links" window for a list of files the extension found on a page.
pub fn open_grab_window(app: &AppHandle, grab_id: &str) {
    let label = format!("grab-{grab_id}");
    if let Some(w) = app.get_webview_window(&label) {
        bring_forward(&w);
        return;
    }
    let app2 = app.clone();
    let id = grab_id.to_string();
    tauri::async_runtime::spawn(async move {
        let url = WebviewUrl::App(format!("index.html#/grab/{id}").into());
        let builder = WebviewWindowBuilder::new(&app2, &label, url)
            .title("Spool · Grab links")
            .inner_size(1120.0, 760.0)
            .min_inner_size(760.0, 520.0)
            .resizable(true)
            .center()
            .focused(true);
        if let Ok(w) = with_title_bar(builder).build() {
            bring_forward(&w);
        }
    });
}

/// Windows and Linux: no system frame, Spool draws its own title bar. macOS: the system's
/// traffic-light buttons over Spool's bar (it leaves room for them and hides its own buttons).
#[cfg(not(target_os = "macos"))]
fn with_title_bar<'a, R: tauri::Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    b.decorations(false)
}

#[cfg(target_os = "macos")]
fn with_title_bar<'a, R: tauri::Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    b.decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 13.0))
}

// ---------- tray ----------

/// The tray menu as last built: which downloads it lists (rebuilt only when that changes) and
/// their items, whose text is updated in place so an open menu is never swapped out.
struct TrayMenu {
    shape: String,
    tip: String,
    items: Vec<(MenuItem<tauri::Wry>, String)>,
}
static TRAY: Mutex<Option<TrayMenu>> = Mutex::new(None);

fn short(name: &str, max: usize) -> String {
    let chars: Vec<char> = name.chars().collect();
    if chars.len() <= max {
        name.to_string()
    } else {
        format!("{}…", chars[..max - 1].iter().collect::<String>().trim_end())
    }
}

fn tray_line(j: &jobs::Job) -> String {
    let name = short(if j.file_name.is_empty() { &j.title } else { &j.file_name }, 42);
    let state = if j.status == jobs::Status::Paused {
        "Paused".to_string()
    } else if j.status == jobs::Status::Saving {
        "Saving".to_string()
    } else if j.size > 0 {
        format!("{}%", ((j.downloaded as f64 / j.size as f64) * 100.0).floor() as u64)
    } else if j.fraction > 0.0 {
        format!("{}%", (j.fraction * 100.0).floor() as u64)
    } else {
        "…".to_string()
    };
    format!("{state}   {name}")
}

/// The tray menu lists the downloads in progress (click one to see its window), with Pause all
/// or Resume all. The tooltip sums them up.
pub fn refresh_tray(app: &AppHandle, all: &[jobs::Job]) {
    let Some(tray) = app.tray_by_id("main") else { return };
    let active: Vec<&jobs::Job> = all.iter().filter(|j| j.status.is_running() || j.status == jobs::Status::Paused).take(8).collect();
    let running = active.iter().filter(|j| j.status.is_running()).count();
    let lines: Vec<String> = active.iter().map(|j| tray_line(j)).collect();
    let update = update::status();
    let offer = if update.available.is_empty() { String::new() } else { format!("Install Spool {}…", update.available) };
    let shape = format!("{}|{}|{offer}", running > 0, active.iter().map(|j| j.id.as_str()).collect::<Vec<_>>().join(","));
    let tip = match running {
        0 if active.is_empty() => "Spool".to_string(),
        0 => format!("Spool · {} paused", active.len()),
        n => format!("Spool · {n} downloading"),
    };
    let mut state = TRAY.lock().unwrap();
    if let Some(t) = state.as_mut().filter(|t| t.shape == shape) {
        for ((item, shown), line) in t.items.iter_mut().zip(&lines) {
            if shown != line {
                let _ = item.set_text(line);
                *shown = line.clone();
            }
        }
        if t.tip != tip {
            let _ = tray.set_tooltip(Some(&tip));
            t.tip = tip;
        }
        return;
    }
    let _ = tray.set_tooltip(Some(&tip));
    let mut items = Vec::new();
    let manual_held = core::queue_state().manual_held;
    let mut build = || -> tauri::Result<Menu<tauri::Wry>> {
        let menu = Menu::new(app)?;
        if !active.is_empty() {
            menu.append(&MenuItem::with_id(app, "hdr", if running > 0 { "Downloading" } else { "Paused" }, false, None::<&str>)?)?;
            for (j, line) in active.iter().zip(&lines) {
                let item = MenuItem::with_id(app, format!("job:{}", j.id), line, true, None::<&str>)?;
                menu.append(&item)?;
                items.push((item, line.clone()));
            }
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            if manual_held {
                menu.append(&MenuItem::with_id(app, "resumeall", "Resume all", true, None::<&str>)?)?;
            } else if running > 0 {
                menu.append(&MenuItem::with_id(app, "pauseall", "Pause all", true, None::<&str>)?)?;
            }
        }
        if !offer.is_empty() {
            menu.append(&MenuItem::with_id(app, "update", &offer, true, None::<&str>)?)?;
        }
        menu.append(&MenuItem::with_id(app, "open", "Open Spool", true, None::<&str>)?)?;
        menu.append(&MenuItem::with_id(app, "folder", "Open downloads folder", true, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?)?;
        Ok(menu)
    };
    if let Ok(menu) = build() {
        let _ = tray.set_menu(Some(menu));
        *state = Some(TrayMenu { shape, tip, items });
    }
}

fn pause_all() {
    core::pause_all_jobs();
}

fn resume_all() {
    core::resume_all_jobs();
}

// ---------- commands the windows call ----------

/// "Show in main window" on a download's title bar.
#[tauri::command]
fn show_in_main(app: AppHandle, id: String) {
    show_main_window(&app);
    let _ = app.emit_to("main", "select-job", id);
}

#[tauri::command]
fn get_jobs() -> Vec<jobs::Job> {
    core().jobs.snapshot()
}

#[tauri::command]
fn get_job(id: String) -> Option<jobs::Job> {
    core().jobs.get(&id)
}

#[tauri::command]
async fn request_download(request: StartRequest) -> Result<String, String> {
    core::request(request)
}

#[tauri::command]
fn confirm_download(id: String, request: ConfirmRequest) -> Result<(), String> {
    core::confirm(&id, request)
}

#[tauri::command]
fn get_grab(id: String) -> Option<grab::GrabSession> {
    grab::get(&id)
}

#[tauri::command]
fn grab_download(app: AppHandle, id: String, request: grab::GrabDownload) -> Result<usize, String> {
    let n = grab::download(&id, request)?;
    // The picked files are in the Downloads list now: show it, and close the picker.
    show_main_window(&app);
    let _ = app.emit_to("main", "show-view", "active");
    if let Some(w) = app.get_webview_window(&format!("grab-{id}")) {
        let _ = w.close();
    }
    Ok(n)
}

/// "Grab links" on a tab in the main window: the extension lists that page's files and Spool
/// opens its Grab links window (or the extension says why it couldn't: "grab-failed").
#[tauri::command]
fn grab_tab(tab_id: i64) -> Result<(), String> {
    if !core().hub.connected() {
        return Err("The browser extension isn't connected.".into());
    }
    core().hub.broadcast(&serde_json::json!({ "type": "grab_tab", "tabId": tab_id }));
    Ok(())
}

#[tauri::command]
fn start_now(id: String) {
    core::start_now(&id);
}

#[tauri::command]
fn pause_job(id: String) {
    core::pause(&id);
}

#[tauri::command]
fn resume_job(id: String) {
    core::resume(&id);
}

#[tauri::command]
fn cancel_job(id: String) {
    core::cancel(&id);
}

#[tauri::command]
fn set_job_labels(id: String, category: String, tags: Vec<String>) -> Result<(), String> {
    core::set_job_labels(&id, &category, &tags)
}

#[tauri::command]
fn pause_all_jobs() {
    core::pause_all_jobs();
}

#[tauri::command]
fn resume_all_jobs() {
    core::resume_all_jobs();
}

#[tauri::command]
fn queue_state() -> crate::queue_hold::QueueState {
    core::queue_state()
}

#[tauri::command]
fn start_temporary_limit(kbps: u32, minutes: Option<u32>) -> Result<Settings, String> {
    if kbps == 0 || kbps > 1_000_000 {
        return Err("Choose a temporary speed limit between 1 KB/s and 1,000,000 KB/s.".into());
    }
    if minutes == Some(0) {
        return Err("Choose a time longer than zero minutes.".into());
    }
    let c = core();
    let settings = c.settings.update(|s| {
        s.temporary_limit_kbps = kbps;
        s.temporary_limit_until = minutes.map(|m| crate::jobs::now_ms() + m as u64 * 60_000);
    });
    core::broadcast_settings(c);
    Ok(settings)
}

#[tauri::command]
fn stop_temporary_limit() -> Settings {
    let c = core();
    let settings = c.settings.update(|s| {
        s.temporary_limit_kbps = 0;
        s.temporary_limit_until = None;
    });
    core::broadcast_settings(c);
    settings
}

#[tauri::command]
fn remove_jobs(ids: Vec<String>) {
    core::remove(&ids);
}

#[tauri::command]
fn set_job_limit(id: String, on: bool) {
    let limit = if on { core().settings.get().speed_limit_kbps } else { 0 };
    core().jobs.update(&id, |j| j.limit_kbps = limit);
}

#[tauri::command]
fn show_job(id: String) -> Result<(), String> {
    let job = core().jobs.get(&id).ok_or("That download is no longer in the list.")?;
    let target = job.paths.first().cloned().unwrap_or(job.dir);
    let target = std::path::Path::new(&target);
    // Explorer would open the Documents folder instead of saying the folder isn't there.
    if !target.exists() && !target.parent().map(|p| p.is_dir()).unwrap_or(false) {
        return Err(format!("That folder isn't there: {}", target.display()));
    }
    util::reveal(target);
    Ok(())
}

/// Opens the finished file with its usual program (Play / Open).
#[tauri::command]
fn open_job_file(id: String) -> Result<(), String> {
    let path = core().jobs.get(&id).and_then(|j| j.paths.first().cloned()).ok_or("There is no saved file to open.")?;
    let path = std::path::Path::new(&path);
    // Explorer would open the Documents folder instead of saying the file is gone.
    if !path.exists() {
        return Err(format!("The file was moved or deleted: {}", path.display()));
    }
    util::open_path(path);
    Ok(())
}

#[tauri::command]
fn reschedule_job(id: String, start_at: u64) -> Result<(), String> {
    core::reschedule(&id, start_at)
}

#[tauri::command]
async fn open_job_window(app: AppHandle, id: String) {
    open_download_window(&app, &id);
}

#[tauri::command]
fn open_download_folder() {
    let dir = core::download_dir(core());
    let _ = std::fs::create_dir_all(&dir);
    util::reveal(&dir);
}

/// The browser extension ships inside the app folder, ready for "Load unpacked".
#[tauri::command]
fn open_extension_folder(app: AppHandle) {
    let bundled = app.path().resource_dir().map(|d| d.join("extension")).ok().filter(|d| d.join("manifest.json").is_file());
    let dev = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("extension");
    let dir = bundled.unwrap_or(dev);
    util::open_path(&dir);
}

#[tauri::command]
async fn pick_folder(app: AppHandle, start: String) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Choose where to save");
    if !start.is_empty() {
        dialog = dialog.set_directory(start);
    }
    dialog.pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    rx.await.ok().flatten()
}

#[tauri::command]
fn get_tabs() -> Option<Value> {
    core().hub.tabs()
}

#[tauri::command]
fn extension_connected() -> bool {
    core().hub.connected()
}

#[tauri::command]
fn focus_tab(tab_id: i64) {
    core().hub.broadcast(&serde_json::json!({ "type": "focus_tab", "tabId": tab_id }));
}

#[tauri::command]
fn rescan_tab(tab_id: i64) {
    core().hub.broadcast(&serde_json::json!({ "type": "rescan_tab", "tabId": tab_id }));
}

#[tauri::command]
fn tools_status() -> tools::ToolsStatus {
    core().tools.status()
}

#[tauri::command]
async fn setup_tools() -> Result<(), String> {
    let tools = core().tools.clone();
    tools.setup().await.map_err(|e| format!("{e:#}"))?;
    tools.check_updates().await;
    Ok(())
}

#[tauri::command]
async fn check_updates() -> tools::ToolsStatus {
    let tools = core().tools.clone();
    tools.check_updates().await;
    tools.status()
}

#[tauri::command]
async fn update_tools() -> Result<String, String> {
    let tools = core().tools.clone();
    tools.update_ytdlp().await.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn update_and_retry(id: String) -> Result<(), String> {
    core::update_and_retry(&id).await
}

#[tauri::command]
async fn reprobe(id: String) {
    core::reprobe(&id).await;
}

/// The sidebar section the main window should show now, once (set when a torrent is opened).
#[tauri::command]
fn take_view() -> Option<String> {
    core::take_view()
}

/// The live files, peers and trackers of a torrent job.
#[tauri::command]
async fn torrent_details(id: String) -> Result<engine_torrent::TorrentDetails, String> {
    let gid = core().jobs.get(&id).map(|j| j.torrent.gid).unwrap_or_default();
    if gid.is_empty() {
        return Ok(engine_torrent::TorrentDetails::default());
    }
    Ok(engine_torrent::details(&gid).await)
}

#[tauri::command]
async fn torrent_engine_status() -> engine_torrent::EngineStatus {
    engine_torrent::engine_status().await
}

#[tauri::command]
async fn torrent_stop_seeding(id: String) -> Result<(), String> {
    engine_torrent::stop_seeding(&id).await
}

#[tauri::command]
async fn torrent_start_seeding(id: String) -> Result<(), String> {
    engine_torrent::start_seeding(&id).await
}

#[tauri::command]
async fn torrent_set_files(id: String, only_files: Option<Vec<usize>>) -> Result<(), String> {
    let c = core();
    let job = c.jobs.get(&id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    if let Some(list) = &only_files {
        if list.is_empty() {
            return Err("Select at least one file.".into());
        }
    }
    let gid = job.torrent.gid.clone();
    if !gid.is_empty() {
        engine_torrent::set_files(&gid, only_files.clone()).await?;
    }
    c.jobs.update(&id, |j| j.torrent.selected_files = only_files);
    Ok(())
}

#[tauri::command]
async fn torrent_recheck(id: String) -> Result<(), String> {
    engine_torrent::recheck(&id).await
}

#[tauri::command]
async fn torrent_reannounce(id: String) -> Result<(), String> {
    engine_torrent::reannounce(&id).await
}

#[tauri::command]
async fn torrent_set_trackers(id: String, trackers: Vec<String>) -> Result<(), String> {
    engine_torrent::set_trackers(&id, trackers).await
}

#[tauri::command]
async fn torrent_preview(id: String) -> Result<engine_torrent::TorrentPreview, String> {
    engine_torrent::preview(&id).await
}

#[tauri::command]
async fn remove_torrent_with_files(id: String) -> Result<(), String> {
    core::remove_with_files(&id).await
}

#[tauri::command]
async fn torrent_export(app: AppHandle, id: String) -> Result<Option<String>, String> {
    let job = core().jobs.get(&id).ok_or_else(|| "That torrent is gone.".to_string())?;
    let bytes = engine_torrent::export_bytes(&id).await?;
    let base = if job.torrent.name.trim().is_empty() { "torrent".to_string() } else { crate::util::clean_name(&job.torrent.name) };
    let suggested = format!("{base}.torrent");
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Save .torrent")
        .add_filter("Torrent file", &["torrent"])
        .set_file_name(suggested)
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let Some(path) = rx.await.ok().flatten() else { return Ok(None) };
    std::fs::write(&path, &bytes).map_err(|e| format!("The .torrent could not be saved: {e}"))?;
    Ok(Some(path))
}

/// "Change link" on a paused or failed download: swap in a fresh URL and look at it again.
/// The engine re-checks size and ETag on resume, so a different file starts over cleanly.
#[tauri::command]
fn update_job_url(id: String, url: String) -> Result<(), String> {
    if !crate::torrent_map::has_scheme(&url, "http://") && !crate::torrent_map::has_scheme(&url, "https://") {
        return Err("That is not a web address.".into());
    }
    let c = core();
    let Some(job) = c.jobs.get(&id) else {
        return Err("This download is gone.".into());
    };
    if !matches!(job.status, jobs::Status::Paused | jobs::Status::Error | jobs::Status::Cancelled) {
        return Err("You can only change the link of a paused or failed download.".into());
    }
    c.jobs.update(&id, |j| {
        j.url = url;
        j.probe = "probing".into();
        j.probe_error.clear();
        j.note = "Link changed; Spool re-checks it before resuming.".into();
    });
    Ok(())
}

#[tauri::command]
fn get_settings() -> Settings {
    core().settings.get()
}

/// Changes only the settings in `patch`, so a window whose copy is out of date can't undo a
/// change made elsewhere. The windows hear about it before the torrent session is rebuilt (which
/// can take seconds); the answer comes once that is done.
#[tauri::command]
async fn patch_settings(patch: Value) -> Result<Settings, String> {
    let c = core();
    let (before, saved) = c.settings.patch(&patch)?;
    core::broadcast_settings(c);
    if !before.stop_seeding_after_download && saved.stop_seeding_after_download {
        engine_torrent::stop_all_seeding(&c.jobs).await;
    }
    if crate::settings::torrent_sync_needed(&before, &saved) {
        engine_torrent::sync_settings().await;
    }
    Ok(c.settings.get())
}

#[tauri::command]
fn app_update_status() -> update::UpdateStatus {
    update::status()
}

#[tauri::command]
async fn check_app_update(app: AppHandle) -> update::UpdateStatus {
    update::check(&app, false).await
}

#[tauri::command]
async fn install_app_update(app: AppHandle) -> Result<(), String> {
    update::install(app).await
}

#[tauri::command]
fn open_releases_page() {
    util::open_url(update::RELEASES_PAGE);
}

/// Spool's page on the Chrome Web Store, where the extension is added from (Edge and Brave too).
#[tauri::command]
fn open_store_page() {
    util::open_url("https://chromewebstore.google.com/detail/spool/dbfballmknbkpfeikhfgegihmgffhcep");
}

/// The browser extension that last said hello: its version, and how it was added ("normal" from
/// a store, "development" from a folder).
#[tauri::command]
fn extension_info() -> Option<Value> {
    core().hub.info()
}

#[tauri::command]
fn app_info() -> Value {
    serde_json::json!({ "version": env!("CARGO_PKG_VERSION"), "downloadDir": core::download_dir(core()).display().to_string() })
}

// ---------- app ----------

pub fn run() {
    let background = std::env::args().any(|a| a == "--background");
    // A .torrent opened from Explorer arrives as an argument: start its download once core is up.
    let torrents: Vec<String> = std::env::args().skip(1).filter(|a| a.to_lowercase().ends_with(".torrent")).collect();
    let mut context = tauri::generate_context!();
    // A test copy pointed at an update server on this computer (STREAMPULSE_UPDATE_URL) may use
    // plain http; everything else must be https.
    if std::env::var("STREAMPULSE_UPDATE_URL").map(|u| u.starts_with("http://127.0.0.1:")).unwrap_or(false) {
        if let Some(Value::Object(updater)) = context.config_mut().plugins.0.get_mut("updater") {
            updater.insert("dangerousInsecureTransportProtocol".into(), Value::Bool(true));
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A .torrent opened from Explorer while Spool is already running: start it here.
            let mut opened = false;
            for a in args.iter() {
                if a.to_lowercase().ends_with(".torrent") {
                    opened = true;
                    let title = std::path::Path::new(a).file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
                    let _ = core::request(StartRequest { url: a.clone(), title, ..Default::default() });
                }
            }
            if opened || !args.iter().any(|a| a == "--background") {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(dir) = handle.path().resource_dir() {
                crate::geoip::init(dir.join("geoip").join("dbip-country-lite.mmdb"));
            }
            let tools = Arc::new(tools::Tools::new());
            {
                let h = handle.clone();
                tools.set_listener(move |status| {
                    let _ = h.emit("tools", status);
                });
            }
            let c = core::init(core::Core {
                jobs: Arc::new(jobs::JobManager::load(util::data_dir().join("jobs.json"))),
                tools: tools.clone(),
                hub: ext::ExtHub::default(),
                settings: settings::SettingsStore::load(),
                app: handle.clone(),
            });
            // A test copy on its own channel leaves the browser registration alone.
            if std::env::var_os("STREAMPULSE_PIPE").is_some() {
            } else if let Err(e) = register::register() {
                eprintln!("register: {e:#}");
            }
            if c.settings.get().start_with_windows {
                settings::set_run_at_login(true); // keeps the entry pointing at this copy of the app
            }
            ext::spawn_server();
            core::spawn_ticker(c.clone());
            core::spawn_scheduler(c.clone());
            // A .torrent opened from Explorer (this first launch): start its download.
            for path in &torrents {
                let title = std::path::Path::new(path).file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
                if let Err(e) = core::request(StartRequest { url: path.clone(), title, ..Default::default() }) {
                    eprintln!("torrent: {e}");
                }
            }
            {
                let (jobs, settings) = (c.jobs.clone(), c.settings.get());
                tauri::async_runtime::spawn(async move {
                    engine_torrent::startup(jobs, &settings).await;
                });
            }
            // On every start: see what is installed, then (if wanted) look for updates. Nothing is
            // downloaded here; the window asks the person first.
            let check = c.settings.get().check_updates_on_open;
            let updated_app = handle.clone();
            tauri::async_runtime::spawn(async move {
                tools.detect().await;
                // what was downloading when Spool updated itself carries on, and the window
                // comes up to say Spool was updated
                if update::resume_after_update() {
                    update::mark_just_updated(&updated_app);
                    show_main_window(&updated_app);
                }
                if check {
                    tools.check_updates().await;
                }
            });
            // Spool's own updates: checked now and twice a day, installed only when asked.
            update::spawn_checker(handle.clone());

            // Tray icon: downloads keep going when the windows are closed or hidden. Its menu is
            // filled in by refresh_tray as downloads come and go.
            let open = MenuItem::with_id(app, "open", "Open Spool", true, None::<&str>)?;
            let folder = MenuItem::with_id(app, "folder", "Open downloads folder", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &folder, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("icon"))
                .tooltip("Spool")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" | "update" => show_main_window(app),
                    "folder" => open_download_folder(),
                    "quit" => app.exit(0),
                    "pauseall" => pause_all(),
                    "resumeall" => resume_all(),
                    other => {
                        if let Some(id) = other.strip_prefix("job:") {
                            open_download_window(app, id);
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            refresh_tray(&handle, &c.jobs.snapshot());

            if !background {
                show_main_window(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window hides it to the tray; Quit in the tray menu exits.
            // Download windows close normally (their download carries on).
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // Closing a "Grab links" window forgets its list (and the cookies that came with it).
            if let WindowEvent::Destroyed = event {
                if let Some(id) = window.label().strip_prefix("grab-") {
                    grab::close(id);
                }
            }
            // Closing a download window before pressing Start means "never mind".
            if let WindowEvent::Destroyed = event {
                if let Some(id) = window.label().strip_prefix("dl-") {
                    let id = id.to_string();
                    tauri::async_runtime::spawn(async move {
                        let waiting = crate::core::core().jobs.get(&id).map(|j| j.status == jobs::Status::Pending).unwrap_or(false);
                        if waiting {
                            crate::core::cancel(&id);
                        }
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_jobs,
            get_job,
            request_download,
            confirm_download,
            pause_job,
            resume_job,
            cancel_job,
            remove_jobs,
            set_job_limit,
            show_job,
            open_job_file,
            open_job_window,
            open_download_folder,
            open_extension_folder,
            pick_folder,
            get_tabs,
            extension_connected,
            focus_tab,
            rescan_tab,
            tools_status,
            setup_tools,
            check_updates,
            update_tools,
            update_and_retry,
            reprobe,
            update_job_url,
            take_view,
    torrent_details, torrent_engine_status, torrent_stop_seeding, torrent_start_seeding, torrent_set_files,
    torrent_recheck, torrent_reannounce, torrent_set_trackers, torrent_preview,
    remove_torrent_with_files, torrent_export,
            get_settings,
            patch_settings,
            reschedule_job,
            show_in_main,
            app_info,
            get_grab,
            grab_download,
            grab_tab,
            start_now,
            set_job_labels,
            pause_all_jobs,
            resume_all_jobs,
            queue_state,
            start_temporary_limit,
            stop_temporary_limit,
            app_update_status,
            check_app_update,
            install_app_update,
            open_releases_page,
            open_store_page,
            extension_info
        ])
        .build(context)
        .expect("error while running Spool")
        .run(|_app, _event| {
            // macOS: clicking the Dock icon brings back the main window after it was closed to
            // the tray.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_main_window(_app);
            }
        });
}
