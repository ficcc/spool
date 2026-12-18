//! Shared state and the life of a download: request → (confirm window) → start, pause, resume,
//! schedule, cancel. Used by the windows and by the browser extension.

use crate::engine_http::{self, HttpRun};
use crate::engine_ytdlp::{self, YtRun};
use crate::engine_torrent::{self, TorrentRun};
use crate::ext::ExtHub;
use crate::jobs::{new_job_id, now_ms, Cookie, Job, JobManager, Status, TorrentInfo, CANCEL, PAUSE};
use crate::probe;
use crate::settings::{RoutingRule, SettingsStore};
use crate::tools::Tools;
use crate::util::{clean_name, file_name_from_url};
use reqwest::header::{HeaderMap, HeaderValue, COOKIE, REFERER, USER_AGENT};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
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
  /// Optional expected SHA-256 hex to verify after the download ("" = skip).
  pub checksum: String,
  /// The torrent files to fetch (librqbit file indices); None = all files.
  pub only_files: Option<Vec<usize>>,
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

/// The destination folder for a download from the first matching routing rule (extension or
/// source domain), or None when no rule matches. The person can still override it in the
/// confirm window.
pub fn route_to(rules: &[RoutingRule], url: &str) -> Option<String> {
    if rules.is_empty() {
        return None;
    }
    let host = host_of(url);
    let ext = url
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();
    for r in rules {
        let pat = r.pattern.trim_start_matches('.');
        let hit = match r.r#match.as_str() {
            "ext" => !ext.is_empty() && pat.eq_ignore_ascii_case(&ext),
            "domain" => {
                let pat = pat.to_lowercase();
                host == pat || host.ends_with(&format!(".{pat}"))
            }
            _ => false,
        };
        if hit {
            return Some(r.dir.clone());
        }
    }
    None
}

/// SHA-256 of a file, streamed in chunks, as lowercase hex.
fn sha256_file(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Verifies a finished download against an expected SHA-256 hex ("" = skip). Returns the result
/// message and whether it was a mismatch (which marks the job failed).
fn verify_checksum(expected: &str, paths: &[PathBuf]) -> (String, bool) {
    let expected = expected.trim().to_lowercase();
    if expected.is_empty() {
        return (String::new(), false);
    }
    let Some(path) = paths.first() else {
        return ("error: no file to check".to_string(), true);
    };
    match sha256_file(path) {
        Ok(actual) if actual == expected => ("ok".to_string(), false),
        Ok(actual) => (format!("mismatch: expected {expected}, got {actual}"), true),
        Err(e) => (format!("error: could not hash the file ({e})"), true),
    }
}

/// Runs the person's post-download command (empty = nothing), detached, with the file path and
/// URL in its environment as DL_FILE_PATH and DL_URL.
fn run_post_hook(command: &str, path: &Path, url: &str) {
    let command = command.trim();
    if command.is_empty() {
        return;
    }
    let mut cmd = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", command]);
        c
    } else {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", command]);
        c
    };
    cmd.env("DL_FILE_PATH", path)
        .env("DL_URL", url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let _ = cmd.spawn();
}

/// A link that should download torrent content: a `magnet:` URI, or an address ending in
/// `.torrent`.
fn is_torrent_link(url: &str) -> bool {
    if crate::torrent_map::has_scheme(url, "magnet:") {
        return true;
    }
    url.split(['?', '#']).next().unwrap_or("").to_lowercase().ends_with(".torrent")
}

/// One key from a magnet URI's query string.
fn magnet_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        let Some((k, v)) = pair.split_once('=') else { continue };
        if k.eq_ignore_ascii_case(key) {
            return Some(v.to_string());
        }
    }
    None
}

/// The `dn` display name in a magnet URI, percent-decoded.
fn magnet_name(url: &str) -> Option<String> {
    magnet_param(url, "dn").map(|v| crate::util::percent_decode(&v))
}

/// The `xt=urn:btih:…` info hash in a magnet URI, lower-case.
fn magnet_hash(url: &str) -> Option<String> {
    magnet_param(url, "xt").and_then(|v| {
        let v = v.trim();
        if crate::torrent_map::has_scheme(v, "urn:btih:") { Some(v[9..].to_lowercase()) } else { None }
    })
}

/// The torrent's info hash when it is known without the network: a magnet's btih, or a local
/// `.torrent` file's hash.
fn requested_torrent_hash(url: &str) -> Option<String> {
    magnet_hash(url).or_else(|| {
        if crate::torrent_map::has_scheme(url, "http://")
            || crate::torrent_map::has_scheme(url, "https://")
            || crate::torrent_map::has_scheme(url, "magnet:")
        {
            None
        } else {
            engine_torrent::local_torrent_hash(url)
        }
    })
}

static WANTED_VIEW: Mutex<Option<String>> = Mutex::new(None);

/// Show an existing torrent job in the main window's Torrents view (duplicate detection).
pub(crate) fn focus_existing_torrent(id: &str) {
    let c = core();
    want_view("torrents");
    crate::show_in_main(c.app.clone(), id.to_string());
    let _ = c.app.emit_to("main", "show-view", "torrents");
}

/// Remembers the section the main window should show next (a torrent opened from Explorer
/// arrives before the window's webview is listening).
pub fn want_view(view: &str) {
    *WANTED_VIEW.lock().unwrap() = Some(view.to_string());
}

/// The requested section, once, or None.
pub fn take_view() -> Option<String> {
    WANTED_VIEW.lock().unwrap().take()
}

/// A finished torrent can contain thousands of files; the job keeps only the first path so the
/// every-300-ms job list stays small (the panel gets the complete list from torrent_details).
fn stored_paths(engine: &str, paths: &[std::path::PathBuf]) -> Vec<std::path::PathBuf> {
    if engine == "torrent" {
        paths.iter().take(1).cloned().collect()
    } else {
        paths.to_vec()
    }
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
    // A .torrent link or magnet downloads the torrent's contents (even one the browser had
    // already started fetching the .torrent file for: the person wants the files, not metadata).
    let is_torrent = is_torrent_link(&req.url);
    if !is_torrent && !crate::torrent_map::has_scheme(&req.url, "http://") && !crate::torrent_map::has_scheme(&req.url, "https://") {
        return Err("That is not a web address.".into());
    }
    if is_youtube(&req.url) && !is_youtube_video(&req.url) {
        return Err("That's a YouTube page, not a video. Open the video you want first.".into());
    }
    let c = core().clone();
    let known_hash = if is_torrent { requested_torrent_hash(&req.url) } else { None };
    if let Some(hash) = &known_hash {
        if let Some(existing) = crate::torrent_map::find_duplicate_job(&c.jobs.snapshot(), hash, "") {
            want_view("torrents");
            crate::show_in_main(c.app.clone(), existing.clone());
            let _ = c.app.emit_to("main", "show-view", "torrents");
            return Ok(existing);
        }
    }
    let settings = c.settings.get();
    let mut format = if req.format.trim().is_empty() { guess_format(&req.url) } else { req.format.trim().to_uppercase() };
    if is_torrent {
        format = "TORRENT".into();
    } else if is_youtube(&req.url) {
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
    if let Some(waiting) = c.jobs.snapshot().into_iter().find(|j| j.status == Status::Pending && j.url == req.url && j.mode == mode) {
        crate::open_download_window(&c.app, &waiting.id);
        return Ok(waiting.id);
    }
    let title = if !req.title.trim().is_empty() {
        req.title.trim().to_string()
    } else {
        magnet_name(&req.url).map(|n| clean_name(&n)).unwrap_or_default()
    };
    let suggested = if is_torrent && req.file_name.trim().is_empty() && title.is_empty() {
        "torrent".to_string()
    } else if !req.file_name.trim().is_empty() {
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
        engine: if is_torrent { "torrent".into() } else if use_ytdlp { "ytdlp".into() } else { "http".into() },
        status: Status::Pending,
        phase: "Waiting for you to start it".into(),
        started_at: now_ms(),
        tab_id: req.tab_id,
        connections: if req.connections == 0 { settings.connections } else { crate::settings::clamp_connections(req.connections) },
        audio_format: if req.audio_format.is_empty() { settings.audio_format.clone() } else { req.audio_format.clone() },
        user_agent: req.user_agent.clone(),
        cookies: req.cookies.clone(),
        handover: req.handover,
        thumbnail: req.thumbnail.clone(),
        size: if is_torrent { 0 } else { req.size },
        file_name: suggested,
        dir: route_to(&settings.routing_rules, &req.url).unwrap_or_else(|| download_dir(&c).display().to_string()),
        options: Vec::new(),
        option_id: String::new(),
        torrent: TorrentInfo { info_hash: known_hash.unwrap_or_default(), ..Default::default() },
        probe: if is_torrent { "ready".into() } else { "probing".into() },
        ..Default::default()
    };
    let id = job.id.clone();
    c.jobs.add(job);

    if is_torrent {
        want_view("torrents");
        let _ = c.app.emit_to("main", "show-view", "torrents");
    }

    let ask = req.confirm.unwrap_or(settings.ask_before_download);
    if ask {
        crate::open_download_window(&c.app, &id);
    }
    let (c2, id2) = (c.clone(), id.clone());
    tauri::async_runtime::spawn(async move {
        run_probe(&c2, &id2).await;
        if !ask {
            let job = c2.jobs.get(&id2);
            if job.map(|j| j.status == Status::Pending).unwrap_or(false) {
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
        status: Status::Queued,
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
        dir: if req.dir.trim().is_empty() {
            route_to(&settings.routing_rules, &req.url).unwrap_or_else(|| download_dir(c).display().to_string())
        } else {
            req.dir.trim().to_string()
        },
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
        if j.status == Status::Queued {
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
    // The main queue: downloads not in a batch wait under the global concurrency cap.
    let max = c.settings.get().max_concurrent;
    if max > 0 {
        let running = snap.iter().filter(|j| j.is_running()).count();
        let room = (max as usize).saturating_sub(running);
        if room > 0 {
            let mut waiting: Vec<&Job> = snap.iter().filter(|j| j.batch.is_empty() && j.status == Status::Queued).collect();
            waiting.sort_by_key(|j| j.started_at);
            for j in waiting.into_iter().take(room) {
                start(&j.id);
            }
        }
    }
}

/// "Start now" on a download waiting its turn: it runs straight away, whatever its batch.
pub fn start_now(id: &str) {
    let c = core();
    if c.jobs.get(id).map(|j| j.status == Status::Queued).unwrap_or(false) {
        c.jobs.update(id, |j| j.force_start = true);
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
    if job.engine == "torrent" {
        // Torrents need no probe: the confirm window only picks the folder and starts it.
        c.jobs.update(id, |j| j.probe = "ready".into());
        return;
    }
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
    let engine = c.jobs.get(id).map(|j| j.engine).unwrap_or_default();
    let only_files = confirm_selection(&engine, &req.only_files)?;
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
            j.connections = crate::settings::clamp_connections(req.connections);
        }
        j.limit_kbps = limit;
        j.verify_checksum = req.checksum.trim().to_string();
        j.checksum_result.clear();
        j.start_at = req.start_at;
        if let Some(list) = &only_files {
            j.torrent.selected_files = Some(list.clone());
        }
    });
    match req.start_at {
        Some(at) if at > now_ms() + 5_000 => {
            c.jobs.update(id, |j| {
                j.status = Status::Scheduled;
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

/// Whether a download may start now under the global "Downloads at once" cap.
fn cap_allows(running: usize, max: u32, force: bool) -> bool {
    force || max == 0 || running < max as usize
}

/// A torrent confirm's file selection is checked here; other engines ignore the field.
fn confirm_selection(engine: &str, only: &Option<Vec<usize>>) -> Result<Option<Vec<usize>>, String> {
    if engine != "torrent" {
        return Ok(None);
    }
    match only {
        Some(list) if list.is_empty() => Err("Select at least one file.".into()),
        Some(list) => Ok(Some(list.clone())),
        None => Ok(None),
    }
}

/// Runs (or resumes) a download.
pub fn start(id: &str) {
    let c = core().clone();
    let Some(job) = c.jobs.get(id) else { return };
    if job.is_running() {
        return;
    }
    // Global concurrency cap: downloads beyond the limit wait their turn ("queued").
    let max = c.settings.get().max_concurrent;
    let running = c.jobs.snapshot().iter().filter(|j| j.is_running()).count();
    if !cap_allows(running, max, job.force_start) {
        c.jobs.update(id, |j| {
            j.status = Status::Queued;
            j.phase = "Waiting its turn".into();
        });
        return;
    }
    let stop = c.jobs.arm(id);
    c.jobs.update(id, |j| {
        j.status = Status::Starting;
        j.phase = if j.downloaded > 0 { "Resuming".into() } else { "Starting".into() };
        j.error.clear();
        j.needs_update = false;
        j.start_at = None;
        j.speed = 0.0;
        j.force_start = false;
    });
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        let jobs = c.jobs.clone();
        let job = jobs.get(&id).unwrap_or_default();
        let dir = PathBuf::from(&job.dir);
        let proxy = c.settings.get().proxy;
        let option = job.options.iter().find(|o| o.id == job.option_id).cloned();
        let result: Result<Vec<PathBuf>, (String, bool)> = if job.engine == "torrent" {
            let run = TorrentRun { url: job.url.clone(), dir };
            engine_torrent::download(&run, &id, jobs.clone(), stop.clone()).await.map_err(|e| (format!("{e:#}"), false))
        } else if job.engine == "ytdlp" {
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
                    proxy: proxy.clone(),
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
                let (checksum_result, checksum_mismatch) = verify_checksum(&job.verify_checksum, &paths);
                let stored = stored_paths(&job.engine, &paths);
                jobs.update(&id, |j| {
                    j.downloaded = size;
                    j.size = size;
                    j.finished_at = now_ms();
                    j.files = stored.iter().filter_map(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).collect();
                    j.paths = stored.iter().map(|p| p.display().to_string()).collect();
                    j.cookies.clear();
                    j.checksum_result = checksum_result.clone();
                    if checksum_mismatch {
                        j.status = Status::Error;
                        j.phase = "Checksum mismatch".into();
                        j.error = checksum_result;
                        j.speed = 0.0;
                    } else {
                        j.status = Status::Done;
                        j.phase = crate::torrent_map::phase_after_finish(j.torrent.seeding).into();
                        j.detail.clear();
                    }
                });
                // Tag downloaded programs as "from the internet" so Windows warns and SmartScreen checks them.
                for p in &paths {
                    if crate::util::is_executable(p) {
                        crate::util::mark_of_the_web(p, &job.url);
                    }
                }
                // The person's "after download" hook, if set.
                if let Some(p) = paths.first() {
                    run_post_hook(&c.settings.get().post_download_command, p, &job.url);
                }
            }
            Err((msg, _)) if msg == "Paused" => jobs.update(&id, |j| {
                j.status = Status::Paused;
                j.phase = "Paused".into();
                j.detail.clear();
                j.speed = 0.0;
            }),
            Err((msg, _)) if msg == "Cancelled" => jobs.update(&id, |j| {
                j.status = Status::Cancelled;
                j.phase = "Cancelled".into();
                j.detail.clear();
                j.speed = 0.0;
                j.downloaded = 0;
                j.cookies.clear();
            }),
            Err((msg, needs_update)) => jobs.update(&id, |j| {
                j.status = Status::Error;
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
            if j.status == Status::Scheduled || j.status == Status::Queued {
                j.status = Status::Paused;
                j.phase = "Paused".into();
                j.start_at = None;
            }
        });
    }
}

pub fn resume(id: &str) {
    if let Some(job) = core().jobs.get(id) {
        if !job.batch.is_empty() && matches!(job.status, Status::Paused | Status::Error | Status::Cancelled) {
            // A grabbed file goes back in its batch's line, so a whole batch resumed at once
            // still runs a few at a time.
            core().jobs.update(id, |j| {
                j.status = Status::Queued;
                j.phase = "Waiting its turn".into();
                j.error.clear();
                j.needs_update = false;
                j.speed = 0.0;
            });
            pump(core());
        } else if matches!(job.status, Status::Paused | Status::Error | Status::Cancelled | Status::Scheduled) {
            start(id);
        }
    }
}

/// Stops a download for good and removes what it had downloaded so far.
pub fn cancel(id: &str) {
    let c = core();
    // A download that was never started is only a question: drop it and close its window.
    if c.jobs.get(id).map(|j| j.status == Status::Pending).unwrap_or(false) {
        if let Some(job) = c.jobs.get(id) {
            if job.engine == "torrent" {
                engine_torrent::cancel_preview(id);
                if !job.torrent.name.is_empty() && !job.torrent.gid.is_empty() {
                    engine_torrent::forget(&job.torrent.gid);
                }
            }
        }
        c.jobs.remove(&[id.to_string()]);
        if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
            let _ = w.close();
        }
        return;
    }
    if !c.jobs.signal(id, CANCEL) {
        if let Some(job) = c.jobs.get(id) {
            if job.status == Status::Done {
                return;
            }
            if job.engine == "torrent" && !job.torrent.gid.is_empty() {
                engine_torrent::stop(&job.torrent.gid);
            }
            if !job.part_path.is_empty() {
                let _ = std::fs::remove_file(&job.part_path);
            }
            let _ = std::fs::remove_dir_all(engine_ytdlp::work_dir(id));
        }
        c.jobs.update(id, |j| {
            j.status = Status::Cancelled;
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
            if job.engine == "torrent" {
                engine_torrent::cancel_preview(id);
            }
            if job.engine == "torrent" && !job.torrent.gid.is_empty() {
                engine_torrent::forget(&job.torrent.gid);
            }
            if job.status != Status::Done {
                cancel(id);
            }
        }
    }
    c.jobs.remove(ids);
}

/// Remove a torrent from the list and delete its downloaded files (the row menu's action).
pub async fn remove_with_files(id: &str) -> Result<(), String> {
    let c = core().clone();
    let Some(job) = c.jobs.get(id) else {
        return Err("That torrent is gone.".into());
    };
    if job.engine != "torrent" {
        return Err("Only torrents can be removed with their files.".into());
    }
    if job.status == Status::Pending {
        engine_torrent::cancel_preview(id);
        if !job.torrent.gid.is_empty() {
            engine_torrent::remove_now(&job.torrent.gid).await;
        }
        c.jobs.remove(&[id.to_string()]);
        if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
            let _ = w.close();
        }
        return Ok(());
    }
    let file_list = engine_torrent::delete_file_list(id).await;
    if c.jobs.signal(id, CANCEL) {
        for _ in 0..50 {
            if !c.jobs.get(id).map(|j| j.is_running()).unwrap_or(false) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    let hash = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    engine_torrent::remove_now(&hash).await;
    engine_torrent::cancel_preview(id);
    let result = match file_list {
        Some((name, files)) => {
            let errors = crate::torrent_map::delete_torrent_files(std::path::Path::new(&job.dir), &name, &files);
            if errors.is_empty() {
                Ok(())
            } else {
                Err(format!("Some files could not be deleted: {}", errors.join("; ")))
            }
        }
        None => Err("The torrent's file list could not be read; its files were not deleted.".into()),
    };
    c.jobs.remove(&[id.to_string()]);
    if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
        let _ = w.close();
    }
    result
}

/// "Update yt-dlp and try again" on a failed download (the person said yes).
pub async fn update_and_retry(id: &str) -> Result<(), String> {
    let c = core().clone();
    c.tools.update_ytdlp().await.map_err(|e| format!("{e:#}"))?;
    if let Some(job) = c.jobs.get(id) {
        if job.status == Status::Pending {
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
                .filter(|j| j.status == Status::Scheduled && j.start_at.map(|t| t <= now).unwrap_or(true))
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
    use super::{cap_allows, confirm_selection, is_torrent_link, is_youtube_video, magnet_hash, magnet_name, requested_torrent_hash, route_to, stored_paths, ConfirmRequest};
    use crate::settings::RoutingRule;
    use std::path::PathBuf;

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

    #[test]
    fn routing_by_extension_and_domain() {
        let rules = vec![
            RoutingRule { r#match: "ext".into(), pattern: ".ZIP".into(), dir: "D:/Archives".into() },
            RoutingRule { r#match: "domain".into(), pattern: "example.com".into(), dir: "D:/Example".into() },
        ];
        assert_eq!(route_to(&rules, "https://x.com/a/file.zip"), Some("D:/Archives".to_string()));
        assert_eq!(route_to(&rules, "https://sub.example.com/a.pdf"), Some("D:/Example".to_string()));
        assert_eq!(route_to(&rules, "https://other.com/a.pdf"), None);
        assert_eq!(route_to(&[], "https://x.com/a.zip"), None);
    }

    #[test]
    fn reads_magnet_name_and_hash() {
        let m = "magnet:?xt=urn:btih:5B1E0D988FC7A0C9E99BD852071681A59974B39F&dn=Ubuntu+26.04+ISO%20file&tr=udp%3A%2F%2Ftracker.example%3A80";
        assert_eq!(magnet_name(m).as_deref(), Some("Ubuntu 26.04 ISO file"));
        assert_eq!(magnet_hash(m).as_deref(), Some("5b1e0d988fc7a0c9e99bd852071681a59974b39f"));
        assert_eq!(magnet_name("https://example.com/a.torrent"), None);
        assert_eq!(magnet_hash("magnet:?xt=urn:btmh:1220abcd"), None);
    }

    #[test]
    fn completed_torrents_keep_one_stored_path() {
        let paths = vec![PathBuf::from("C:/dl/a.iso"), PathBuf::from("C:/dl/b.txt")];
        assert_eq!(stored_paths("torrent", &paths), vec![PathBuf::from("C:/dl/a.iso")]);
        assert_eq!(stored_paths("http", &paths), paths);
    }

    #[test]
    fn force_start_bypasses_the_global_cap() {
        assert!(cap_allows(2, 2, true));
        assert!(!cap_allows(2, 2, false));
        assert!(cap_allows(0, 0, false));
        assert!(cap_allows(1, 2, false));
        assert!(!cap_allows(3, 2, false));
    }

    #[test]
    fn confirm_request_accepts_only_files() {
        let r: ConfirmRequest = serde_json::from_str(r#"{"onlyFiles":[0,2]}"#).unwrap();
        assert_eq!(r.only_files, Some(vec![0, 2]));
        let r: ConfirmRequest = serde_json::from_str("{}").unwrap();
        assert_eq!(r.only_files, None);
    }

    #[test]
    fn confirm_selection_only_applies_to_torrents() {
        assert_eq!(confirm_selection("http", &Some(vec![])).unwrap(), None);
        assert_eq!(confirm_selection("http", &Some(vec![0])).unwrap(), None);
        assert_eq!(confirm_selection("torrent", &Some(vec![])).unwrap_err(), "Select at least one file.");
        assert_eq!(confirm_selection("torrent", &Some(vec![0, 2])).unwrap(), Some(vec![0, 2]));
        assert_eq!(confirm_selection("torrent", &None).unwrap(), None);
    }

    #[test]
    fn uppercase_schemes_still_work() {
        assert!(is_torrent_link("MAGNET:?xt=urn:btih:abc"));
        assert!(is_torrent_link("HTTPS://example.com/A.TORRENT"));
        assert_eq!(magnet_hash("MAGNET:?xt=urn:BTIH:ABC").as_deref(), Some("abc"));
        assert_eq!(requested_torrent_hash("HTTPS://example.com/a.torrent"), None);
        assert_eq!(requested_torrent_hash("HTTP://example.com/a.torrent"), None);
    }

    #[test]
    fn torrent_hash_is_known_for_magnets_and_local_files() {
        assert_eq!(
            requested_torrent_hash("magnet:?xt=urn:btih:5B1E0D988FC7A0C9E99BD852071681A59974B39F").as_deref(),
            Some("5b1e0d988fc7a0c9e99bd852071681a59974b39f")
        );
        assert_eq!(requested_torrent_hash("https://example.com/a.torrent"), None);
        let dir = std::env::temp_dir().join(format!("spool-req-hash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tiny.torrent");
        let torrent: &[u8] = b"d8:announce23:http://tracker.test/ann4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        std::fs::write(&path, torrent).unwrap();
        let hash = requested_torrent_hash(path.to_str().unwrap()).unwrap();
        assert_eq!(hash.len(), 40);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
