//! Shared state and the life of a download: request → (confirm window) → start, pause, resume,
//! schedule, cancel. Used by the windows and by the browser extension.

use crate::engine_http::{self, HttpRun};
use crate::engine_ytdlp::{self, YtRun};
use crate::engine_torrent::{self, TorrentRun};
use crate::ext::ExtHub;
use crate::jobs::{new_job_id, now_ms, Cookie, Job, JobManager, Status, TorrentInfo, CANCEL, PAUSE};
use crate::probe;
use crate::queue_hold::{QueueHolds, QueueState};
use crate::settings::{RoutingRule, SettingsStore};
use crate::tools::Tools;
use crate::util::{clean_file_name, clean_name, file_name_from_url, split_ext, NoWindow};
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

fn queue_holds() -> &'static Mutex<QueueHolds> {
    static HOLDS: OnceLock<Mutex<QueueHolds>> = OnceLock::new();
    HOLDS.get_or_init(|| Mutex::new(QueueHolds::default()))
}

fn refreshing() -> &'static Mutex<std::collections::HashSet<String>> {
    static REFRESHING: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    REFRESHING.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

fn clear_refresh(id: &str) {
    refreshing().lock().unwrap().remove(id);
}

fn last_bandwidth() -> &'static Mutex<Option<crate::bandwidth::EffectiveNow>> {
    static LAST: OnceLock<Mutex<Option<crate::bandwidth::EffectiveNow>>> = OnceLock::new();
    LAST.get_or_init(|| Mutex::new(None))
}

pub fn queue_state() -> QueueState {
    queue_holds().lock().unwrap().state()
}

pub fn queue_auto_start_allowed() -> bool {
    queue_holds().lock().unwrap().auto_start_allowed()
}

fn emit_queue_state() {
    let _ = core().app.emit("queue-state", queue_state());
}

pub fn init(core: Core) -> Arc<Core> {
    let arc = Arc::new(core);
    let _ = CORE.set(arc.clone());
    arc
}

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36";

/// Artwork URLs come from browser pages: keep them short, image-only and inert.
fn clean_art_url(value: &str) -> String {
    let url = value.trim();
    if url.is_empty() || url.chars().any(char::is_control) {
        return String::new();
    }
    let lower = url.to_ascii_lowercase();
    if (lower.starts_with("http://") || lower.starts_with("https://")) && url.len() <= 2048 {
        url.to_string()
    } else if lower.starts_with("data:image/") && url.len() <= 131_072 {
        url.to_string()
    } else {
        String::new()
    }
}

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
    pub site_icon: String,
    pub page_preview: String,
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

/// The destination folder for a download from the first matching routing rule (extension, or the
/// site it comes from: the link's own or the page it was found on), or None when no rule matches.
/// The person can still override it in the confirm window.
pub fn route_to(rules: &[RoutingRule], url: &str, page_url: &str, file_name: &str) -> Option<String> {
    let hosts = [host_of(url), host_of(page_url)];
    let from_url = file_name_from_url(url);
    let exts: Vec<String> = [file_name.trim(), from_url.as_str()].iter().filter_map(|n| split_ext(n)).map(|(_, e)| e.to_lowercase()).collect();
    for r in rules {
        let pat = r.pattern.trim_start_matches('.').to_lowercase();
        let hit = match r.r#match.as_str() {
            "ext" => exts.contains(&pat),
            "domain" => {
                let pat = pat.trim_start_matches("www.");
                hosts.iter().any(|h| *h == pat || h.ends_with(&format!(".{pat}")))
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
    let _ = post_hook_command(command, path, url).spawn();
}

fn post_hook_command(command: &str, path: &Path, url: &str) -> std::process::Command {
    #[cfg(windows)]
    let mut cmd = {
        // Passed as typed: cmd doesn't understand the \" that quoting it as an argument would add.
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd");
        c.raw_arg(format!("/D /S /C \"{command}\""));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", command]);
        c
    };
    cmd.env("DL_FILE_PATH", path)
        .env("DL_URL", url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .no_window();
    cmd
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
    split_ext(name).map(|(stem, _)| stem).unwrap_or(name).to_string()
}

/// The name typed (or left as it was) in the confirm window, without the type shown beside it.
/// Anything else after a dot is part of the name ("ubuntu-24.04", "setup-1.0.7").
fn confirmed_name(typed: &str, ext: &str) -> String {
    let typed = typed.trim();
    match typed.rsplit_once('.') {
        Some((stem, e)) if !stem.is_empty() && !ext.is_empty() && e.eq_ignore_ascii_case(ext) => stem.to_string(),
        _ => typed.to_string(),
    }
}

/// The type a plain file is saved as: from the first name that has one (a script's address,
/// like "get.php", doesn't count), else what is known of the link, else the Content-Type.
fn file_ext(names: &[&str], mime: &str, format: &str) -> String {
    let script = |e: &str| matches!(e, "php" | "asp" | "aspx" | "jsp" | "cgi" | "html" | "htm");
    let found: Vec<String> = names.iter().filter_map(|n| split_ext(n.trim())).map(|(_, e)| e.to_lowercase()).collect();
    // a known kind of media only takes a short type ("Some.Title" is a name, not a type)
    let media = !matches!(format, "OTHER" | "PAGE" | "");
    if let Some(e) = found.iter().find(|e| !script(e) && (!media || e.len() <= 4)) {
        return e.clone();
    }
    if media {
        return ext_for(format).to_string();
    }
    if let Some(e) = crate::grab::ext_from_mime(mime) {
        return e.to_string();
    }
    found.into_iter().next().unwrap_or_else(|| "bin".into())
}

/// How many downloads outside a batch may start now (0 = "Downloads at once" is Any).
fn queue_room(running: usize, max: u32) -> usize {
    if max == 0 { usize::MAX } else { (max as usize).saturating_sub(running) }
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
        site_icon: clean_art_url(&req.site_icon),
        page_preview: clean_art_url(&req.page_preview),
        size: if is_torrent { 0 } else { req.size },
        file_name: suggested,
        ext_hint: split_ext(req.file_name.trim()).map(|(_, e)| e.to_lowercase()).unwrap_or_default(),
        dir: route_to(&settings.routing_rules, &req.url, &req.page_url, &req.file_name).unwrap_or_else(|| download_dir(&c).display().to_string()),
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
        let ext = if ext.is_empty() { file_ext(&[&req.file_name, &file_name_from_url(&req.url)], "", &format) } else { ext };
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
        site_icon: clean_art_url(&req.site_icon),
        page_preview: clean_art_url(&req.page_preview),
        size: req.size,
        file_name,
        dir: if req.dir.trim().is_empty() {
            route_to(&settings.routing_rules, &req.url, &req.page_url, &req.file_name).unwrap_or_else(|| download_dir(c).display().to_string())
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
    if !queue_auto_start_allowed() {
        return;
    }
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
    // (With the cap switched off, everything still in that line starts.)
    let running = snap.iter().filter(|j| j.is_running()).count();
    let room = queue_room(running, c.settings.get().max_concurrent);
    let mut waiting: Vec<&Job> = snap.iter().filter(|j| j.batch.is_empty() && j.status == Status::Queued).collect();
    waiting.sort_by_key(|j| j.started_at);
    for j in waiting.into_iter().take(room) {
        start(&j.id);
    }
}

/// "Start now" on a download waiting its turn: it runs straight away, whatever its batch.
pub fn start_now(id: &str) {
    let c = core();
    clear_refresh(id);
    queue_holds().lock().unwrap().user_changed(id);
    if c.jobs.get(id).map(|j| j.status == Status::Queued).unwrap_or(false) {
        c.jobs.update(id, |j| j.force_start = true);
        start(id);
    }
}

/// Replace only the local organisation labels of an existing download.
pub fn set_job_labels(id: &str, category: &str, tags: &[String]) -> Result<(), String> {
    let c = core();
    let Some(job) = c.jobs.get(id) else {
        return Err("That download is no longer in the list.".into());
    };
    let (category, tags) = crate::labels::normalize_labels(category, tags)?;
    let existing: Vec<String> = c.jobs.snapshot().into_iter().map(|j| j.category).filter(|c| !c.is_empty()).collect();
    let category = if category.is_empty() { String::new() } else { crate::labels::canonical_category(&category, &existing) };
    c.jobs.update(&job.id, |j| {
        j.category = category;
        j.tags = tags;
    });
    Ok(())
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

/// The name a download came with, as far as its type goes ("x.pdf"), or "".
fn hinted(job: &Job) -> String {
    if job.ext_hint.is_empty() { String::new() } else { format!("x.{}", job.ext_hint) }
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
                let server_name = clean_file_name(&p.name);
                // the browser already named a handed-over file: only a full name replaces that
                if j.file_name.is_empty() || (j.handover && split_ext(&server_name).is_some()) {
                    j.file_name = strip_ext(&server_name);
                }
                let ext = file_ext(&[&server_name, &hinted(j), &file_name_from_url(&j.url)], &p.mime, &j.format);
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
                let ext = file_ext(&[&hinted(j), &file_name_from_url(&j.url)], "", &j.format);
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
        if !req.option_id.is_empty() {
            j.option_id = req.option_id.clone();
        }
        if !req.file_name.trim().is_empty() {
            let ext = j.options.iter().find(|o| o.id == j.option_id).map(|o| o.ext.clone());
            j.file_name = confirmed_name(&req.file_name, &ext.unwrap_or_else(|| if j.mode == "audio" { j.audio_format.clone() } else { "mp4".into() }));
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

/// "Change time" on a scheduled download: only the time changes, everything else stays as chosen.
pub fn reschedule(id: &str, start_at: u64) -> Result<(), String> {
    let c = core();
    if start_at <= now_ms() {
        return Err("Pick a time that hasn't passed yet.".into());
    }
    if !c.jobs.get(id).map(|j| j.status == Status::Scheduled).unwrap_or(false) {
        return Err("This download isn't scheduled any more.".into());
    }
    c.jobs.update(id, |j| {
        if j.status == Status::Scheduled {
            j.start_at = Some(start_at);
        }
    });
    Ok(())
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
        let began = std::time::Instant::now();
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
                    limit_kbps: effective_download_limit(job.limit_kbps),
                    is_youtube: job.format == "YOUTUBE",
                    dir,
                };
                engine_ytdlp::download(&run, &c.tools, &id, jobs.clone(), stop.clone()).await.map_err(|e| (e.message, e.needs_update))
            }
        } else {
            let ext = option.as_ref().map(|o| o.ext.clone()).filter(|e| !e.is_empty()).unwrap_or_else(|| file_ext(&[&hinted(&job), &file_name_from_url(&job.url)], "", &job.format));
            let file_name = if job.file_name.is_empty() { String::new() } else { format!("{}.{}", job.file_name, ext) };
            let run = HttpRun { url: job.url.clone(), headers: headers_for(&job), dir, file_name, connections: job.connections.max(1) };
            engine_http::download(run, &id, jobs.clone(), stop.clone()).await.map(|p| vec![p]).map_err(|e| (format!("{e:#}"), false))
        };

        let took = began.elapsed().as_millis() as u64;
        // (whatever was there when a cancelled or finished one starts again doesn't count)
        jobs.update(&id, |j| j.active_ms = if job.downloaded > 0 { job.active_ms + took } else { took });
        match result {
            Ok(paths) => {
                let size: u64 = paths.iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
                let (checksum_result, checksum_mismatch) = verify_checksum(&job.verify_checksum, &paths);
                let stored = stored_paths(&job.engine, &paths);
                jobs.update(&id, |j| {
                    // a torrent's own numbers count only the files that were picked
                    let size = if j.engine == "torrent" && j.size > 0 { j.size } else { size };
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
                // The person's "after download" hook, if set (not for a file that failed its check).
                if let Some(p) = paths.first().filter(|_| !checksum_mismatch) {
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

fn pause_signal(id: &str) {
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

pub fn pause(id: &str) {
    clear_refresh(id);
    queue_holds().lock().unwrap().user_changed(id);
    pause_signal(id);
}

fn resume_inner(id: &str) {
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
            if queue_auto_start_allowed() {
                pump(core());
            } else {
                start(id);
            }
        } else if matches!(job.status, Status::Paused | Status::Error | Status::Cancelled | Status::Scheduled) {
            start(id);
        }
    }
}

pub fn resume(id: &str) {
    clear_refresh(id);
    queue_holds().lock().unwrap().user_changed(id);
    resume_inner(id);
}

/// Pause every running job and hold automatic starts. Returns the ids it paused.
pub fn pause_all_jobs() {
    let mut in_flight = refreshing().lock().unwrap();
    let mut running: Vec<String> = core()
        .jobs
        .snapshot()
        .into_iter()
        .filter(|j| j.is_running())
        .map(|j| j.id)
        .collect();
    running.extend(in_flight.drain());
    running.sort();
    running.dedup();
    queue_holds().lock().unwrap().enter_manual(&running);
    drop(in_flight);
    for id in &running {
        pause_signal(id);
    }
    emit_queue_state();
}

/// Release a manual hold; only jobs that hold paused and are still paused come back.
pub fn resume_all_jobs() {
    let ready = queue_holds().lock().unwrap().leave_manual();
    for id in ready {
        resume_after_hold(&id);
    }
    emit_queue_state();
}

/// Resume a held id if its pause has settled. If the engine is still stopping, wait for
/// that to finish; a new hold or a user action in between cancels this automatic resume.
fn resume_after_hold(id: &str) {
    let Some(job) = core().jobs.get(id) else { return };
    if job.status == Status::Paused {
        resume(id);
        return;
    }
    if !job.is_running() {
        return;
    }
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if !queue_auto_start_allowed() {
                return;
            }
            let Some(job) = core().jobs.get(&id) else { return };
            if job.status == Status::Paused {
                resume(&id);
                return;
            }
            if !job.is_running() {
                return;
            }
        }
    });
}

/// Called by the schedule only on the transition into a pause window.
pub fn enter_schedule_hold() {
    let mut in_flight = refreshing().lock().unwrap();
    let mut holds = queue_holds().lock().unwrap();
    if holds.state().schedule_held {
        return;
    }
    let mut running: Vec<String> = core()
        .jobs
        .snapshot()
        .into_iter()
        .filter(|j| j.is_running())
        .map(|j| j.id)
        .collect();
    running.extend(in_flight.drain());
    running.sort();
    running.dedup();
    holds.enter_schedule(&running);
    drop(holds);
    drop(in_flight);
    for id in &running {
        pause_signal(id);
    }
    emit_queue_state();
}

/// Called by the schedule only on the transition out of a pause window.
pub fn leave_schedule_hold() {
    let ready = queue_holds().lock().unwrap().leave_schedule();
    for id in ready {
        resume_after_hold(&id);
    }
    emit_queue_state();
}

/// Stops a download for good and removes what it had downloaded so far.
pub fn cancel(id: &str) {
    let c = core();
    clear_refresh(id);
    queue_holds().lock().unwrap().user_changed(id);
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
    {
        let mut holds = queue_holds().lock().unwrap();
        for id in ids {
            clear_refresh(id);
            holds.user_changed(id);
        }
    }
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

/// The download cap a job should receive right now (including schedule and temporary caps).
pub fn effective_download_limit(job_limit: u32) -> u32 {
    let settings = core().settings.get();
    let effective = crate::bandwidth::current_effective(&settings, now_ms());
    crate::bandwidth::effective_limit(job_limit, 0, effective.download_kbps, 0)
}

fn refresh_ytdlp_limits(ids: Vec<String>) {
    for id in ids {
        let id = id.clone();
        tauri::async_runtime::spawn(async move {
            let running = core().jobs.get(&id).is_some_and(|j| j.engine == "ytdlp" && j.is_running());
            if !running || !refreshing().lock().unwrap().insert(id.clone()) {
                return;
            }
            pause_signal(&id);
            for _ in 0..120 {
                tokio::time::sleep(Duration::from_millis(250)).await;
                if !refreshing().lock().unwrap().contains(&id) {
                    return;
                }
                let Some(job) = core().jobs.get(&id) else { break };
                if job.status == Status::Paused {
                    let mut in_flight = refreshing().lock().unwrap();
                    if in_flight.remove(&id) {
                        resume_inner(&id);
                    }
                    return;
                }
                if !job.is_running() {
                    break;
                }
            }
            refreshing().lock().unwrap().remove(&id);
        });
    }
}

async fn bandwidth_tick(c: &Arc<Core>) {
    let now = now_ms();
    let mut settings = c.settings.get();
    if crate::bandwidth::temporary_expired(&settings, now) {
        c.settings.update(|s| {
            s.temporary_limit_kbps = 0;
            s.temporary_limit_until = None;
        });
        settings = c.settings.get();
        broadcast_settings(c);
    }
    let effective = crate::bandwidth::current_effective(&settings, now);
    let previous = {
        let mut last = last_bandwidth().lock().unwrap();
        let old = *last;
        *last = Some(effective);
        old
    };
    if previous == Some(effective) {
        return;
    }
    if effective.pause && previous.map_or(true, |p| !p.pause) {
        enter_schedule_hold();
    } else if !effective.pause && previous.is_some_and(|p| p.pause) {
        leave_schedule_hold();
    }
    let _ = engine_torrent::sync_settings().await;
    if let Some(old) = previous {
        // Entering a pause window pauses running jobs through the hold. A cap change
        // inside a pause window still has to reach a job the person explicitly started.
        if !(effective.pause && !old.pause) && old.download_kbps != effective.download_kbps {
            let ids: Vec<String> = c
                .jobs
                .snapshot()
                .into_iter()
                .filter(|j| j.engine == "ytdlp" && j.is_running())
                .map(|j| j.id)
                .collect();
            refresh_ytdlp_limits(ids);
        }
    }
}

/// Starts scheduled downloads when their time comes (and ones whose time passed while the app was
/// off), and the next waiting downloads of a batch as running ones finish.
pub fn spawn_scheduler(c: Arc<Core>) {
    tauri::async_runtime::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            bandwidth_tick(&c).await;
            pump(&c);
            tick += 1;
            if tick % 5 != 0 || !queue_auto_start_allowed() {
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
    use super::{clean_art_url, confirmed_name, file_ext, queue_room, strip_ext, cap_allows, confirm_selection, is_torrent_link, is_youtube_video, magnet_hash, magnet_name, requested_torrent_hash, route_to, stored_paths, ConfirmRequest};
    use crate::settings::RoutingRule;
    use std::path::PathBuf;

    #[test]
    fn artwork_urls_are_only_short_http_or_small_image_data() {
        assert_eq!(clean_art_url(" https://img.example/a.jpg "), "https://img.example/a.jpg");
        assert_eq!(clean_art_url("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
        assert_eq!(clean_art_url("javascript:alert(1)"), "");
        assert_eq!(clean_art_url("file:///C:/secret.png"), "");
        assert_eq!(clean_art_url("https://img.example/a.jpg\nnext"), "");
        assert_eq!(clean_art_url(&format!("https://x/{}", "a".repeat(3000))), "");
        assert_eq!(clean_art_url(&format!("data:image/png;base64,{}", "A".repeat(140_000))), "");
    }

    #[test]
    fn a_confirmed_name_loses_only_its_own_type() {
        assert_eq!(confirmed_name("ubuntu-24.04", "iso"), "ubuntu-24.04");
        assert_eq!(confirmed_name("setup-1.0.7", "exe"), "setup-1.0.7");
        assert_eq!(confirmed_name("backup.tar", "gz"), "backup.tar");
        assert_eq!(confirmed_name(" Report v1.2 ", "pdf"), "Report v1.2");
        // the type typed after the name anyway is not doubled
        assert_eq!(confirmed_name("report.PDF", "pdf"), "report");
        assert_eq!(confirmed_name("Tool.AppImage", "appimage"), "Tool");
        assert_eq!(confirmed_name(".pdf", "pdf"), ".pdf");
    }

    #[test]
    fn a_first_name_splits_at_its_real_type() {
        assert_eq!(strip_ext("data.geojson"), "data");
        assert_eq!(strip_ext("Tool.AppImage"), "Tool");
        assert_eq!(strip_ext("disk.7z.001"), "disk.7z");
        assert_eq!(strip_ext("ubuntu-24.04"), "ubuntu-24.04");
        assert_eq!(strip_ext("report.pdf"), "report");
        assert_eq!(strip_ext("README"), "README");
    }

    #[test]
    fn a_file_keeps_its_type_when_the_server_does_not_say() {
        assert_eq!(file_ext(&["report.pdf"], "", "OTHER"), "pdf");
        // the look failed: the address still tells the type
        assert_eq!(file_ext(&["", "file.zip"], "", "OTHER"), "zip");
        // no name has a type: what the server calls it, else a plain .bin (never .mp4)
        assert_eq!(file_ext(&["download"], "application/zip", "OTHER"), "zip");
        assert_eq!(file_ext(&["download"], "", "OTHER"), "bin");
        assert_eq!(file_ext(&["download"], "", "PAGE"), "bin");
        // a script's address is not the file's type
        assert_eq!(file_ext(&["get.php"], "application/pdf", "OTHER"), "pdf");
        assert_eq!(file_ext(&["get.php", "report.docx"], "", "PAGE"), "docx");
        assert_eq!(file_ext(&["page.html"], "text/html", "PAGE"), "html");
        // known media keeps its own type
        assert_eq!(file_ext(&["clip"], "", "MP4"), "mp4");
        assert_eq!(file_ext(&["A.Holiday"], "", "MP4"), "mp4");
        assert_eq!(file_ext(&["song"], "", "MP3"), "mp3");
    }

    #[cfg(windows)]
    #[test]
    fn the_after_download_command_runs_as_typed() {
        let dir = std::env::temp_dir().join(format!("spool hook {}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("done")).unwrap();
        let file = dir.join("a file.txt");
        std::fs::write(&file, b"x").unwrap();
        let command = format!("move \"%DL_FILE_PATH%\" \"{}\"", dir.join("done").display());
        let status = super::post_hook_command(&command, &file, "https://x.test/a").status().unwrap();
        assert!(status.success());
        assert!(dir.join("done").join("a file.txt").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_line_empties_when_the_limit_is_switched_to_any() {
        assert_eq!(queue_room(2, 2), 0);
        assert_eq!(queue_room(1, 4), 3);
        assert_eq!(queue_room(5, 4), 0);
        assert!(queue_room(3, 0) > 1000);
    }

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
        assert_eq!(route_to(&rules, "https://x.com/a/file.zip", "", ""), Some("D:/Archives".to_string()));
        assert_eq!(route_to(&rules, "https://sub.example.com/a.pdf", "", ""), Some("D:/Example".to_string()));
        assert_eq!(route_to(&rules, "https://other.com/a.pdf", "", ""), None);
        assert_eq!(route_to(&[], "https://x.com/a.zip", "", ""), None);
        // a file kept on another server still comes from the page's site
        assert_eq!(route_to(&rules, "https://cdn.net/a.pdf", "https://www.example.com/files", ""), Some("D:/Example".to_string()));
        // the browser's name tells the type when the address doesn't
        assert_eq!(route_to(&rules, "https://x.com/get?id=1", "", "photos.zip"), Some("D:/Archives".to_string()));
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
