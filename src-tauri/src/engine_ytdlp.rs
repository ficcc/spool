//! Downloads through yt-dlp: YouTube and the 1000+ sites it knows, HLS / DASH streams, and
//! audio-only (ffmpeg converts to MP3 or M4A and joins picture + sound).
//! Pause stops yt-dlp but keeps its working folder; Resume runs it again on the same folder and
//! it carries on from its partial pieces.

use crate::jobs::{Cookie, JobManager, Status, Stop, CANCEL, PAUSE, RUN};
use crate::tools::Tools;
use crate::util::{data_dir, format_bytes, NoWindow};
use anyhow::{bail, Result};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};

pub struct YtRun {
    pub url: String,
    pub title: String,
    pub mode: String,
    pub audio_format: String,
    /// yt-dlp -f selector chosen in the confirm window (empty = best)
    pub selector: String,
    pub referer: String,
    pub user_agent: String,
    pub proxy: String,
    pub cookies: Vec<Cookie>,
    pub connections: u32,
    pub limit_kbps: u32,
    pub is_youtube: bool,
    pub dir: PathBuf,
}

/// What went wrong, in words a person can act on. `needs_update` marks errors that a newer
/// yt-dlp usually fixes (the app then offers to update and try again).
pub struct YtError {
    pub message: String,
    pub needs_update: bool,
}

pub fn friendly(text: &str) -> YtError {
    let t = text.to_lowercase();
    let (message, upd) = if t == "paused" || t == "cancelled" {
        (text.to_string(), false)
    } else if t.contains("not a bot") || t.contains("sign in to confirm") {
        ("YouTube asked to confirm you are not a bot. Wait a while and try again.".to_string(), true)
    } else if t.contains("private video") {
        ("This video is private.".into(), false)
    } else if t.contains("members-only") || t.contains("join this channel") {
        ("This video is for channel members only. Open it in your browser while signed in, then download it from there.".into(), false)
    } else if t.contains("age-restricted") || t.contains("confirm your age") {
        ("This video is age-restricted. Open it in your browser while signed in, then download it from there.".into(), false)
    } else if t.contains("unsupported url") {
        ("Spool does not know how to download from this page.".into(), false)
    } else if t.contains("drm") {
        ("This video is DRM-protected, so it cannot be saved.".into(), false)
    } else if t.contains("http error 403") || t.contains("forbidden") {
        ("The site refused the request (error 403).".into(), true)
    } else if t.contains("requested format is not available") || t.contains("signature") || t.contains("nsig") || t.contains("no video formats") {
        ("No downloadable version was offered.".into(), true)
    } else {
        let clean = text.trim_start_matches("ERROR:").trim();
        let clean = match clean.find("]: ") {
            Some(i) if clean.starts_with('[') => &clean[i + 3..],
            _ => clean,
        };
        (clean.chars().take(300).collect(), false)
    };
    YtError { message, needs_update: upd }
}

/// The job's own working folder (kept while paused, removed when finished or cancelled).
pub fn work_dir(job_id: &str) -> PathBuf {
    data_dir().join("work").join(job_id)
}

/// Writes the site's cookies in the Netscape format yt-dlp reads.
pub fn write_cookies(path: &Path, cookies: &[Cookie]) -> std::io::Result<()> {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for c in cookies {
        if c.domain.is_empty() {
            continue;
        }
        let domain = &c.domain;
        let include_sub = if domain.starts_with('.') { "TRUE" } else { "FALSE" };
        let path = if c.path.is_empty() { "/" } else { &c.path };
        let expiry = c.expiration_date.map(|e| e as u64).unwrap_or(0);
        let name = c.name.replace(['\t', '\n'], " ");
        let value = c.value.replace(['\t', '\n'], " ");
        let prefix = if c.http_only { "#HttpOnly_" } else { "" };
        out.push_str(&format!(
            "{prefix}{domain}\t{include_sub}\t{path}\t{}\t{expiry}\t{name}\t{value}\n",
            if c.secure { "TRUE" } else { "FALSE" }
        ));
    }
    std::fs::write(path, out)
}

pub fn base_args(tools: &Tools) -> Vec<String> {
    let mut args: Vec<String> = vec!["--no-update", "--no-playlist", "--no-colors", "--windows-filenames"]
        .into_iter()
        .map(String::from)
        .collect();
    if let Some(ff) = tools.ffmpeg_dir() {
        args.extend(["--ffmpeg-location".into(), ff.display().to_string()]);
    }
    if let Some((name, path)) = tools.js_runtime() {
        args.extend(["--js-runtimes".into(), format!("{name}:{}", path.display())]);
    }
    args
}

pub async fn download(run: &YtRun, tools: &Tools, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> std::result::Result<Vec<PathBuf>, YtError> {
    inner(run, tools, job_id, jobs, stop).await.map_err(|e| friendly(&format!("{e:#}")))
}

async fn inner(run: &YtRun, tools: &Tools, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> Result<Vec<PathBuf>> {
    std::fs::create_dir_all(&run.dir)?;
    let work = work_dir(job_id);
    std::fs::create_dir_all(&work)?;
    let list_file = work.join("saved.txt");
    let _ = std::fs::remove_file(&list_file);

    let mut args = base_args(tools);
    args.extend(["--newline".into(), "--progress".into(), "--no-mtime".into(), "--continue".into()]);
    args.extend(["--concurrent-fragments".into(), crate::settings::clamp_connections(run.connections).to_string()]);
    args.extend(["-P".into(), format!("home:{}", run.dir.display()), "-P".into(), format!("temp:{}", work.display())]);
    let name = if run.title.trim().is_empty() || run.title == "Video" {
        "%(title).150B [%(id)s].%(ext)s".to_string()
    } else {
        format!("{}.%(ext)s", crate::util::clean_name(&run.title).replace('%', "%%"))
    };
    args.extend(["-o".into(), name]);
    args.extend(["--print-to-file".into(), "after_move:%(filepath)s".into(), list_file.display().to_string()]);
    args.extend([
        "--progress-template".into(),
        "download:[sp] %(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.vcodec)s|%(info.acodec)s".into(),
    ]);
    if run.limit_kbps > 0 {
        args.extend(["--limit-rate".into(), format!("{}K", run.limit_kbps)]);
    }
    // The browser's login for this site, as a temporary cookies file.
    let cookie_file = work.join("cookies.txt");
    if !run.cookies.is_empty() && write_cookies(&cookie_file, &run.cookies).is_ok() {
        args.extend(["--cookies".into(), cookie_file.display().to_string()]);
    }
    if !run.is_youtube {
        if !run.referer.is_empty() {
            args.extend(["--referer".into(), run.referer.clone()]);
        }
        if !run.user_agent.is_empty() {
            args.extend(["--user-agent".into(), run.user_agent.clone()]);
        }
    }
    if !run.proxy.trim().is_empty() {
        args.extend(["--proxy".into(), run.proxy.trim().to_string()]);
    }
    let audio = run.mode == "audio";
    if audio {
        let fmt = if run.audio_format == "m4a" { "m4a" } else { "mp3" };
        args.extend(["-f".into(), "ba/b".into(), "-x".into(), "--audio-format".into(), fmt.into()]);
        if fmt == "mp3" {
            args.extend(["--audio-quality".into(), "0".into()]);
        }
    } else {
        let sel = if run.selector.is_empty() { "bv*+ba/b".to_string() } else { run.selector.clone() };
        args.extend(["-f".into(), sel, "-S".into(), "res,ext:mp4:m4a".into()]);
        args.extend(["--merge-output-format".into(), "mp4".into()]);
    }
    args.extend(["--".into(), run.url.clone()]);

    let mut cmd = tokio::process::Command::new(tools.ytdlp());
    // Its own process group on macOS and Linux, so stopping it also stops the ffmpeg it runs.
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .args(&args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        .no_window()
        .spawn()?;
    let pid = child.id();

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let streams: Vec<Box<dyn tokio::io::AsyncRead + Unpin + Send>> = [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    .collect();
    for stream in streams {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match lines.read_until(b'\n', &mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        for part in String::from_utf8_lossy(&buf).split('\r') {
                            let _ = tx.send(part.trim().to_string());
                        }
                    }
                }
            }
        });
    }
    drop(tx);

    jobs.update(job_id, |j| {
        j.status = Status::Downloading;
        j.phase = "Starting".into();
        j.detail = "Asking the site for the video…".into();
    });
    let mut errors: Vec<String> = Vec::new();
    let mut last_sent = Instant::now() - Duration::from_secs(1);
    let mut stopped = RUN;
    loop {
        tokio::select! {
            line = rx.recv() => {
                let Some(line) = line else { break };
                if line.is_empty() { continue; }
                if let Some(rest) = line.strip_prefix("[sp] ") {
                    let f: Vec<&str> = rest.split('|').collect();
                    if f.len() < 8 { continue; }
                    let num = |s: &str| s.parse::<f64>().unwrap_or(0.0);
                    let (status, done, total, estimate, speed) = (f[0], num(f[1]), num(f[2]), num(f[3]), num(f[4]));
                    let kind = if f[6] != "none" && f[6] != "NA" { "video" } else if f[7] != "none" { "audio" } else { "video" };
                    if status != "finished" && last_sent.elapsed() < Duration::from_millis(300) { continue; }
                    last_sent = Instant::now();
                    let total = if total > 0.0 { total } else { estimate };
                    let phase = if audio { "Downloading audio" } else if kind == "audio" { "Downloading the sound" } else { "Downloading video" };
                    jobs.update(job_id, |j| {
                        j.status = Status::Downloading;
                        j.phase = phase.into();
                        j.downloaded = done as u64;
                        j.size = total as u64;
                        j.speed = speed;
                        j.detail = if total > 0.0 {
                            format!("{phase} • {} of {} • {}/s", format_bytes(done), format_bytes(total), format_bytes(speed))
                        } else {
                            format!("{phase} • {}", format_bytes(done))
                        };
                    });
                } else if line.starts_with("[Merger]") {
                    jobs.update(job_id, |j| { j.status = Status::Saving; j.phase = "Joining video and sound".into(); j.detail = j.phase.clone(); j.speed = 0.0; });
                } else if line.starts_with("[ExtractAudio]") {
                    let label = if run.audio_format == "m4a" { "Saving audio" } else { "Converting to MP3" };
                    jobs.update(job_id, |j| { j.status = Status::Saving; j.phase = label.into(); j.detail = label.into(); j.speed = 0.0; });
                } else if line.starts_with("ERROR:") {
                    errors.push(line);
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(250)) => {
                let s = stop.load(Ordering::Relaxed);
                if s != RUN {
                    stopped = s;
                    // yt-dlp runs further processes (its own second copy on Windows, ffmpeg);
                    // end them all.
                    if let Some(pid) = pid {
                        kill_tree(pid);
                    }
                    break;
                }
            }
        }
    }
    let status = child.wait().await?;
    let _ = std::fs::remove_file(&cookie_file);
    match stopped {
        PAUSE => bail!("Paused"),
        CANCEL => {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = std::fs::remove_dir_all(&work);
            bail!("Cancelled");
        }
        _ => {}
    }
    let files: Vec<PathBuf> = std::fs::read_to_string(&list_file)
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(PathBuf::from)
        .collect();
    if status.success() && !files.is_empty() {
        let _ = std::fs::remove_dir_all(&work);
        return Ok(files);
    }
    bail!(errors.last().cloned().unwrap_or_else(|| format!("yt-dlp stopped (code {:?}).", status.code())))
}

#[cfg(windows)]
pub(crate) fn kill_tree(pid: u32) {
    let _ = std::process::Command::new("taskkill").args(["/pid", &pid.to_string(), "/T", "/F"]).no_window().status();
}

/// yt-dlp was started as the leader of its own process group, so the group has its id.
#[cfg(unix)]
pub(crate) fn kill_tree(pid: u32) {
    unsafe {
        libc::killpg(pid as libc::pid_t, libc::SIGKILL);
    }
}
