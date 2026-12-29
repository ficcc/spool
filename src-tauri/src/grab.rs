//! "Grab links": the extension lists the files on a page, Spool opens a window with them, looks
//! at each (size, type, name), fetches pictures for pictures and videos, and downloads the ones
//! picked, a few at a time. A grab lives in memory only, cookies included, and is forgotten when
//! its window closes.

use crate::core::{self, core, host_of, StartRequest};
use crate::engine_http;
use crate::jobs::{now_ms, Cookie};
use crate::util::{clean_file_name, NoWindow};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, COOKIE, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::Semaphore;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36";
/// Pictures up to this size are fetched whole to show them; bigger ones keep their file tile.
const MAX_PICTURE: u64 = 10 * 1024 * 1024;
const CHECKS_AT_ONCE: usize = 6;
const PICTURES_AT_ONCE: usize = 3;
const FRAMES_AT_ONCE: usize = 2;
const MAX_ITEMS: usize = 2000;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GrabItem {
    pub id: String,
    pub url: String,
    pub name: String,
    pub ext: String,
    /// Display label for this file's format (JPG, MP4, Unknown…).
    pub format: String,
    /// document | archive | image | video | audio | program | other
    pub kind: String,
    /// link | image | video | audio: where on the page it was found
    pub source: String,
    pub text: String,
    /// the page's own preview of it (a picture inside its link, or a video's poster)
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    /// a picture that is part of the page's own look (icons, logos, banners): starts unticked
    pub part_of_page: bool,
    /// an address that may or may not be a file: dropped when it turns out to be a web page
    pub check_type: bool,

    // filled in by Spool
    pub size: u64,
    pub mime: String,
    /// checking | ready | failed
    pub state: String,
    pub error: String,
    /// what the window shows for it (a data: address), when there is one
    pub picture: String,
    /// "" (not tried yet) | loading | done | none
    pub picture_state: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GrabRequest {
    pub page_url: String,
    pub page_title: String,
    pub tab_id: Option<i64>,
    pub user_agent: String,
    pub cookies: Vec<Cookie>,
    pub items: Vec<GrabItem>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrabSession {
    pub id: String,
    pub page_url: String,
    pub page_title: String,
    pub site: String,
    pub items: Vec<GrabItem>,
    pub created: u64,
    /// every item has been looked at
    pub checked: bool,
    /// ffmpeg is set up (videos can show a frame)
    pub frames: bool,
    #[serde(skip)]
    user_agent: String,
    #[serde(skip)]
    cookies: Vec<Cookie>,
}

struct Store {
    sessions: Mutex<HashMap<String, GrabSession>>,
    dirty: Mutex<HashSet<String>>,
    /// pictures not yet sent to their window: grab id -> (item id, picture). Each picture goes
    /// to the window once; the regular updates leave them out, so they stay small.
    pictures: Mutex<HashMap<String, Vec<(String, String)>>>,
    ticker: AtomicBool,
}

fn store() -> &'static Store {
    static S: OnceLock<Store> = OnceLock::new();
    S.get_or_init(|| Store { sessions: Mutex::new(HashMap::new()), dirty: Mutex::new(HashSet::new()), pictures: Mutex::new(HashMap::new()), ticker: AtomicBool::new(false) })
}

fn alive(id: &str) -> bool {
    store().sessions.lock().unwrap().contains_key(id)
}

fn update_item(id: &str, item_id: &str, f: impl FnOnce(&mut GrabItem)) {
    let s = store();
    let mut sessions = s.sessions.lock().unwrap();
    if let Some(sess) = sessions.get_mut(id) {
        if let Some(item) = sess.items.iter_mut().find(|i| i.id == item_id) {
            f(item);
            s.dirty.lock().unwrap().insert(id.to_string());
        }
    }
}

fn update_session(id: &str, f: impl FnOnce(&mut GrabSession)) {
    let s = store();
    if let Some(sess) = s.sessions.lock().unwrap().get_mut(id) {
        f(sess);
        s.dirty.lock().unwrap().insert(id.to_string());
    }
}

/// Sets an item's picture (and anything else about it), and queues the picture for its window.
fn set_picture(id: &str, item_id: &str, picture: String, f: impl FnOnce(&mut GrabItem)) {
    store().pictures.lock().unwrap().entry(id.to_string()).or_default().push((item_id.to_string(), picture.clone()));
    update_item(id, item_id, move |i| {
        i.picture = picture;
        i.picture_state = "done".into();
        f(i);
    });
}

pub fn get(id: &str) -> Option<GrabSession> {
    store().sessions.lock().unwrap().get(id).cloned()
}

/// The window closed: forget the grab (and its cookies). Work still running for it stops.
pub fn close(id: &str) {
    store().sessions.lock().unwrap().remove(id);
    store().pictures.lock().unwrap().remove(id);
}

/// Sends each changed grab to its window, a few times a second.
fn spawn_ticker() {
    if store().ticker.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let ids: Vec<String> = store().dirty.lock().unwrap().drain().collect();
            for id in ids {
                let Some(mut sess) = get(&id) else { continue };
                for i in sess.items.iter_mut() {
                    i.picture.clear();
                }
                let pictures: HashMap<String, String> = store().pictures.lock().unwrap().remove(&id).unwrap_or_default().into_iter().collect();
                let _ = core().app.emit_to(format!("grab-{id}"), "grab", serde_json::json!({ "session": sess, "pictures": pictures }));
            }
        }
    });
}

// ---------- kinds ----------

pub fn kind_of_ext(ext: &str) -> &'static str {
    match ext {
        "mp4" | "webm" | "mkv" | "mov" | "m4v" | "avi" | "flv" | "wmv" | "mpg" | "mpeg" | "3gp" | "ts" | "m3u8" | "mpd" => "video",
        "mp3" | "m4a" | "aac" | "ogg" | "oga" | "opus" | "flac" | "wav" | "wma" | "mid" | "midi" => "audio",
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "xz" | "bz2" | "zst" | "cab" | "lz" | "lzma" => "archive",
        "pdf" | "doc" | "docx" | "odt" | "rtf" | "txt" | "epub" | "mobi" | "xls" | "xlsx" | "ods" | "csv" | "ppt" | "pptx" | "odp" | "md" | "json" | "xml"
        | "djvu" | "chm" | "tex" | "srt" | "vtt" => "document",
        "exe" | "msi" | "msix" | "appx" | "appimage" | "dmg" | "pkg" | "deb" | "rpm" | "apk" | "xapk" | "iso" | "img" | "jar" | "bin" | "run" => "program",
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "bmp" | "tif" | "tiff" | "heic" | "heif" | "svg" | "ico" | "psd" | "raw" | "cr2" | "nef" | "dng" => "image",
        _ => "other",
    }
}

pub(crate) fn format_of(ext: &str) -> String {
    let e = ext.trim().to_ascii_lowercase();
    if e.is_empty() {
        return "Unknown".into();
    }
    match e.as_str() {
        "jpeg" => "JPG",
        "tif" => "TIFF",
        "htm" | "html" => "HTML",
        "mpg" | "mpeg" => "MPEG",
        _ => return e.to_ascii_uppercase(),
    }
    .into()
}

fn kind_of_mime(mime: &str) -> Option<&'static str> {
    if mime.starts_with("image/") {
        Some("image")
    } else if mime.starts_with("video/") || mime == "application/vnd.apple.mpegurl" || mime == "application/x-mpegurl" || mime == "application/dash+xml" {
        Some("video")
    } else if mime.starts_with("audio/") {
        Some("audio")
    } else if mime == "application/pdf" || mime.contains("officedocument") || mime.contains("msword") || mime.contains("ms-excel") || mime.contains("ms-powerpoint") || mime == "application/epub+zip" {
        Some("document")
    } else if matches!(mime, "application/zip" | "application/x-zip-compressed" | "application/x-rar-compressed" | "application/vnd.rar" | "application/x-7z-compressed" | "application/gzip" | "application/x-tar") {
        Some("archive")
    } else if matches!(mime, "application/x-msdownload" | "application/x-msi" | "application/vnd.android.package-archive" | "application/x-apple-diskimage" | "application/x-iso9660-image") {
        Some("program")
    } else {
        None
    }
}

fn ext_of_name(name: &str) -> String {
    crate::util::split_ext(name).map(|(_, e)| e.to_lowercase()).unwrap_or_default()
}

fn is_page(mime: &str) -> bool {
    matches!(mime, "text/html" | "application/xhtml+xml")
}

// ---------- cookies: each site gets only its own ----------

fn cookie_matches(c: &Cookie, host: &str) -> bool {
    let d = c.domain.trim_start_matches('.').to_lowercase();
    !d.is_empty() && (host == d || host.ends_with(&format!(".{d}")))
}

fn full_host(url: &str) -> String {
    reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| h.to_lowercase())).unwrap_or_default()
}

pub fn cookies_for(cookies: &[Cookie], url: &str) -> Vec<Cookie> {
    let host = full_host(url);
    cookies.iter().filter(|c| cookie_matches(c, &host)).cloned().collect()
}

fn headers(sess_ua: &str, cookies: &[Cookie], page_url: &str, url: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    let ua = if sess_ua.is_empty() { DEFAULT_UA } else { sess_ua };
    if let Ok(v) = HeaderValue::from_str(ua) {
        h.insert(USER_AGENT, v);
    }
    if let Ok(v) = HeaderValue::from_str(page_url) {
        h.insert(REFERER, v);
    }
    let mine = cookies_for(cookies, url);
    if !mine.is_empty() {
        let line = mine.iter().map(|c| format!("{}={}", c.name, c.value)).collect::<Vec<_>>().join("; ");
        if let Ok(v) = HeaderValue::from_str(&line) {
            h.insert(COOKIE, v);
        }
    }
    h
}

// ---------- opening a grab ----------

/// A list from the extension: keep it, open its window, and start looking at the files.
pub fn open(req: GrabRequest) -> Result<String, String> {
    if req.items.is_empty() {
        return Err("No files on this page to grab.".into());
    }
    let c = core().clone();
    // The same page asked for twice in a moment (two copies of the extension both answering, or
    // a double click): show the window already open for it.
    let recent = store()
        .sessions
        .lock()
        .unwrap()
        .values()
        .find(|s| s.page_url == req.page_url && now_ms().saturating_sub(s.created) < 5_000)
        .map(|s| s.id.clone());
    if let Some(id) = recent {
        crate::open_grab_window(&c.app, &id);
        return Ok(id);
    }
    let id = format!("g{}", now_ms());
    let mut seen = HashSet::new();
    let items: Vec<GrabItem> = req
        .items
        .into_iter()
        .filter(|i| (i.url.starts_with("http://") || i.url.starts_with("https://")) && seen.insert(i.url.clone()))
        .take(MAX_ITEMS)
        .enumerate()
        .map(|(n, mut i)| {
            i.id = format!("i{n}");
            i.ext = i.ext.to_lowercase();
            i.format = format_of(&i.ext);
            if i.kind.is_empty() {
                i.kind = kind_of_ext(&i.ext).into();
            }
            i.name = clean_file_name(&i.name);
            i.state = "checking".into();
            i.picture_state.clear();
            i.picture.clear();
            if !i.thumb.starts_with("http://") && !i.thumb.starts_with("https://") {
                i.thumb.clear();
            }
            i
        })
        .collect();
    let sess = GrabSession {
        id: id.clone(),
        site: host_of(&req.page_url),
        page_url: req.page_url,
        page_title: req.page_title.trim().to_string(),
        items,
        created: now_ms(),
        checked: false,
        frames: c.tools.ffmpeg_dir().is_some(),
        user_agent: req.user_agent,
        cookies: req.cookies,
    };
    store().sessions.lock().unwrap().insert(id.clone(), sess);
    spawn_ticker();
    crate::open_grab_window(&c.app, &id);
    let id2 = id.clone();
    tauri::async_runtime::spawn(async move { look_at_all(id2).await });
    Ok(id)
}

async fn look_at_all(id: String) {
    let Some(sess) = get(&id) else { return };
    let checks = Arc::new(Semaphore::new(CHECKS_AT_ONCE));
    let pictures = Arc::new(Semaphore::new(PICTURES_AT_ONCE));
    let frames = Arc::new(Semaphore::new(FRAMES_AT_ONCE));
    let ua = Arc::new(sess.user_agent.clone());
    let cookies = Arc::new(sess.cookies.clone());
    let page = Arc::new(sess.page_url.clone());
    let mut tasks = Vec::new();
    for item in sess.items {
        let (id, checks, pictures, frames, ua, cookies, page) = (id.clone(), checks.clone(), pictures.clone(), frames.clone(), ua.clone(), cookies.clone(), page.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let item = {
                let _slot = checks.acquire().await;
                if !alive(&id) {
                    return;
                }
                check(&id, item, &ua, &cookies, &page).await
            };
            let Some(item) = item else { return };
            if item.kind == "image" || item.kind == "video" {
                picture(&id, &item, &ua, &cookies, &page, &pictures, &frames).await;
            } else {
                update_item(&id, &item.id, |i| i.picture_state = "none".into());
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
    update_session(&id, |s| s.checked = true);
}

/// One ranged request: size, type and the server's name for the file. Returns the item when it
/// is a file worth showing a picture for.
async fn check(id: &str, item: GrabItem, ua: &str, cookies: &[Cookie], page: &str) -> Option<GrabItem> {
    let h = headers(ua, cookies, page, &item.url);
    let res = tokio::time::timeout(Duration::from_secs(25), engine_http::probe(&item.url, &h)).await;
    let mut out = item.clone();
    match res {
        Ok(Ok(p)) => {
            if is_page(&p.mime) {
                if item.check_type {
                    // not a file after all: a web page
                    let s = store();
                    if let Some(sess) = s.sessions.lock().unwrap().get_mut(id) {
                        sess.items.retain(|i| i.id != item.id);
                        s.dirty.lock().unwrap().insert(id.to_string());
                    }
                    return None;
                }
                out.state = "failed".into();
                out.error = "The site answered with a web page, not the file (it may need you to sign in).".into();
            } else {
                out.state = "ready".into();
            }
            out.size = p.size;
            out.mime = p.mime.clone();
            let server_name = clean_file_name(&p.name);
            let server_ext = ext_of_name(&server_name);
            // the server's own name wins when the address didn't say what the file is
            let better = item.check_type || item.ext.is_empty() || (server_ext != item.ext && kind_of_ext(&server_ext) != "other");
            if better && !server_ext.is_empty() {
                out.name = server_name.clone();
                out.ext = server_ext.clone();
            }
            if out.ext.is_empty() {
                if let Some(e) = ext_from_mime(&p.mime) {
                    out.ext = e.into();
                    if ext_of_name(&out.name).is_empty() {
                        out.name = format!("{}.{e}", out.name);
                    }
                }
            }
            out.format = format_of(&out.ext);
            let by_ext = kind_of_ext(&out.ext);
            out.kind = if by_ext != "other" { by_ext.into() } else { kind_of_mime(&p.mime).unwrap_or(&item.kind).into() };
            if out.kind == "other" && item.kind != "other" {
                out.kind = item.kind.clone();
            }
            if ext_of_name(&out.name).is_empty() && !out.ext.is_empty() {
                out.name = format!("{}.{}", out.name, out.ext);
            }
        }
        Ok(Err(e)) => {
            out.state = "failed".into();
            out.error = format!("{e:#}");
        }
        Err(_) => {
            out.state = "failed".into();
            out.error = "The site took too long to answer.".into();
        }
    }
    out.picture_state = if out.kind == "image" || out.kind == "video" { "loading".into() } else { "none".into() };
    let saved = out.clone();
    update_item(id, &item.id, move |i| {
        i.state = saved.state;
        i.error = saved.error;
        i.size = saved.size;
        i.mime = saved.mime;
        i.name = saved.name;
        i.ext = saved.ext;
        i.format = saved.format;
        i.kind = saved.kind;
        i.picture_state = saved.picture_state;
    });
    Some(out)
}

pub(crate) fn ext_from_mime(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "application/pdf" => "pdf",
        "application/zip" | "application/x-zip-compressed" => "zip",
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "audio/mpeg" => "mp3",
        "text/plain" => "txt",
        "text/csv" => "csv",
        "application/json" => "json",
        "application/vnd.rar" | "application/x-rar-compressed" => "rar",
        "application/x-7z-compressed" => "7z",
        "application/gzip" => "gz",
        "application/x-tar" => "tar",
        "application/epub+zip" => "epub",
        "application/msword" => "doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "application/x-msdownload" | "application/vnd.microsoft.portable-executable" => "exe",
        "application/x-msi" => "msi",
        "application/vnd.android.package-archive" => "apk",
        _ => return None,
    })
}

// ---------- pictures ----------

/// Kinds of picture the window can show.
fn showable(mime: &str) -> bool {
    matches!(mime, "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/avif" | "image/bmp" | "image/svg+xml" | "image/x-icon" | "image/vnd.microsoft.icon")
}

async fn fetch_picture(url: &str, h: &HeaderMap, max: u64) -> Option<(String, Vec<u8>)> {
    let client = engine_http::client();
    let mut h = h.clone();
    h.insert(ACCEPT, HeaderValue::from_static("image/avif,image/webp,image/apng,image/*,*/*;q=0.8"));
    let resp = tokio::time::timeout(Duration::from_secs(30), client.get(url).headers(h).send()).await.ok()?.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_lowercase())
        .unwrap_or_default();
    if resp.content_length().map(|n| n > max).unwrap_or(false) {
        return None;
    }
    let bytes = tokio::time::timeout(Duration::from_secs(60), resp.bytes()).await.ok()?.ok()?;
    if bytes.len() as u64 > max || bytes.is_empty() {
        return None;
    }
    let mime = if showable(&mime) { mime } else { sniff(&bytes)?.to_string() };
    Some((mime, bytes.to_vec()))
}

fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if b.starts_with(b"\x89PNG") {
        Some("image/png")
    } else if b.starts_with(b"GIF8") {
        Some("image/gif")
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Width and height from a picture's first bytes (PNG, GIF, JPEG, WebP).
pub fn picture_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() > 24 && b.starts_with(b"\x89PNG") {
        return Some((u32::from_be_bytes(b[16..20].try_into().ok()?), u32::from_be_bytes(b[20..24].try_into().ok()?)));
    }
    if b.len() > 10 && b.starts_with(b"GIF8") {
        return Some((u16::from_le_bytes([b[6], b[7]]) as u32, u16::from_le_bytes([b[8], b[9]]) as u32));
    }
    if b.len() > 30 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        match &b[12..16] {
            b"VP8X" => {
                let w = 1 + (b[24] as u32 | (b[25] as u32) << 8 | (b[26] as u32) << 16);
                let h = 1 + (b[27] as u32 | (b[28] as u32) << 8 | (b[29] as u32) << 16);
                return Some((w, h));
            }
            b"VP8 " => {
                let w = u16::from_le_bytes([b[26], b[27]]) as u32 & 0x3fff;
                let h = u16::from_le_bytes([b[28], b[29]]) as u32 & 0x3fff;
                return Some((w, h));
            }
            b"VP8L" => {
                let bits = u32::from_le_bytes([b[21], b[22], b[23], b[24]]);
                return Some((1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)));
            }
            _ => return None,
        }
    }
    if b.len() > 4 && b[0] == 0xFF && b[1] == 0xD8 {
        let mut i = 2;
        while i + 9 < b.len() {
            if b[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = b[i + 1];
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) || marker == 0xFF {
                i += 1;
                continue;
            }
            let len = u16::from_be_bytes([b[i + 2], b[i + 3]]) as usize;
            // start-of-frame markers carry the size (not DHT C4, JPG C8, DAC CC)
            if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
                let h = u16::from_be_bytes([b[i + 5], b[i + 6]]) as u32;
                let w = u16::from_be_bytes([b[i + 7], b[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

pub fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64(bytes))
}

/// A picture for a picture or video: the page's own preview, else the picture itself (when it
/// isn't too big), else one frame of the video from ffmpeg.
async fn picture(id: &str, item: &GrabItem, ua: &str, cookies: &[Cookie], page: &str, pictures: &Semaphore, frames: &Semaphore) {
    // 1. the page's preview (a picture inside the link, or the video's poster)
    if !item.thumb.is_empty() && item.thumb != item.url {
        let got = {
            let _slot = pictures.acquire().await;
            if !alive(id) {
                return;
            }
            fetch_picture(&item.thumb, &headers(ua, cookies, page, &item.thumb), 4 * 1024 * 1024).await
        };
        if let Some((mime, bytes)) = got {
            set_picture(id, &item.id, data_url(&mime, &bytes), |_| {});
            // the preview is smaller than the picture, so its size isn't the picture's
            if item.kind == "image" && item.width == 0 && item.size > 0 && item.size <= MAX_PICTURE && item.state == "ready" {
                if let Some((w, h)) = remote_size(&item.url, &headers(ua, cookies, page, &item.url)).await {
                    update_item(id, &item.id, |i| {
                        i.width = w;
                        i.height = h;
                    });
                }
            }
            return;
        }
    }
    // 2. the picture itself
    if item.kind == "image" && item.state == "ready" && (item.size == 0 || item.size <= MAX_PICTURE) {
        let got = {
            let _slot = pictures.acquire().await;
            if !alive(id) {
                return;
            }
            fetch_picture(&item.url, &headers(ua, cookies, page, &item.url), MAX_PICTURE).await
        };
        if let Some((mime, bytes)) = got {
            let size = picture_size(&bytes);
            set_picture(id, &item.id, data_url(&mime, &bytes), |i| {
                if let Some((w, h)) = size {
                    if i.width == 0 {
                        i.width = w;
                        i.height = h;
                    }
                }
            });
            return;
        }
    }
    // 3. a frame of the video (and its length)
    if item.kind == "video" && item.state == "ready" {
        if let Some(dir) = core().tools.ffmpeg_dir() {
            let got = {
                let _slot = frames.acquire().await;
                if !alive(id) {
                    return;
                }
                frame(&dir, &item.url, ua, &cookies_for(cookies, &item.url), page).await
            };
            if let Some((jpeg, duration, size)) = got {
                set_picture(id, &item.id, data_url("image/jpeg", &jpeg), |i| {
                    if i.duration <= 0.0 {
                        i.duration = duration;
                    }
                    if i.width == 0 {
                        if let Some((w, h)) = size {
                            i.width = w;
                            i.height = h;
                        }
                    }
                });
                return;
            }
        }
    }
    update_item(id, &item.id, |i| i.picture_state = "none".into());
}

/// A picture's size in pixels from its first 64 KB.
async fn remote_size(url: &str, h: &HeaderMap) -> Option<(u32, u32)> {
    let resp = tokio::time::timeout(Duration::from_secs(20), engine_http::client().get(url).headers(h.clone()).header(reqwest::header::RANGE, "bytes=0-65535").send())
        .await
        .ok()?
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = tokio::time::timeout(Duration::from_secs(20), resp.bytes()).await.ok()?.ok()?;
    picture_size(&bytes[..bytes.len().min(65536)])
}

/// One frame from near the start of a video, 320 px wide, with the video's length and size.
async fn frame(dir: &std::path::Path, url: &str, ua: &str, cookies: &[Cookie], page: &str) -> Option<(Vec<u8>, f64, Option<(u32, u32)>)> {
    let exe = dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    let mut extra = String::new();
    if !page.is_empty() {
        extra.push_str(&format!("Referer: {page}\r\n"));
    }
    if !cookies.is_empty() {
        extra.push_str(&format!("Cookie: {}\r\n", cookies.iter().map(|c| format!("{}={}", c.name, c.value)).collect::<Vec<_>>().join("; ")));
    }
    let mut cmd = tokio::process::Command::new(exe);
    cmd.no_window();
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "info", "-user_agent", if ua.is_empty() { DEFAULT_UA } else { ua }]);
    if !extra.is_empty() {
        cmd.args(["-headers", &extra]);
    }
    cmd.args(["-ss", "2", "-i", url, "-frames:v", "1", "-vf", "scale=320:-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "pipe:1"]);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let child = cmd.spawn().ok()?;
    let out = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output()).await.ok()?.ok()?;
    let log = String::from_utf8_lossy(&out.stderr);
    let duration = parse_duration(&log).unwrap_or(0.0);
    let size = parse_video_size(&log);
    if out.stdout.len() < 100 || !out.stdout.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    Some((out.stdout, duration, size))
}

fn parse_duration(log: &str) -> Option<f64> {
    let i = log.find("Duration: ")?;
    let t = log[i + 10..].split(',').next()?.trim();
    let mut parts = t.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// "Stream #0:0…: Video: h264 …, 1920x1080 [SAR…" → (1920, 1080)
fn parse_video_size(log: &str) -> Option<(u32, u32)> {
    let line = log.lines().find(|l| l.contains("Stream #") && l.contains("Video:"))?;
    for word in line.split([',', ' ']) {
        if let Some((w, h)) = word.split_once('x') {
            if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                if w >= 16 && h >= 16 {
                    return Some((w, h));
                }
            }
        }
    }
    None
}

// ---------- downloading the picks ----------

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GrabDownload {
    pub items: Vec<String>,
    pub dir: String,
    pub at_once: u32,
}

fn format_for(ext: &str) -> String {
    match ext {
        "m3u8" => "HLS",
        "mpd" => "DASH",
        "mp4" | "m4v" => "MP4",
        "webm" => "WEBM",
        "mkv" => "MKV",
        "mov" => "MOV",
        "mp3" => "MP3",
        "m4a" | "aac" => "M4A",
        "ogg" | "opus" => "OGG",
        "flac" => "FLAC",
        "wav" => "WAV",
        _ => "OTHER",
    }
    .into()
}

/// Makes each name unique within the batch (case-insensitively, as Windows does), so two files
/// never share a name or a part file.
pub fn unique_names(names: &[String]) -> Vec<String> {
    let mut taken: HashSet<String> = HashSet::new();
    names
        .iter()
        .map(|n| {
            let (stem, ext) = match n.rfind('.') {
                Some(i) if i > 0 => (&n[..i], &n[i..]),
                _ => (n.as_str(), ""),
            };
            let mut candidate = n.clone();
            let mut k = 2;
            while !taken.insert(candidate.to_lowercase()) {
                candidate = format!("{stem} ({k}){ext}");
                k += 1;
            }
            candidate
        })
        .collect()
}

/// "Download N files": each picked file joins the line; the window's batch runs `at_once` at a time.
pub fn download(id: &str, req: GrabDownload) -> Result<usize, String> {
    let sess = get(id).ok_or("This list is gone. Grab the links again.")?;
    let picked: Vec<&GrabItem> = req.items.iter().filter_map(|pid| sess.items.iter().find(|i| &i.id == pid)).collect();
    if picked.is_empty() {
        return Err("Pick at least one file.".into());
    }
    let at_once = req.at_once.clamp(1, 16);
    let names = unique_names(&picked.iter().map(|i| if i.name.is_empty() { "download".to_string() } else { i.name.clone() }).collect::<Vec<_>>());
    // Downloads already waiting from this window run at the new pace too.
    for j in core().jobs.snapshot().iter().filter(|j| j.batch == id) {
        core().jobs.update(&j.id, |j| j.batch_limit = at_once);
    }
    let mut n = 0;
    for (item, name) in picked.iter().zip(names) {
        let ext = if item.ext.is_empty() { ext_of_name(&name) } else { item.ext.clone() };
        // A picture for the Downloads list, only when Spool already has a small one (a video's
        // frame, a small preview). Never a web address: the list would fetch it without the
        // site's cookies (refused by protected sites), and big pictures would bloat the saved list.
        let thumbnail = if item.picture.len() < 80_000 { item.picture.clone() } else { String::new() };
        let request = StartRequest {
            url: item.url.clone(),
            title: name.clone(),
            format: format_for(&ext),
            page_url: sess.page_url.clone(),
            mode: "video".into(),
            user_agent: sess.user_agent.clone(),
            cookies: cookies_for(&sess.cookies, &item.url),
            thumbnail,
            size: item.size,
            file_name: name,
            batch: id.to_string(),
            batch_limit: at_once,
            dir: req.dir.clone(),
            ext,
            ..Default::default()
        };
        if core::request(request).is_ok() {
            n += 1;
        }
    }
    core::pump(core());
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_unique_in_a_batch() {
        let names = vec!["a.pdf".to_string(), "A.pdf".to_string(), "a.pdf".to_string(), "b".to_string(), "b".to_string()];
        assert_eq!(unique_names(&names), vec!["a.pdf", "A (2).pdf", "a (3).pdf", "b", "b (2)"]);
    }

    #[test]
    fn base64_matches() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn cookies_go_only_to_their_site() {
        let c = |d: &str| Cookie { name: "n".into(), value: d.into(), domain: d.into(), ..Default::default() };
        let all = vec![c(".example.edu"), c("files.example.org"), c("other.com")];
        let got: Vec<String> = cookies_for(&all, "https://cs.example.edu/a.pdf").into_iter().map(|c| c.value).collect();
        assert_eq!(got, vec![".example.edu"]);
        let got: Vec<String> = cookies_for(&all, "https://files.example.org/x.zip").into_iter().map(|c| c.value).collect();
        assert_eq!(got, vec!["files.example.org"]);
        assert!(cookies_for(&all, "https://notother.com/").is_empty());
    }

    #[test]
    fn picture_sizes() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&1600u32.to_be_bytes());
        png.extend_from_slice(&900u32.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        assert_eq!(picture_size(&png), Some((1600, 900)));
        let gif = b"GIF89a\x40\x01\xf0\x00\0\0\0".to_vec();
        assert_eq!(picture_size(&gif), Some((320, 240)));
        // JPEG: SOI, APP0 (len 16), SOF0 with 3024 x 4032
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        jpg.extend_from_slice(&[0; 14]);
        jpg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08, 0x0B, 0xD0, 0x0F, 0xC0, 0x03, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(picture_size(&jpg), Some((4032, 3024)));
    }

    #[test]
    fn ffmpeg_log() {
        let log = "Input #0, mov,mp4\n  Duration: 01:12:04.50, start: 0.000000, bitrate: 1200 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 1000 kb/s";
        assert_eq!(parse_duration(log), Some(4324.5));
        assert_eq!(parse_video_size(log), Some((1920, 1080)));
    }

    #[test]
    fn kinds() {
        assert_eq!(kind_of_ext("pdf"), "document");
        assert_eq!(kind_of_ext("7z"), "archive");
        assert_eq!(kind_of_mime("image/png"), Some("image"));
        assert_eq!(kind_of_mime("text/html"), None);
        assert_eq!(format_for("m3u8"), "HLS");
        assert_eq!(format_for("pdf"), "OTHER");
    }

    #[test]
    fn a_version_at_the_end_of_a_name_is_not_its_type() {
        assert_eq!(super::ext_of_name("ubuntu-24.04"), "");
        assert_eq!(super::ext_of_name("release-2.10"), "");
        assert_eq!(super::ext_of_name("a.geojson"), "geojson");
        assert_eq!(super::ext_of_name("x.7Z"), "7z");
        assert_eq!(super::ext_of_name("disk.7z.001"), "001");
    }

    #[test]
    fn display_formats_fold_aliases_and_keep_unknown_extensions() {
        assert_eq!(format_of("jpeg"), "JPG");
        assert_eq!(format_of("JPG"), "JPG");
        assert_eq!(format_of("jpg"), "JPG");
        assert_eq!(format_of("tif"), "TIFF");
        assert_eq!(format_of("tiff"), "TIFF");
        assert_eq!(format_of("htm"), "HTML");
        assert_eq!(format_of("html"), "HTML");
        assert_eq!(format_of("mpg"), "MPEG");
        assert_eq!(format_of("mpeg"), "MPEG");
        assert_eq!(format_of("xyz"), "XYZ");
        assert_eq!(format_of("sh"), "SH");
        assert_eq!(format_of(""), "Unknown");
        assert_eq!(format_of("  "), "Unknown");
        assert_eq!(kind_of_ext("html"), "other");
    }

    #[test]
    fn old_payloads_without_format_deserialize_with_an_empty_format() {
        // What the extension sends: no `format` and no `id`; serde defaults fill both in.
        let parse = |url: &str, name: &str, ext: &str, kind: &str| {
            let json = format!(
                r#"{{"url":"{url}","name":"{name}","ext":"{ext}","kind":"{kind}","source":"link","text":"","thumb":"","width":0,"height":0,"duration":0,"partOfPage":false,"checkType":false}}"#
            );
            serde_json::from_str::<GrabItem>(&json).expect("an old payload should deserialize")
        };
        let sh = parse("https://example.com/run.sh", "run.sh", "sh", "program");
        assert_eq!(sh.format, "");
        assert_eq!(sh.ext, "sh");
        assert_eq!(sh.kind, "program");
        assert_eq!(sh.id, "");
        assert!(!sh.part_of_page);
        let html = parse("https://example.com/page.html", "page.html", "html", "other");
        assert_eq!(html.format, "");
        assert_eq!(html.ext, "html");
        assert_eq!(html.kind, "other");
    }
}
