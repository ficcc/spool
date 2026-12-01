//! The person's choices, saved in %LOCALAPPDATA%\com.streampulse.app\settings.json.

use crate::util::data_dir;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Show the confirm window before every download.
    pub ask_before_download: bool,
    pub connections: u32,
    /// "mp3" or "m4a"
    pub audio_format: String,
    /// Empty = Downloads\Spool
    pub download_dir: String,
    pub start_with_windows: bool,
    /// Take over downloads the browser starts.
    pub catch_downloads: bool,
    /// Sites where the browser keeps its own downloads ("example.com").
    pub skip_sites: Vec<String>,
    pub close_window_when_done: bool,
    /// After Start, the download window tucks itself into the tray (the download carries on).
    pub hide_window_after_start: bool,
    pub check_updates_on_open: bool,
    /// Speed limit used when "Limit speed" is switched on for a download, in KB/s.
    pub speed_limit_kbps: u32,
    /// Remembered "Not now" for this yt-dlp version, so it is not asked again until the next one.
    pub skipped_ytdlp_version: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            ask_before_download: true,
            connections: 8,
            audio_format: "mp3".into(),
            download_dir: String::new(),
            start_with_windows: false,
            catch_downloads: true,
            skip_sites: vec![],
            close_window_when_done: false,
            hide_window_after_start: true,
            check_updates_on_open: true,
            speed_limit_kbps: 1024,
            skipped_ytdlp_version: String::new(),
        }
    }
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<Settings>,
}

impl SettingsStore {
    pub fn load() -> Self {
        let path = data_dir().join("settings.json");
        let inner = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        SettingsStore { path, inner: Mutex::new(inner) }
    }

    pub fn get(&self) -> Settings {
        self.inner.lock().unwrap().clone()
    }

    pub fn set(&self, mut next: Settings) -> Settings {
        next.connections = next.connections.clamp(1, 16);
        if next.audio_format != "m4a" {
            next.audio_format = "mp3".into();
        }
        next.skip_sites = next
            .skip_sites
            .iter()
            .map(|s| s.trim().trim_start_matches("www.").to_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        next.skip_sites.sort();
        next.skip_sites.dedup();
        let before = self.get();
        if before.start_with_windows != next.start_with_windows {
            set_run_at_login(next.start_with_windows);
        }
        *self.inner.lock().unwrap() = next.clone();
        let _ = std::fs::write(&self.path, serde_json::to_vec_pretty(&next).unwrap_or_default());
        next
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> Settings {
        let mut s = self.get();
        f(&mut s);
        self.set(s)
    }
}

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// "Start Spool with Windows": a per-user Run entry that starts it in the tray.
pub fn set_run_at_login(on: bool) {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((key, _)) = hkcu.create_subkey(RUN_KEY) else { return };
    if on {
        if let Ok(exe) = std::env::current_exe() {
            let _ = key.set_value("Spool", &format!("\"{}\" --background", exe.display()));
        }
    } else {
        let _ = key.delete_value("Spool");
    }
    // the entry written by earlier builds, under the old name
    {
        let _ = key.delete_value("StreamPulse");
    }
}
