//! The person's choices, saved in settings.json in the data folder (see util::data_dir).

use crate::util::data_dir;
use crate::bandwidth::SpeedWindow;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

pub(crate) const MAX_CONNECTIONS: u32 = 32;

/// Clamp a connections-per-download value to the supported 1–32 range.
pub(crate) fn clamp_connections(n: u32) -> u32 {
    n.clamp(1, MAX_CONNECTIONS)
}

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
    /// Proxy for downloads (http://, https:// or socks5:// URL; empty = none).
    pub proxy: String,
    /// Keep sharing finished torrents by default; true stops seeding at completion.
    pub stop_seeding_after_download: bool,
    /// Stop seeding when uploaded/downloaded reaches this ratio (0 = no limit).
    pub seed_ratio_limit: f64,
    /// Stop seeding after this many minutes of sharing (0 = no limit).
    pub seed_time_limit_minutes: u32,
    /// Torrent download limit in KB/s (0 = unlimited).
    pub torrent_download_limit_kbps: u32,
    /// Torrent upload limit in KB/s (0 = unlimited).
    pub torrent_upload_limit_kbps: u32,
    /// Forward the torrent listen port with UPnP (on by default; applies when the session starts or rebuilds).
    pub torrent_upnp: bool,
    /// How many peers one torrent may connect to (10–1000).
    pub torrent_max_peers: u32,
    /// Port peers use to reach this computer (1024–65535; 0 = pick a free port). Applies when the session starts or rebuilds.
    pub torrent_listen_port: u16,
    /// HTTP(S) URL of an IP blocklist for torrent peers (empty = none).
    pub torrent_blocklist_url: String,
    /// Start at sign-in (Windows, macOS and Linux alike; the name is from the Windows-only days).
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
    /// Max downloads running at once across the whole app (0 = no limit). More downloads wait
    /// their turn.
    pub max_concurrent: u32,
    /// Remembered "Not now" for this yt-dlp version, so it is not asked again until the next one.
    pub skipped_ytdlp_version: String,
    /// Auto-route downloads by extension or source domain to these folders, first match wins.
    pub routing_rules: Vec<RoutingRule>,
    /// A shell command run after each finished download, with DL_FILE_PATH and DL_URL in its
    /// environment (empty = nothing). Windows runs it with `cmd /C`, elsewhere `sh -c`.
    pub post_download_command: String,
    /// Weekly local-time speed/pause windows.
    pub speed_windows: Vec<SpeedWindow>,
    /// Temporary download cap; 0 = none.
    pub temporary_limit_kbps: u32,
    /// None while the temporary cap lasts until turned off.
    pub temporary_limit_until: Option<u64>,
}

/// One auto-routing rule: files whose extension or source domain matches go to `dir`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoutingRule {
    /// "ext" (file extension, e.g. "zip") or "domain" (source site, e.g. "example.com").
    #[serde(rename = "match")]
    pub r#match: String,
    /// The value to match: an extension without the dot, or a domain (matches subdomains too).
    pub pattern: String,
    /// The destination folder for matching downloads (absolute path).
    pub dir: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            ask_before_download: true,
            connections: 16,
            audio_format: "mp3".into(),
            download_dir: String::new(),
            proxy: String::new(),
            stop_seeding_after_download: false,
            seed_ratio_limit: 0.0,
            seed_time_limit_minutes: 0,
            torrent_download_limit_kbps: 0,
            torrent_upload_limit_kbps: 0,
            torrent_upnp: true,
            torrent_max_peers: 128,
            torrent_listen_port: 6881,
            torrent_blocklist_url: String::new(),
            start_with_windows: false,
            catch_downloads: true,
            skip_sites: vec![],
            close_window_when_done: false,
            hide_window_after_start: true,
            check_updates_on_open: true,
            speed_limit_kbps: 1024,
            max_concurrent: 0,
            skipped_ytdlp_version: String::new(),
            routing_rules: vec![],
            post_download_command: String::new(),
            speed_windows: vec![],
            temporary_limit_kbps: 0,
            temporary_limit_until: None,
        }
    }
}

impl Settings {
    /// Trim and clamp the torrent session fields; called by `SettingsStore::set`.
    fn sanitize_torrent_fields(mut self) -> Settings {
        if !self.seed_ratio_limit.is_finite() || self.seed_ratio_limit < 0.0 {
            self.seed_ratio_limit = 0.0;
        }
        self.seed_ratio_limit = self.seed_ratio_limit.min(1000.0);
        self.seed_time_limit_minutes = self.seed_time_limit_minutes.min(1_000_000);
        self.torrent_download_limit_kbps = self.torrent_download_limit_kbps.min(1_000_000);
        self.torrent_upload_limit_kbps = self.torrent_upload_limit_kbps.min(1_000_000);
        self.torrent_max_peers = self.torrent_max_peers.clamp(10, 1000);
        if self.torrent_listen_port != 0 && self.torrent_listen_port < 1024 {
            self.torrent_listen_port = 0;
        }
        self.temporary_limit_kbps = self.temporary_limit_kbps.min(1_000_000);
        self.torrent_blocklist_url = self.torrent_blocklist_url.trim().to_string();
        self
    }
}

/// `current` with only the settings named in `patch` changed (their names as the windows see them).
fn merged(current: &Settings, patch: &serde_json::Value) -> Result<Settings, String> {
    let mut all = serde_json::to_value(current).map_err(|e| e.to_string())?;
    let (Some(all_map), Some(changes)) = (all.as_object_mut(), patch.as_object()) else {
        return Err("Those settings could not be read.".into());
    };
    for (k, v) in changes {
        all_map.insert(k.clone(), v.clone());
    }
    serde_json::from_value(all).map_err(|e| format!("That setting could not be saved: {e}"))
}

pub struct SettingsStore {
    /// One change at a time, so two quick ones never undo each other.
    change: Mutex<()>,
    path: PathBuf,
    inner: Mutex<Settings>,
}

impl SettingsStore {
    pub fn load() -> Self {
        let path = data_dir().join("settings.json");
        let mut inner: Settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        inner = inner.sanitize_torrent_fields();
        inner.connections = clamp_connections(inner.connections);
        crate::engine_http::set_proxy(inner.proxy.clone());
        SettingsStore { change: Mutex::new(()), path, inner: Mutex::new(inner) }
    }

    pub fn get(&self) -> Settings {
        self.inner.lock().unwrap().clone()
    }

    pub fn set(&self, next: Settings) -> Settings {
        let mut next = next.sanitize_torrent_fields();
        next.connections = clamp_connections(next.connections);
        next.max_concurrent = next.max_concurrent.min(50);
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
        // Routing rules: trim the pattern and folder, drop ones that match nothing real.
        next.routing_rules = next
            .routing_rules
            .into_iter()
            .map(|mut r| {
                r.pattern = r.pattern.trim().trim_start_matches('.').to_string();
                r.dir = r.dir.trim().to_string();
                r
            })
            .filter(|r| !r.pattern.is_empty() && !r.dir.is_empty() && (r.r#match == "ext" || r.r#match == "domain"))
            .collect();
        let before = self.get();
        if before.start_with_windows != next.start_with_windows {
            set_run_at_login(next.start_with_windows);
        }
        *self.inner.lock().unwrap() = next.clone();
        crate::engine_http::set_proxy(next.proxy.clone());
        let _ = std::fs::write(&self.path, serde_json::to_vec_pretty(&next).unwrap_or_default());
        next
    }

    /// Changes only the settings in `patch`; returns the settings before and after.
    pub fn patch(&self, patch: &serde_json::Value) -> Result<(Settings, Settings), String> {
        let _change = self.change.lock().unwrap();
        let before = self.get();
        let next = merged(&before, patch)?;
        crate::bandwidth::validate_windows(&next.speed_windows)?;
        Ok((before, self.set(next)))
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> Settings {
        let _change = self.change.lock().unwrap();
        let mut s = self.get();
        f(&mut s);
        self.set(s)
    }
}

/// "Start Spool with Windows": a per-user Run entry that starts it in the tray.
#[cfg(windows)]
pub fn set_run_at_login(on: bool) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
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

/// "Start Spool when you sign in" on macOS: a per-user LaunchAgent that starts it in the tray.
#[cfg(target_os = "macos")]
pub fn set_run_at_login(on: bool) {
    let Some(home) = dirs::home_dir() else { return };
    let dir = home.join("Library").join("LaunchAgents");
    let plist = dir.join(format!("{}.plist", crate::register::HOST_NAME));
    if !on {
        let _ = std::fs::remove_file(&plist);
        return;
    }
    let Ok(exe) = crate::util::self_exe() else { return };
    let body = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe}</string>
    <string>--background</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
"#,
        label = crate::register::HOST_NAME,
        exe = xml_escape(&exe.display().to_string()),
    );
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&plist, body);
}

#[cfg(target_os = "macos")]
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// "Start Spool when you sign in" on Linux: an XDG autostart entry that starts it in the tray.
#[cfg(all(unix, not(target_os = "macos")))]
pub fn set_run_at_login(on: bool) {
    let Some(config) = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| dirs::home_dir().map(|h| h.join(".config")))
    else {
        return;
    };
    let dir = config.join("autostart");
    let file = dir.join("spool.desktop");
    if !on {
        let _ = std::fs::remove_file(&file);
        return;
    }
    let Ok(exe) = crate::util::self_exe() else { return };
    // Desktop Entry quoting: the path goes in double quotes, where " ` $ \ take a backslash, and
    // every backslash is then doubled again because the whole value is an escaped string; % is a
    // field code, so it is doubled too.
    let quoted: String = exe
        .display()
        .to_string()
        .chars()
        .map(|c| match c {
            '\\' => r"\\\\".to_string(),
            '"' | '`' | '$' => format!(r"\\{c}"),
            '%' => "%%".to_string(),
            _ => c.to_string(),
        })
        .collect();
    let body = format!(
        "[Desktop Entry]\nType=Application\nName=Spool\nComment=Spool download manager\nExec=\"{quoted}\" --background\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    );
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&file, body);
}

/// True when a settings change needs the torrent engine to re-read something (session options
/// or live speed limits). Other settings are read where they are used.
pub(crate) fn torrent_sync_needed(old: &Settings, new: &Settings) -> bool {
    old.proxy != new.proxy
        || old.torrent_upnp != new.torrent_upnp
        || old.torrent_max_peers != new.torrent_max_peers
        || old.torrent_listen_port != new.torrent_listen_port
        || old.torrent_blocklist_url != new.torrent_blocklist_url
        || old.torrent_download_limit_kbps != new.torrent_download_limit_kbps
        || old.torrent_upload_limit_kbps != new.torrent_upload_limit_kbps
}

#[cfg(test)]
mod tests {
    use super::{clamp_connections, merged, torrent_sync_needed, Settings};

    #[test]
    fn a_change_leaves_the_other_settings_alone() {
        let now = Settings { seed_ratio_limit: 2.0, connections: 8, ..Default::default() };
        let next = merged(&now, &serde_json::json!({ "torrentUpnp": false })).unwrap();
        assert!(!next.torrent_upnp);
        assert_eq!((next.seed_ratio_limit, next.connections), (2.0, 8));
        assert!(merged(&now, &serde_json::json!({ "connections": "many" })).is_err());
        assert!(merged(&now, &serde_json::json!([1])).is_err());
    }

    #[test]
    fn connections_default_and_clamp() {
        assert_eq!(Settings::default().connections, 16);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!(old.connections, 8);
        assert_eq!(clamp_connections(0), 1);
        assert_eq!(clamp_connections(1), 1);
        assert_eq!(clamp_connections(8), 8);
        assert_eq!(clamp_connections(16), 16);
        assert_eq!(clamp_connections(32), 32);
        assert_eq!(clamp_connections(64), 32);
    }

    #[test]
    fn seeding_switch_defaults_off_and_old_files_load() {
        let defaults = Settings::default();
        assert!(!defaults.stop_seeding_after_download);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert!(!old.stop_seeding_after_download);
        let v = serde_json::to_value(&defaults).unwrap();
        assert_eq!(v["stopSeedingAfterDownload"], false);
        let on: Settings = serde_json::from_str(r#"{"stopSeedingAfterDownload":true}"#).unwrap();
        assert!(on.stop_seeding_after_download);
    }

    #[test]
    fn torrent_session_settings_default_and_load() {
        let d = Settings::default();
        assert_eq!((d.torrent_download_limit_kbps, d.torrent_upload_limit_kbps), (0, 0));
        assert!(d.torrent_upnp);
        assert_eq!((d.torrent_max_peers, d.torrent_listen_port), (128, 6881));
        assert_eq!(d.torrent_blocklist_url, "");
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!(old.torrent_download_limit_kbps, 0);
        assert!(old.torrent_upnp);
        assert_eq!((old.torrent_max_peers, old.torrent_listen_port), (128, 6881));
        assert_eq!(old.torrent_blocklist_url, "");
        let on: Settings = serde_json::from_str(
            r#"{"torrentUpnp":false,"torrentMaxPeers":400,"torrentListenPort":7000,"torrentBlocklistUrl":"https://b.test/list.gz","torrentDownloadLimitKbps":512}"#,
        )
        .unwrap();
        assert!(!on.torrent_upnp);
        assert_eq!((on.torrent_max_peers, on.torrent_listen_port), (400, 7000));
        assert_eq!(on.torrent_blocklist_url, "https://b.test/list.gz");
        assert_eq!(on.torrent_download_limit_kbps, 512);
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["torrentDownloadLimitKbps"], 0);
        assert_eq!(v["torrentUploadLimitKbps"], 0);
        assert_eq!(v["torrentUpnp"], true);
        assert_eq!(v["torrentMaxPeers"], 128);
        assert_eq!(v["torrentListenPort"], 6881);
        assert_eq!(v["torrentBlocklistUrl"], "");
    }

    #[test]
    fn torrent_session_settings_clamp_and_trim() {
        let s = Settings {
            torrent_download_limit_kbps: 5_000_000,
            torrent_upload_limit_kbps: 2_000_000,
            torrent_max_peers: 5_000,
            torrent_listen_port: 80,
            torrent_blocklist_url: "  https://b.test/list.gz  ".into(),
            ..Default::default()
        }
        .sanitize_torrent_fields();
        assert_eq!(s.torrent_download_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_upload_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_max_peers, 1_000);
        assert_eq!(s.torrent_listen_port, 0);
        assert_eq!(s.torrent_blocklist_url, "https://b.test/list.gz");
        let low = Settings { torrent_max_peers: 1, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(low.torrent_max_peers, 10);
        let fixed = Settings { torrent_listen_port: 65_535, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(fixed.torrent_listen_port, 65_535);
        let auto = Settings { torrent_listen_port: 0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(auto.torrent_listen_port, 0);
    }

    #[test]
    fn torrent_sync_needed_covers_session_and_rate_settings() {
        let base = Settings::default();
        let mut s = base.clone();
        s.proxy = "socks5://127.0.0.1:9050".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upnp = false;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_max_peers = 400;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_listen_port = 7000;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_blocklist_url = "https://b.test/list.gz".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_download_limit_kbps = 300;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upload_limit_kbps = 100;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.stop_seeding_after_download = true;
        s.max_concurrent = 2;
        s.download_dir = "C:/dl".into();
        assert!(!torrent_sync_needed(&base, &s));
    }

    #[test]
    fn seed_limit_settings_default_and_clamp() {
        let d = Settings::default();
        assert_eq!(d.seed_ratio_limit, 0.0);
        assert_eq!(d.seed_time_limit_minutes, 0);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!((old.seed_ratio_limit, old.seed_time_limit_minutes), (0.0, 0));
        let on: Settings = serde_json::from_str(r#"{"seedRatioLimit":1.5,"seedTimeLimitMinutes":30}"#).unwrap();
        assert_eq!((on.seed_ratio_limit, on.seed_time_limit_minutes), (1.5, 30));
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["seedRatioLimit"], 0.0);
        assert_eq!(v["seedTimeLimitMinutes"], 0);
        let s = Settings { seed_ratio_limit: f64::NAN, seed_time_limit_minutes: u32::MAX, ..Default::default() }
            .sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 0.0);
        assert_eq!(s.seed_time_limit_minutes, 1_000_000);
        let s = Settings { seed_ratio_limit: 5000.0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 1000.0);
        let s = Settings { seed_ratio_limit: -2.0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 0.0);
    }

    #[test]
    fn seed_limit_changes_do_not_trigger_a_session_sync() {
        let base = Settings::default();
        let mut s = base.clone();
        s.seed_ratio_limit = 2.0;
        assert!(!torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.seed_time_limit_minutes = 30;
        assert!(!torrent_sync_needed(&base, &s));
    }

    #[test]
    fn schedule_and_temporary_limit_fields_default_and_round_trip() {
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.speed_windows.is_empty());
        assert_eq!(old.temporary_limit_kbps, 0);
        assert_eq!(old.temporary_limit_until, None);
        let mut s = Settings::default();
        s.temporary_limit_kbps = 512;
        s.temporary_limit_until = Some(1234);
        let round: Settings = serde_json::from_value(serde_json::to_value(&s).unwrap()).unwrap();
        assert_eq!(round.temporary_limit_kbps, 512);
        assert_eq!(round.temporary_limit_until, Some(1234));
    }
}
