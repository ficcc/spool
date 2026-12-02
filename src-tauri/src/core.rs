//! Shared state and the life of a download: request → (confirm window) → start, pause, resume,
//! schedule, cancel. Used by the windows and by the browser extension.

use crate::engine_http::{self, HttpRun};
use crate::engine_ytdlp::{self, YtRun};
use crate::ext::ExtHub;
use crate::jobs::{new_job_id, now_ms, Cookie, Job, JobManager, CANCEL, PAUSE};
use crate::probe;
use crate::settings::SettingsStore;
use crate::tools::Tools;
use crate::util::{clean_name, file_name_from_url};
use reqwest::header::{HeaderMap, HeaderValue, COOKIE, REFERER, USER_AGENT};
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub struct Core {
    pub jobs: Arc<JobManager>,
    pub tools: Arc<Tools>,
    pub hub: ExtHub,
    pub settings: SettingsStore,
    pub app: AppHandle,
}

static CORE: OnceLock<Arc<Core>> = OnceLock::new();

pub fn core() -> &'static Arc<Core> {
    CORE.get().expect("core not started")
}

pub fn init(core: Core) -> Arc<Core> {
    let arc = Arc::new(core);
    let _ = CORE.set(arc.clone());
    arc
}

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36";

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartRequest {
    pub url: String,
    pub title: String,
    pub format: String,
    pub page_url: String,
    pub mode: String,
    pub tab_id: Option<i64>,
    pub audio_format: String,
    pub connections: u32,
    pub user_agent: String,
    pub cookies: Vec<Cookie>,
    pub thumbnail: String,
    pub size: u64,
    pub file_name: String,
    /// Handed over from a download the browser had started.
    pub handover: bool,
    /// Force (true) or skip (false) the confirm window; None = the person's setting.
    pub confirm: Option<bool>,
    /// Picked in a "Grab links" window: the grab's id, how many of it run at once, where it
    /// saves and the file's type. Such a download joins the line ("queued") without a window.
    pub batch: String,
    pub batch_limit: u32,
    pub dir: String,
    pub ext: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfirmRequest {
    pub file_name: String,
    pub option_id: String,
    pub dir: String,
    pub connections: u32,
    pub start_at: Option<u64>,
    pub limit: bool,
}

const AUDIO_FORMATS: [&str; 6] = ["MP3", "M4A", "OGG", "FLAC", "WAV", "AUDIO"];

fn ext_for(format: &str) -> &'static str {
    match format {
        "WEBM" => "webm",
        "MKV" => "mkv",
        "MOV" => "mov",
        "FLV" => "flv",
        "AVI" => "avi",
        "MP3" => "mp3",
        "M4A" | "AUDIO" => "m4a",
        "OGG" => "ogg",
        "FLAC" => "flac",
        "WAV" => "wav",
        _ => "mp4",
    }
}

pub fn host_of(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or("");
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").to_lowercase();
    let host = host.rsplit('@').next().unwrap_or("").split(':').next().unwrap_or("").to_string();
    host.trim_start_matches("www.").to_string()
}

fn is_youtube(url: &str) -> bool {
    let h = host_of(url);
    h == "youtu.be" || h == "youtube.com" || h.ends_with(".youtube.com") || h.ends_with("youtube-nocookie.com")
}

/// A YouTube address that points at one video (not the home page, a search, a channel or a feed).
fn is_youtube_video(url: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(url) else { return false };
    if host_of(url) == "youtu.be" {
        return u.path().len() > 1;
    }
    if u.path() == "/watch" {
        return u.query_pairs().any(|(k, v)| k == "v" && !v.is_empty());
    }
    ["/shorts/", "/live/", "/embed/", "/v/"].iter().any(|p| u.path().starts_with(p) && u.path().len() > p.len())
}

fn guess_format(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or("").to_lowercase();
    let last = path.rsplit('/').next().unwrap_or("");
    let ext = last.rsplit_once('.').map(|(_, e)| e.to_string()).unwrap_or_default();
    match ext.as_str() {
        "m3u8" => "HLS".into(),
        "mpd" => "DASH".into(),
        "mp4" | "m4v" => "MP4".into(),
        "webm" => "WEBM".into(),
        "mkv" => "MKV".into(),
        "mov" => "MOV".into(),
        "mp3" => "MP3".into(),
        "m4a" | "aac" => "M4A".into(),
        "ogg" | "opus" => "OGG".into(),
        "flac" => "FLAC".into(),
        "wav" => "WAV".into(),
        "" | "html" | "htm" | "php" | "asp" | "aspx" | "jsp" => "PAGE".into(),
        _ => "OTHER".into(),
    }
}

pub fn download_dir(c: &Core) -> PathBuf {
    let s = c.settings.get();
    if s.download_dir.trim().is_empty() {
        crate::util::download_dir()
    } else {
        PathBuf::from(s.download_dir.trim())
    }
}

fn strip_ext(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric()) => stem.to_string(),
        _ => name.to_string(),
    }
}

/// A new download. It waits in the confirm window (or starts straight away when the person
/// switched that off) while the link is looked at. Returns the job id.
pub fn request(req: StartRequest) -> Result<String, String> {
    if !req.url.starts_with("http://") && !req.url.starts_with("https://") {
        return Err("That is not a web address.".into());
    }
    if is_youtube(&req.url) && !is_youtube_video(&req.url) {
        return Err("That's a YouTube page, not a video. Open the video you want first.".into());
    }
    let c = core().clone();
    let settings = c.settings.get();
    let mut format = if req.format.trim().is_empty() { guess_format(&req.url) } else { req.format.trim().to_uppercase() };
    if is_youtube(&req.url) {
        format = "YOUTUBE".into();
    }
    let is_audio_file = AUDIO_FORMATS.contains(&format.as_str());
    let mode = if req.mode == "audio" && !is_audio_file { "audio" } else { "video" };
    // A file the browser had already started is a plain download, whatever its type.
    let use_ytdlp = !req.handover && (matches!(format.as_str(), "YOUTUBE" | "PAGE" | "HLS" | "DASH") || mode == "audio");
    if !req.batch.is_empty() {
        return Ok(enqueue(&c, &req, format, use_ytdlp));
    }
    // Pressing Download again for something already waiting in its window brings that window
    // back instead of opening a second one.
    if let Some(waiting) = c.jobs.snapshot().into_iter().find(|j| j.status == "pending" && j.url == req.url && j.mode == mode) {
        crate::open_download_window(&c.app, &waiting.id);
        return Ok(waiting.id);
    }
    let title = req.title.trim().to_string();
    let suggested = if !req.file_name.trim().is_empty() {
        strip_ext(req.file_name.trim())
    } else if !title.is_empty() {
        clean_name(&title)
    } else if use_ytdlp {
        String::new()
    } else {
        strip_ext(&file_name_from_url(&req.url))
    };
    let job = Job {
        id: new_job_id(),
        title: if title.is_empty() { suggested.clone() } else { title },
        url: req.url.clone(),
        page_url: req.page_url.clone(),
        mode: mode.into(),
        format: format.clone(),
        engine: if use_ytdlp { "ytdlp".into() } else { "http".into() },
        status: "pending".into(),
        phase: "Waiting for you to start it".into(),
        started_at: now_ms(),
        tab_id: req.tab_id,
        connections: if req.connections == 0 { settings.connections } else { req.connections.min(16) },
        audio_format: if req.audio_format.is_empty() { settings.audio_format.clone() } else { req.audio_format.clone() },
        user_agent: req.user_agent.clone(),
        cookies: req.cookies.clone(),
        handover: req.handover,
        thumbnail: req.thumbnail.clone(),
        size: req.size,
        file_name: suggested,
        dir: download_dir(&c).display().to_string(),
        probe: "probing".into(),
        ..Default::default()
    };
    let id = job.id.clone();
    c.jobs.add(job);

    let ask = req.confirm.unwrap_or(settings.ask_before_download);
    if ask {
        crate::open_download_window(&c.app, &id);
    }
    let (c2, id2) = (c.clone(), id.clone());
    tauri::async_runtime::spawn(async move {
        run_probe(&c2, &id2).await;
        if !ask {
            let job = c2.jobs.get(&id2);
            if job.map(|j| j.status == "pending").unwrap_or(false) {
                let _ = confirm(&id2, ConfirmRequest::default());
            }
        }
    });
    Ok(id)
}

/// A file picked in a "Grab links" window: it was already looked at there, so it joins the
/// line straight away (no confirm window) and starts when its batch has room (see `pump`).
fn enqueue(c: &Arc<Core>, req: &StartRequest, format: String, use_ytdlp: bool) -> String {
    let settings = c.settings.get();
    let ext = req.ext.trim().trim_start_matches('.').to_lowercase();
    let file_name = if req.file_name.trim().is_empty() { strip_ext(&file_name_from_url(&req.url)) } else { strip_ext(req.file_name.trim()) };
    let options = if use_ytdlp {
        Vec::new()
    } else {
        let ext = if ext.is_empty() { ext_for(&format).to_string() } else { ext };
        vec![crate::jobs::FormatOption { id: "file".into(), label: format!("{} file", ext.to_uppercase()), ext, kind: "file".into(), size: req.size, ..Default::default() }]
    };
    let job = Job {
        id: new_job_id(),
        title: if req.title.trim().is_empty() { file_name.clone() } else { req.title.trim().to_string() },
        url: req.url.clone(),
        page_url: req.page_url.clone(),
        mode: "video".into(),
        format,
        engine: if use_ytdlp { "ytdlp".into() } else { "http".into() },
        status: "queued".into(),
        phase: "Waiting its turn".into(),
        // keeps the order they were picked in (the line starts with the oldest)
        started_at: now_ms(),
        connections: settings.connections,
        audio_format: settings.audio_format.clone(),
        user_agent: req.user_agent.clone(),
        cookies: req.cookies.clone(),
        thumbnail: req.thumbnail.clone(),
        size: req.size,
        file_name,
        dir: if req.dir.trim().is_empty() { download_dir(c).display().to_string() } else { req.dir.trim().to_string() },
        option_id: if use_ytdlp { String::new() } else { "file".into() },
        options,
        probe: "ready".into(),
        batch: req.batch.clone(),
        batch_limit: req.batch_limit.clamp(1, 16),
        ..Default::default()
    };
    let id = job.id.clone();
    c.jobs.add(job);
    id
}

/// Starts waiting downloads while their batch has room: the oldest first, at most
/// `batch_limit` of each batch running at once.
pub fn pump(c: &Core) {
    use std::collections::HashMap;
    let snap = c.jobs.snapshot();
    let mut batches: HashMap<&str, (usize, u32, Vec<&Job>)> = HashMap::new();
    for j in &snap {
        if j.batch.is_empty() {
            continue;
        }
        let e = batches.entry(j.batch.as_str()).or_insert((0, 1, Vec::new()));
        if j.is_running() {
            e.0 += 1;
        }
        if j.status == "queued" {
            e.2.push(j);
            e.1 = e.1.max(j.batch_limit);
        }
    }
    for (_, (running, limit, mut waiting)) in batches {
        if waiting.is_empty() {
            continue;
        }
        // The list is newest first: reversed, it is the order they were picked in.
        waiting.reverse();
        waiting.sort_by_key(|j| j.started_at);
        let room = (limit.max(1) as usize).saturating_sub(running);
        for j in waiting.into_iter().take(room) {
            start(&j.id);
        }
    }
}

/// "Start now" on a download waiting its turn: it runs straight away, whatever its batch.
pub fn start_now(id: &str) {
    if core().jobs.get(id).map(|j| j.status == "queued").unwrap_or(false) {
        start(id);
    }
}

fn headers_for(job: &Job) -> HeaderMap {
    let mut h = HeaderMap::new();
    let ua = if job.user_agent.is_empty() { DEFAULT_UA } else { &job.user_agent };
    if let Ok(v) = HeaderValue::from_str(ua) {
        h.insert(USER_AGENT, v);
    }
    if !job.page_url.is_empty() {
        if let Ok(v) = HeaderValue::from_str(&job.page_url) {
            h.insert(REFERER, v);
        }
    }
    if !job.cookies.is_empty() {
        let header = job.cookies.iter().map(|c| format!("{}={}", c.name, c.value)).collect::<Vec<_>>().join("; ");
        if let Ok(v) = HeaderValue::from_str(&header) {
            h.insert(COOKIE, v);
        }
    }
    h
}

async fn run_probe(c: &Arc<Core>, id: &str) {
    let Some(job) = c.jobs.get(id) else { return };
    if job.engine == "ytdlp" {
        if !c.tools.status().ready {
            c.jobs.update(id, |j| {
                j.probe = "failed".into();
                j.probe_error = "Video downloads need setting up first (Spool will ask).".into();
            });
            return;
        }
        match probe::video(&c.tools, &job.url, &job.cookies, &job.audio_format, id, &job.page_url, &job.user_agent, job.format == "YOUTUBE").await {
            Ok(info) => c.jobs.update(id, |j| {
                if !info.title.is_empty() {
                    j.title = info.title.clone();
                    if j.file_name.is_empty() || j.format == "YOUTUBE" || j.format == "PAGE" {
                        j.file_name = clean_name(&info.title);
                    }
                }
                if !info.thumbnail.is_empty() {
                    j.thumbnail = info.thumbnail.clone();
                }
                j.duration = info.duration;
                // audio-only requests pre-select the audio choice
                let pick = if j.mode == "audio" { info.options.iter().find(|o| o.kind == "audio") } else { info.options.first() };
                j.option_id = pick.map(|o| o.id.clone()).unwrap_or_default();
                j.size = pick.map(|o| o.size).unwrap_or(0);
                j.options = info.options.clone();
                j.probe = "ready".into();
            }),
            Err(e) => {
                let msg = engine_ytdlp::friendly(&format!("{e:#}"));
                c.jobs.update(id, |j| {
                    j.probe = "failed".into();
                    j.probe_error = msg.message.clone();
                    j.needs_update = msg.needs_update;
                    if j.file_name.is_empty() {
                        j.file_name = "video".into();
                    }
                });
            }
        }
    } else {
        match probe::file(&job.url, &headers_for(&job)).await {
            Ok(p) => c.jobs.update(id, |j| {
                if j.size == 0 {
                    j.size = p.size;
                }
                j.resumable = p.ranged;
                let server_name = clean_name(&p.name);
                if j.file_name.is_empty() || j.handover {
                    j.file_name = strip_ext(&server_name);
                }
                let ext = server_name
                    .rsplit_once('.')
                    .map(|(_, e)| e.to_lowercase())
                    .filter(|e| j.format == "OTHER" || j.handover || e.len() <= 4)
                    .unwrap_or_else(|| ext_for(&j.format).to_string());
                j.options = vec![crate::jobs::FormatOption {
                    id: "file".into(),
                    label: format!("{} file", ext.to_uppercase()),
                    selector: String::new(),
                    ext,
                    kind: "file".into(),
                    size: p.size,
                }];
                j.option_id = "file".into();
                j.probe = "ready".into();
            }),
            Err(e) => c.jobs.update(id, |j| {
                j.probe = "failed".into();
                j.probe_error = format!("{e:#}");
                let ext = ext_for(&j.format).to_string();
                j.options = vec![crate::jobs::FormatOption { id: "file".into(), label: "File".into(), ext, kind: "file".into(), ..Default::default() }];
                j.option_id = "file".into();
            }),
        }
    }
}

/// The confirm window's Start download (or Schedule…).
pub fn confirm(id: &str, req: ConfirmRequest) -> Result<(), String> {
    let c = core().clone();
    if c.jobs.get(id).is_none() {
        return Err("This download is gone.".into());
    }
    let limit = if req.limit { c.settings.get().speed_limit_kbps } else { 0 };
    c.jobs.update(id, |j| {
        if !req.file_name.trim().is_empty() {
            j.file_name = strip_ext(req.file_name.trim());
        }
        if !req.option_id.is_empty() {
            j.option_id = req.option_id.clone();
        }
        if let Some(opt) = j.options.iter().find(|o| o.id == j.option_id) {
            if opt.kind == "audio" {
                j.mode = "audio".into();
            } else if opt.kind == "video" {
                j.mode = "video".into();
            }
            if opt.size > 0 {
                j.size = opt.size;
            }
        }
        if !req.dir.trim().is_empty() {
            j.dir = req.dir.trim().to_string();
        }
        if req.connections > 0 {
            j.connections = req.connections.min(16);
        }
        j.limit_kbps = limit;
        j.start_at = req.start_at;
    });
    match req.start_at {
        Some(at) if at > now_ms() + 5_000 => {
            c.jobs.update(id, |j| {
                j.status = "scheduled".into();
                j.phase = "Scheduled".into();
                j.detail.clear();
            });
            Ok(())
        }
        _ => {
            start(id);
            Ok(())
        }
    }
}

/// Runs (or resumes) a download.
pub fn start(id: &str) {
    let c = core().clone();
    let Some(job) = c.jobs.get(id) else { return };
    if job.is_running() {
        return;
    }
    let stop = c.jobs.arm(id);
    c.jobs.update(id, |j| {
        j.status = "starting".into();
        j.phase = if j.downloaded > 0 { "Resuming".into() } else { "Starting".into() };
        j.error.clear();
        j.needs_update = false;
        j.start_at = None;
        j.speed = 0.0;
    });
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        let jobs = c.jobs.clone();
        let job = jobs.get(&id).unwrap_or_default();
        let dir = PathBuf::from(&job.dir);
        let option = job.options.iter().find(|o| o.id == job.option_id).cloned();
        let result: Result<Vec<PathBuf>, (String, bool)> = if job.engine == "ytdlp" {
            if !c.tools.status().ready {
                Err(("Video downloads need setting up first. Open Spool to set them up.".into(), false))
            } else {
                let run = YtRun {
                    url: job.url.clone(),
                    title: job.file_name.clone(),
                    mode: job.mode.clone(),
                    audio_format: job.audio_format.clone(),
                    selector: option.as_ref().map(|o| o.selector.clone()).unwrap_or_default(),
                    referer: job.page_url.clone(),
                    user_agent: job.user_agent.clone(),
                    cookies: job.cookies.clone(),
                    connections: job.connections.max(1),
                    limit_kbps: job.limit_kbps,
                    is_youtube: job.format == "YOUTUBE",
                    dir,
                };
                engine_ytdlp::download(&run, &c.tools, &id, jobs.clone(), stop.clone()).await.map_err(|e| (e.message, e.needs_update))
            }
        } else {
            let ext = option.as_ref().map(|o| o.ext.clone()).filter(|e| !e.is_empty()).unwrap_or_else(|| ext_for(&job.format).to_string());
            let file_name = if job.file_name.is_empty() { String::new() } else { format!("{}.{}", job.file_name, ext) };
            let run = HttpRun { url: job.url.clone(), headers: headers_for(&job), dir, file_name, connections: job.connections.max(1) };
            engine_http::download(run, &id, jobs.clone(), stop.clone()).await.map(|p| vec![p]).map_err(|e| (format!("{e:#}"), false))
        };

        match result {
            Ok(paths) => {
                let size: u64 = paths.iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
                jobs.update(&id, |j| {
                    j.status = "done".into();
                    j.phase = "Saved".into();
                    j.detail.clear();
                    j.downloaded = size;
                    j.size = size;
                    j.finished_at = now_ms();
                    j.files = paths.iter().filter_map(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).collect();
                    j.paths = paths.iter().map(|p| p.display().to_string()).collect();
                    j.cookies.clear();
                });
            }
            Err((msg, _)) if msg == "Paused" => jobs.update(&id, |j| {
                j.status = "paused".into();
                j.phase = "Paused".into();
                j.detail.clear();
                j.speed = 0.0;
            }),
            Err((msg, _)) if msg == "Cancelled" => jobs.update(&id, |j| {
                j.status = "cancelled".into();
                j.phase = "Cancelled".into();
                j.detail.clear();
                j.speed = 0.0;
                j.downloaded = 0;
                j.cookies.clear();
            }),
            Err((msg, needs_update)) => jobs.update(&id, |j| {
                j.status = "error".into();
                j.phase = "Failed".into();
                j.error = msg;
                j.needs_update = needs_update;
                j.detail.clear();
                j.speed = 0.0;
            }),
        }
        jobs.disarm(&id);
    });
}

pub fn pause(id: &str) {
    let c = core();
    if !c.jobs.signal(id, PAUSE) {
        c.jobs.update(id, |j| {
            if j.status == "scheduled" || j.status == "queued" {
                j.status = "paused".into();
                j.phase = "Paused".into();
                j.start_at = None;
            }
        });
    }
}

pub fn resume(id: &str) {
    if let Some(job) = core().jobs.get(id) {
        if !job.batch.is_empty() && matches!(job.status.as_str(), "paused" | "error" | "cancelled") {
            // A grabbed file goes back in its batch's line, so a whole batch resumed at once
            // still runs a few at a time.
            core().jobs.update(id, |j| {
                j.status = "queued".into();
                j.phase = "Waiting its turn".into();
                j.error.clear();
                j.needs_update = false;
                j.speed = 0.0;
            });
            pump(core());
        } else if matches!(job.status.as_str(), "paused" | "error" | "cancelled" | "scheduled") {
            start(id);
        }
    }
}

/// Stops a download for good and removes what it had downloaded so far.
pub fn cancel(id: &str) {
    let c = core();
    // A download that was never started is only a question: drop it and close its window.
    if c.jobs.get(id).map(|j| j.status == "pending").unwrap_or(false) {
        c.jobs.remove(&[id.to_string()]);
        if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
            let _ = w.close();
        }
        return;
    }
    if !c.jobs.signal(id, CANCEL) {
        if let Some(job) = c.jobs.get(id) {
            if job.status == "done" {
                return;
            }
            if !job.part_path.is_empty() {
                let _ = std::fs::remove_file(&job.part_path);
            }
            let _ = std::fs::remove_dir_all(engine_ytdlp::work_dir(id));
        }
        c.jobs.update(id, |j| {
            j.status = "cancelled".into();
            j.phase = "Cancelled".into();
            j.parts.clear();
            j.downloaded = 0;
            j.speed = 0.0;
            j.cookies.clear();
        });
    }
}

pub fn remove(ids: &[String]) {
    let c = core();
    for id in ids {
        if let Some(job) = c.jobs.get(id) {
            if job.status != "done" {
                cancel(id);
            }
        }
    }
    c.jobs.remove(ids);
}

/// "Update yt-dlp and try again" on a failed download (the person said yes).
pub async fn update_and_retry(id: &str) -> Result<(), String> {
    let c = core().clone();
    c.tools.update_ytdlp().await.map_err(|e| format!("{e:#}"))?;
    if let Some(job) = c.jobs.get(id) {
        if job.status == "pending" {
            // a confirm window whose look-up failed: look again
            c.jobs.update(id, |j| {
                j.probe = "probing".into();
                j.probe_error.clear();
                j.needs_update = false;
            });
            run_probe(&c, id).await;
            return Ok(());
        }
    }
    start(id);
    Ok(())
}

/// Looks at a waiting download's link again (after setting up or updating the tools).
pub async fn reprobe(id: &str) {
    let c = core().clone();
    c.jobs.update(id, |j| {
        j.probe = "probing".into();
        j.probe_error.clear();
        j.needs_update = false;
    });
    run_probe(&c, id).await;
}

/// Starts scheduled downloads when their time comes (and ones whose time passed while the app was
/// off), and the next waiting downloads of a batch as running ones finish.
pub fn spawn_scheduler(c: Arc<Core>) {
    tauri::async_runtime::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            pump(&c);
            tick += 1;
            if tick % 5 != 0 {
                continue;
            }
            let now = now_ms();
            let due: Vec<String> = c
                .jobs
                .snapshot()
                .into_iter()
                .filter(|j| j.status == "scheduled" && j.start_at.map(|t| t <= now).unwrap_or(true))
                .map(|j| j.id)
                .collect();
            for id in due {
                start(&id);
            }
        }
    });
}

/// Pushes the download list to the windows and the extension whenever it changed.
pub fn spawn_ticker(c: Arc<Core>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(300)).await;
            if let Some(jobs) = c.jobs.take_changes() {
                let _ = c.app.emit("jobs", &jobs);
                crate::refresh_tray(&c.app, &jobs);
                c.hub.broadcast(&serde_json::json!({ "type": "jobs", "jobs": jobs }));
            }
        }
    });
}

pub fn broadcast_settings(c: &Core) {
    let s = c.settings.get();
    let _ = c.app.emit("settings", &s);
    c.hub.broadcast(&serde_json::json!({ "type": "settings", "catchDownloads": s.catch_downloads, "skipSites": s.skip_sites }));
}

#[cfg(test)]
mod tests {
    use super::is_youtube_video;

    #[test]
    fn youtube_video_addresses() {
        assert!(is_youtube_video("https://www.youtube.com/watch?v=W1WcofRS-Qk"));
        assert!(is_youtube_video("https://www.youtube.com/watch?v=W1WcofRS-Qk&list=RD"));
        assert!(is_youtube_video("https://youtu.be/W1WcofRS-Qk"));
        assert!(is_youtube_video("https://www.youtube.com/shorts/abcdefghijk"));
        assert!(!is_youtube_video("https://www.youtube.com/"));
        assert!(!is_youtube_video("https://www.youtube.com/results?search_query=x"));
        assert!(!is_youtube_video("https://www.youtube.com/@somechannel"));
        assert!(!is_youtube_video("https://www.youtube.com/feed/subscriptions"));
        assert!(!is_youtube_video("https://www.youtube.com/watch"));
    }
}
