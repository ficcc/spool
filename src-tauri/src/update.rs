//! Spool's own updates. When Spool opens (and twice a day while it runs) it reads latest.json
//! from the newest GitHub release; when that names a newer version, the main window and the tray
//! offer it. Nothing is downloaded until the person presses Install. The download is checked
//! against the public key in tauri.conf.json, so only builds signed with Spool's private key
//! (kept as a GitHub secret, used by the release workflow) are ever installed.
//!
//! Downloads running at that moment are paused cleanly first and start again on their own once
//! the new version opens.

use crate::core::core;
use crate::jobs::Status;
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where the person can download a release by hand (a Linux .deb install, or when updating failed).
pub const RELEASES_PAGE: &str = "https://github.com/ficcc/spool/releases/latest";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: String,
    /// the newer version on offer, or "" when there is none (or no check yet)
    pub available: String,
    /// what's new in it, from the release notes
    pub notes: String,
    /// false where Spool can't replace itself (installed from a Linux .deb): the window offers
    /// the download page instead
    pub can_install: bool,
    /// "" | checking | uptodate | downloading | installing | error
    pub state: String,
    pub downloaded: u64,
    pub total: u64,
    pub error: String,
    /// when the last check finished (ms since 1970), 0 for never
    pub checked_at: u64,
    /// this run is the first of a version Spool just updated itself to
    pub just_updated: bool,
}

static STATUS: Mutex<Option<UpdateStatus>> = Mutex::new(None);
static PENDING: Mutex<Option<Update>> = Mutex::new(None);
const RESUME_FILE: &str = "resume-after-update.json";

fn can_install() -> bool {
    // An AppImage replaces itself; a .deb belongs to the system's package manager.
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

fn fresh() -> UpdateStatus {
    UpdateStatus { current: env!("CARGO_PKG_VERSION").into(), can_install: can_install(), ..Default::default() }
}

pub fn status() -> UpdateStatus {
    STATUS.lock().unwrap().clone().unwrap_or_else(fresh)
}

/// Changes the status and tells the windows and the tray.
fn set(app: &AppHandle, f: impl FnOnce(&mut UpdateStatus)) {
    let s = {
        let mut guard = STATUS.lock().unwrap();
        let mut s = guard.clone().unwrap_or_else(fresh);
        f(&mut s);
        *guard = Some(s.clone());
        s
    };
    let _ = app.emit("app-update", &s);
    crate::refresh_tray(app, &core().jobs.snapshot());
}

/// Asks GitHub whether a newer Spool is out. `quiet` (the automatic checks): a failure, such as
/// being offline, is kept for Settings but not shown as an error.
pub async fn check(app: &AppHandle, quiet: bool) -> UpdateStatus {
    if matches!(status().state.as_str(), "checking" | "downloading" | "installing") {
        return status();
    }
    set(app, |s| {
        s.state = "checking".into();
        s.error.clear();
    });
    let found = async {
        let mut builder = app.updater_builder();
        // A test copy asks a local server instead of GitHub.
        if let Ok(url) = std::env::var("STREAMPULSE_UPDATE_URL") {
            builder = builder.endpoints(vec![url.parse()?])?;
        }
        anyhow::Ok(builder.build()?.check().await?)
    }
    .await;
    let now = crate::jobs::now_ms();
    match found {
        Ok(Some(update)) => {
            let (version, notes) = (update.version.clone(), update.body.clone().unwrap_or_default());
            *PENDING.lock().unwrap() = Some(update);
            set(app, |s| {
                s.state.clear();
                s.available = version;
                s.notes = notes;
                s.checked_at = now;
            });
        }
        Ok(None) => {
            *PENDING.lock().unwrap() = None;
            set(app, |s| {
                s.state = "uptodate".into();
                s.available.clear();
                s.notes.clear();
                s.checked_at = now;
            });
        }
        Err(e) => {
            let msg = friendly(&format!("{e:#}"));
            set(app, |s| {
                s.state = if quiet { String::new() } else { "error".into() };
                s.error = msg;
                s.checked_at = now;
            });
        }
    }
    status()
}

fn friendly(raw: &str) -> String {
    let low = raw.to_lowercase();
    if low.contains("signature") {
        "The update's signature didn't match, so it wasn't installed.".into()
    } else if low.contains("dns") || low.contains("connect") || low.contains("timed out") || low.contains("network") {
        "Couldn't reach GitHub. Check your internet connection and try again.".into()
    } else {
        format!("Couldn't update Spool: {}", raw.lines().next().unwrap_or(raw))
    }
}

/// Downloads the update, pauses running downloads, installs it and restarts Spool.
pub async fn install(app: AppHandle) -> Result<(), String> {
    if !can_install() {
        return Err("This copy of Spool was installed from a .deb package: download the new one from the releases page.".into());
    }
    let Some(update) = PENDING.lock().unwrap().take() else {
        return Err("No update is waiting. Check for updates again.".into());
    };
    set(&app, |s| {
        s.state = "downloading".into();
        s.downloaded = 0;
        s.total = 0;
        s.error.clear();
    });
    let progress_app = app.clone();
    let mut got = 0u64;
    let mut last = Instant::now();
    let bytes = update
        .download(
            move |chunk, total| {
                got += chunk as u64;
                if last.elapsed() >= Duration::from_millis(200) {
                    last = Instant::now();
                    set(&progress_app, |s| {
                        s.downloaded = got;
                        s.total = total.unwrap_or(0);
                    });
                }
            },
            || {},
        )
        .await;
    let bytes = match bytes {
        Ok(b) => b,
        Err(e) => {
            let msg = friendly(&format!("{e:#}"));
            *PENDING.lock().unwrap() = Some(update);
            set(&app, |s| {
                s.state = "error".into();
                s.error = msg.clone();
            });
            return Err(msg);
        }
    };
    set(&app, |s| {
        s.state = "installing".into();
        s.downloaded = s.total.max(s.downloaded);
    });
    pause_for_update().await;
    // Windows: the installer takes over and this process ends here; it opens the new Spool when
    // it's done. macOS and Linux: the files are replaced, then Spool restarts itself.
    if let Err(e) = update.install(bytes) {
        let msg = friendly(&format!("{e:#}"));
        let _ = resume_after_update();
        set(&app, |s| {
            s.state = "error".into();
            s.error = msg.clone();
        });
        return Err(msg);
    }
    app.restart();
}

/// Pauses what is downloading (or waiting its turn) and remembers it for the new version. The
/// file is written even with nothing to resume: it also tells the new version it was just
/// installed, so it opens its window (Spool may have been started hidden, in the tray).
async fn pause_for_update() {
    let c = core();
    let ids: Vec<String> = c.jobs.snapshot().iter().filter(|j| j.is_running() || j.status == Status::Queued).map(|j| j.id.clone()).collect();
    let _ = std::fs::write(crate::util::data_dir().join(RESUME_FILE), serde_json::to_vec(&ids).unwrap_or_default());
    if ids.is_empty() {
        return;
    }
    for id in &ids {
        crate::core::pause(id);
    }
    // Give the engines a moment to stop and note where each part got to, then save the list.
    for _ in 0..30 {
        if !c.jobs.snapshot().iter().any(|j| j.is_running()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    c.jobs.touch();
    let _ = c.jobs.take_changes();
}

/// After an update: starts again what was paused for it. True when Spool was just updated.
pub fn resume_after_update() -> bool {
    let path = crate::util::data_dir().join(RESUME_FILE);
    let Ok(bytes) = std::fs::read(&path) else { return false };
    let _ = std::fs::remove_file(&path);
    let ids: Vec<String> = serde_json::from_slice(&bytes).unwrap_or_default();
    for id in ids {
        if core().jobs.get(&id).map(|j| j.status == Status::Paused).unwrap_or(false) {
            crate::core::resume(&id);
        }
    }
    true
}

/// The first run after an update: the window says so.
pub fn mark_just_updated(app: &AppHandle) {
    set(app, |s| s.just_updated = true);
}

/// Checks a few seconds after Spool opens, then every 12 hours while it runs, if Settings allow.
pub fn spawn_checker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            if core().settings.get().check_updates_on_open {
                check(&app, true).await;
            }
            tokio::time::sleep(Duration::from_secs(12 * 60 * 60)).await;
        }
    });
}
