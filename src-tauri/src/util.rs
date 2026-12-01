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

/// %LOCALAPPDATA%\com.streampulse.app: the app's own data (download list, settings, tools).
/// Kept apart from the install folder (%LOCALAPPDATA%\Spool), so updating or
/// uninstalling the app never touches it unless the person asks the uninstaller to.
pub fn data_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("com.streampulse.app");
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

const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2",
    "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Makes a title safe to use as a Windows file name.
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

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Opens Explorer with the file selected (or the folder when the file is gone).
pub fn reveal(path: &Path) {
    use std::os::windows::process::CommandExt;
    let target = if path.exists() { path.to_path_buf() } else { path.parent().map(Path::to_path_buf).unwrap_or_default() };
    let arg = if target.is_file() { format!("/select,\"{}\"", target.display()) } else { format!("\"{}\"", target.display()) };
    let _ = std::process::Command::new("explorer.exe").raw_arg(arg).spawn();
}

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
