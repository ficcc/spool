use std::path::{Path, PathBuf};

/// Downloads\Spool (the user's real Downloads folder, wherever it was moved to).
pub fn download_dir() -> PathBuf {
    // Lets tests (or power users) send downloads somewhere else.
    if let Some(dir) = std::env::var_os("STREAMPULSE_DOWNLOAD_DIR") {
        return PathBuf::from(dir);
    }
    let base = dirs::download_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Downloads"));
    base.join("Spool")
}

/// The app's own data (download list, settings, tools): %LOCALAPPDATA%\com.streampulse.app on
/// Windows, ~/Library/Application Support/com.streampulse.app on macOS and
/// ~/.local/share/com.streampulse.app on Linux.
/// Kept apart from the install folder, so updating or uninstalling the app never touches it
/// unless the person asks the uninstaller to.
pub fn data_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("com.streampulse.app");
    #[cfg(windows)]
    if !dir.join("tools").join("yt-dlp.exe").exists() {
        let _ = std::fs::create_dir_all(dir.join("tools"));
        // carry over tools fetched by earlier builds (named StreamPulse), which kept data in ...\StreamPulse
        let old = base.join("StreamPulse").join("tools");
        for name in ["yt-dlp.exe", "ffmpeg.exe", "ffprobe.exe", "qjs.exe"] {
            let from = old.join(name);
            if from.is_file() && !dir.join("tools").join(name).exists() {
                let _ = std::fs::copy(&from, dir.join("tools").join(name));
            }
        }
    }
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// A program's file name on this system: "ffmpeg.exe" on Windows, "ffmpeg" elsewhere.
pub fn exe_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// The file browsers and the login item should start. Inside an AppImage the running binary sits
/// in a temporary mount that disappears when the app quits, so the AppImage file itself is used.
pub fn self_exe() -> std::io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(app_image) = std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|p| p.is_file()) {
        return Ok(app_image);
    }
    std::env::current_exe()
}

/// Lets a helper program run without flashing a console window on Windows (no-op elsewhere).
pub trait NoWindow {
    fn no_window(&mut self) -> &mut Self;
}

impl NoWindow for std::process::Command {
    fn no_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            self.creation_flags(CREATE_NO_WINDOW);
        }
        self
    }
}

impl NoWindow for tokio::process::Command {
    fn no_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        self.creation_flags(CREATE_NO_WINDOW);
        self
    }
}

const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2",
    "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Makes a title safe to use as a file name (by Windows' rules, the strictest, on every system).
pub fn clean_name(raw: &str) -> String {
    let mut out: String = raw
        .chars()
        .map(|c| if c.is_control() || r#"\/:*?"<>|~"#.contains(c) { ' ' } else { c })
        .collect();
    out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = out.chars().take(120).collect();
    out = out.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if out.is_empty() || RESERVED.contains(&out.to_lowercase().as_str()) {
        out = "download".into();
    }
    out
}

/// "name.mp4" -> "name (2).mp4" when the name is taken.
pub fn unique_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match file_name.rfind('.') {
        Some(i) if i > 0 => (&file_name[..i], &file_name[i..]),
        _ => (file_name, ""),
    };
    for n in 2..10_000 {
        let p = dir.join(format!("{stem} ({n}){ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem}-{}{ext}", crate::jobs::now_ms()))
}

pub fn file_name_from_url(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let last = path.rsplit('/').next().unwrap_or("");
    let decoded = percent_decode(last);
    if decoded.is_empty() { "download".into() } else { decoded }
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() && bytes[i + 1].is_ascii_hexdigit() && bytes[i + 2].is_ascii_hexdigit() {
            out.push((hex_val(bytes[i + 1]) << 4) | hex_val(bytes[i + 2]));
            i += 3;
            continue;
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => 0,
    }
}

/// Shows the file in the system's file manager, selected where the system allows it (Explorer and
/// Finder do), or opens its folder (Linux, or when the file is gone).
pub fn reveal(path: &Path) {
    let target = if path.exists() { path.to_path_buf() } else { path.parent().map(Path::to_path_buf).unwrap_or_default() };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let arg = if target.is_file() { format!("/select,\"{}\"", target.display()) } else { format!("\"{}\"", target.display()) };
        let _ = std::process::Command::new("explorer.exe").raw_arg(arg).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if target.is_file() {
            cmd.arg("-R");
        }
        let _ = cmd.arg(&target).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_file() { target.parent().map(Path::to_path_buf).unwrap_or_default() } else { target };
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
    }
}

/// Opens a file with its usual program, or a folder in the file manager.
pub fn open_path(path: &Path) {
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    let _ = std::process::Command::new(program).arg(path).spawn();
}

/// Opens a web address in the default browser.
pub fn open_url(url: &str) {
    open_path(Path::new(url));
}

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn format_bytes(b: f64) -> String {
    if b < 1024.0 * 1024.0 {
        format!("{:.0} KB", b / 1024.0)
    } else if b < 1024.0 * 1024.0 * 1024.0 {
        format!("{:.1} MB", b / 1024.0 / 1024.0)
    } else {
        format!("{:.2} GB", b / 1024.0 / 1024.0 / 1024.0)
    }
}

/// A file type worth tagging as "from the internet" so Windows warns and SmartScreen checks it.
pub fn is_executable(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    matches!(ext.as_str(), "exe" | "msi" | "msix" | "appx" | "appxbundle" | "dll" | "scr" | "bat" | "cmd" | "com" | "ps1" | "jar" | "reg" | "vbs" | "wsf")
}

/// Windows: writes a Zone.Identifier alternate data stream so the file shows as "from another
/// computer" and passes through SmartScreen. No-op on other systems.
pub fn mark_of_the_web(path: &Path, url: &str) {
    #[cfg(windows)]
    {
        let mut ads = std::ffi::OsString::from(path.as_os_str());
        ads.push(":Zone.Identifier");
        let body = format!("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={url}\r\n");
        let _ = std::fs::write(ads, body);
    }
    #[cfg(not(windows))]
    {
        let _ = (path, url);
    }
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn percent_decoding_survives_bad_input() {
        assert_eq!(percent_decode("%aé"), "%aé");
        assert_eq!(percent_decode("Ubuntu%2026.04%20ISO"), "Ubuntu 26.04 ISO");
        assert_eq!(percent_decode("a+b"), "a b");
        assert_eq!(percent_decode("%"), "%");
        assert_eq!(percent_decode("%2"), "%2");
    }
}
