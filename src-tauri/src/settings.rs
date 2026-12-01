//! The person's choices, saved in settings.json in the data folder (see util::data_dir).

use crate::util::data_dir;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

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
