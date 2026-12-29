//! Looks at a link before downloading, for the confirm window: a video's title, picture, length
//! and the qualities on offer with their real sizes (via `yt-dlp -J`), or a plain file's name and
//! size (via one ranged request).

use crate::engine_http;
use crate::engine_ytdlp::{base_args, work_dir, write_cookies};
use crate::jobs::{Cookie, FormatOption};
use crate::tools::Tools;
use crate::util::NoWindow;
use anyhow::{anyhow, bail, Result};
use reqwest::header::HeaderMap;
use serde_json::Value;
use std::process::Stdio;
use std::time::Duration;

pub struct VideoInfo {
    pub title: String,
    pub thumbnail: String,
    pub duration: f64,
    pub options: Vec<FormatOption>,
}

fn size_of(f: &Value) -> u64 {
    f.get("filesize").and_then(Value::as_f64).or_else(|| f.get("filesize_approx").and_then(Value::as_f64)).unwrap_or(0.0) as u64
}

/// Builds the confirm window's choices from yt-dlp's format list: the best picture at each
/// height (with the best sound added), then audio only.
pub fn options_from(info: &Value, audio_format: &str) -> Vec<FormatOption> {
    let formats = info.get("formats").and_then(Value::as_array).cloned().unwrap_or_default();
    let has = |f: &Value, k: &str| f.get(k).and_then(Value::as_str).map(|c| c != "none").unwrap_or(false);
    let best_audio = formats
        .iter()
        .filter(|f| has(f, "acodec") && !has(f, "vcodec"))
        .max_by(|a, b| {
            let ta = a.get("abr").and_then(Value::as_f64).unwrap_or(0.0);
            let tb = b.get("abr").and_then(Value::as_f64).unwrap_or(0.0);
            ta.partial_cmp(&tb).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(size_of)
        .unwrap_or(0);
    let mut by_height: std::collections::BTreeMap<u64, (u64, bool)> = Default::default();
    for f in &formats {
        if !has(f, "vcodec") {
            continue;
        }
        let h = f.get("height").and_then(Value::as_u64).unwrap_or(0);
        if h == 0 {
            continue;
        }
        let muxed = has(f, "acodec");
        let size = size_of(f) + if muxed { 0 } else { best_audio };
        let mp4ish = f.get("ext").and_then(Value::as_str).map(|e| e == "mp4").unwrap_or(false);
        let entry = by_height.entry(h).or_insert((0, false));
        // prefer an mp4 of that height; otherwise the biggest
        if (mp4ish && !entry.1) || (mp4ish == entry.1 && size > entry.0) {
            *entry = (size, mp4ish);
        }
    }
    let mut opts: Vec<FormatOption> = by_height
        .iter()
        .rev()
        .take(4)
        .map(|(h, (size, _))| FormatOption {
            id: format!("v{h}"),
            label: format!("{}p · MP4", h),
            selector: format!("bv*[height<={h}]+ba/b[height<={h}]"),
            ext: "mp4".into(),
            kind: "video".into(),
            size: *size,
        })
        .collect();
    if opts.is_empty() && !formats.is_empty() {
        opts.push(FormatOption { id: "best".into(), label: "Best quality".into(), selector: String::new(), ext: "mp4".into(), kind: "video".into(), size: 0 });
    }
    let fmt = if audio_format == "m4a" { "M4A" } else { "MP3" };
    if best_audio > 0 || formats.iter().any(|f| has(f, "acodec")) {
        opts.push(FormatOption {
            id: "audio".into(),
            label: format!("Audio only · {fmt}"),
            selector: "ba/b".into(),
            ext: fmt.to_lowercase(),
            kind: "audio".into(),
            size: best_audio,
        });
    }
    opts
}

/// Reads the page's title and qualities. It sends what the download itself will send (the page it
/// came from, the browser's identity and its login for the site), so a site that lets the download
/// through doesn't refuse this look first.
pub async fn video(tools: &Tools, url: &str, cookies: &[Cookie], audio_format: &str, job_id: &str, referer: &str, user_agent: &str, is_youtube: bool) -> Result<VideoInfo> {
    let mut args = base_args(tools);
    args.extend(["-J".into(), "--no-warnings".into()]);
    if !is_youtube {
        if !referer.is_empty() {
            args.extend(["--referer".into(), referer.to_string()]);
        }
        if !user_agent.is_empty() {
            args.extend(["--user-agent".into(), user_agent.to_string()]);
        }
    }
    if let Some(proxy) = engine_http::proxy_url() {
        args.extend(["--proxy".into(), proxy]);
    }
    let work = work_dir(job_id);
    let cookie_file = work.join("probe-cookies.txt");
    if !cookies.is_empty() {
        std::fs::create_dir_all(&work)?;
        if write_cookies(&cookie_file, cookies).is_ok() {
            args.extend(["--cookies".into(), cookie_file.display().to_string()]);
        }
    }
    args.extend(["--".into(), url.to_string()]);
    let out = tokio::time::timeout(
        Duration::from_secs(90),
        tokio::process::Command::new(tools.ytdlp())
            .args(&args)
            .env("PYTHONIOENCODING", "utf-8")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(Stdio::null())
            .no_window()
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| anyhow!("The site took too long to answer."))??;
    let _ = std::fs::remove_file(&cookie_file);
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err.lines().rev().find(|l| l.starts_with("ERROR")).unwrap_or("yt-dlp could not read this page.");
        bail!(line.to_string());
    }
    let info: Value = serde_json::from_slice(&out.stdout)?;
    Ok(VideoInfo {
        title: info.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
        thumbnail: info.get("thumbnail").and_then(Value::as_str).unwrap_or("").to_string(),
        duration: info.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
        options: options_from(&info, audio_format),
    })
}

pub async fn file(url: &str, headers: &HeaderMap) -> Result<engine_http::Probe> {
    engine_http::probe(url, headers).await
}
