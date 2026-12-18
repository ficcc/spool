//! Pure mapping helpers for the librqbit torrent engine: serialized stats → Job/DTOs,
//! folder/path/cache/proxy rules and duplicate lookup. No network or engine state here.

use crate::jobs::{Job, Status};
use crate::settings::Settings;
use crate::util::{clean_name, data_dir, format_bytes};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentDetails {
    pub files: Vec<TorrentFile>,
    pub peers: Vec<TorrentPeer>,
    pub trackers: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFile {
    /// The file's librqbit file index (padding files are hidden but keep their indices).
    pub index: usize,
    pub name: String,
    pub length: u64,
    pub done: u64,
    pub selected: bool,
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPeer {
    pub ip: String,
    pub port: u32,
    pub client: String,
    pub connection: String,
    pub state: String,
    pub downloaded: u64,
    pub uploaded: u64,
    /// ISO 3166-1 alpha-2 country code of the peer IP (filled by the engine; "" unknown).
    pub country: String,
}

/// SOCKS URL for librqbit, or None when torrents connect directly. HTTP(S) proxies are for web
/// downloads; a malformed socks URL is an error so torrents never silently go direct.
pub(crate) fn torrent_proxy(proxy: &str) -> Result<Option<String>, String> {
    let p = proxy.trim();
    if p.is_empty() {
        return Ok(None);
    }
    let lower = p.to_ascii_lowercase();
    if lower.starts_with("socks5://") || lower.starts_with("socks5h://") {
        let rest = p.split_once("://").map(|(_, r)| r).unwrap_or("");
        let host_port = rest.split('/').next().unwrap_or("");
        let host_port = host_port.rsplit('@').next().unwrap_or(host_port);
        let Some((host, port)) = host_port.rsplit_once(':') else { return Err(bad_socks()) };
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let Ok(port) = port.parse::<u16>() else { return Err(bad_socks()) };
        if host.is_empty() || host.chars().any(char::is_whitespace) || port == 0 {
            return Err(bad_socks());
        }
        if reqwest::Url::parse(p).is_err() {
            return Err(bad_socks());
        }
        return Ok(Some(p.to_string()));
    }
    Ok(None)
}

fn bad_socks() -> String {
    "The SOCKS proxy URL is not valid — use socks5://host:port.".to_string()
}

/// True when the URL starts with `scheme` (which includes its `:` or `://`), ignoring ASCII case.
pub(crate) fn has_scheme(url: &str, scheme: &str) -> bool {
    url.as_bytes().get(..scheme.len()).map(|p| p.eq_ignore_ascii_case(scheme.as_bytes())).unwrap_or(false)
}

/// Everything the librqbit `SessionOptions` get from `Settings` (no librqbit types here).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SessionPlan {
    pub proxy: Option<String>,
    pub upnp: bool,
    pub blocklist_url: Option<String>,
    pub max_peers: usize,
    pub listen_port: u16,
    pub download_bps: Option<u32>,
    pub upload_bps: Option<u32>,
}

pub(crate) fn torrent_session_plan(settings: &Settings) -> Result<SessionPlan, String> {
    let proxy = torrent_proxy(&settings.proxy)?;
    let blocklist = settings.torrent_blocklist_url.trim();
    Ok(SessionPlan {
        proxy,
        upnp: settings.torrent_upnp,
        blocklist_url: if blocklist.is_empty() { None } else { Some(blocklist.to_string()) },
        max_peers: settings.torrent_max_peers as usize,
        listen_port: settings.torrent_listen_port,
        download_bps: kbps_to_bps(settings.torrent_download_limit_kbps),
        upload_bps: kbps_to_bps(settings.torrent_upload_limit_kbps),
    })
}

fn kbps_to_bps(kbps: u32) -> Option<u32> {
    if kbps == 0 {
        None
    } else {
        Some(kbps.saturating_mul(1024))
    }
}

/// Session options that require rebuilding the session (rate limits are applied live).
pub(crate) fn same_session_options(a: &SessionPlan, b: &SessionPlan) -> bool {
    a.proxy == b.proxy
        && a.upnp == b.upnp
        && a.blocklist_url == b.blocklist_url
        && a.max_peers == b.max_peers
        && a.listen_port == b.listen_port
}

/// The torrent jobs currently running (the ones an engine rebuild pauses first).
pub(crate) fn running_torrent_ids(jobs: &[Job]) -> Vec<String> {
    jobs.iter().filter(|j| j.engine == "torrent" && j.is_running()).map(|j| j.id.clone()).collect()
}

/// A restored handle a paused job needs paused before it can run: a live handle, or an
/// initializing handle whose restored check was not already started paused.
pub(crate) fn restore_pause_needed(state: &str, initializing_paused: bool) -> bool {
    state == "live" || (state == "initializing" && !initializing_paused)
}

/// Set the upload base so `uploaded` (the job's cumulative total) continues from the previous
/// handle. `live_uploaded` is how many bytes the new handle has already counted.
pub(crate) fn rebase_uploaded(job: &mut Job, live_uploaded: u64) {
    job.torrent.uploaded_base = job.torrent.uploaded.saturating_sub(live_uploaded);
}

/// Check a requested file selection against the torrent's real file indices: every index must
/// exist, empty is refused, duplicates are dropped and the result is sorted.
pub(crate) fn normalize_selection(files: &[(usize, String, u64)], only: &[usize]) -> Result<Vec<usize>, String> {
    let mut out: Vec<usize> = Vec::new();
    for &i in only {
        if !files.iter().any(|(index, _, _)| *index == i) {
            return Err("That file is not in this torrent.".into());
        }
        if !out.contains(&i) {
            out.push(i);
        }
    }
    if out.is_empty() {
        return Err("Select at least one file.".into());
    }
    out.sort_unstable();
    Ok(out)
}

/// Files to delete for a torrent and the folders that may be removed when empty (deepest first).
/// Uses the same folder rule as the engine; never includes `job_dir` itself and skips hostile names.
pub(crate) fn torrent_delete_plan(
    job_dir: &Path,
    name: &str,
    files: &[(usize, String, u64)],
) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let names: Vec<String> = files.iter().map(|(_, n, _)| n.clone()).collect();
    let folder = torrent_folder(job_dir, name, files.len() >= 2);
    let paths = torrent_paths(&folder, &names);
    let mut dirs: Vec<PathBuf> = Vec::new();
    for path in &paths {
        let mut parent = path.parent();
        while let Some(dir) = parent {
            if dir == job_dir || !dir.starts_with(job_dir) {
                break;
            }
            if !dirs.contains(&dir.to_path_buf()) {
                dirs.push(dir.to_path_buf());
            }
            parent = dir.parent();
        }
    }
    dirs.sort_by(|a, b| b.components().count().cmp(&a.components().count()).then_with(|| a.cmp(b)));
    (paths, dirs)
}

/// Delete a torrent's files and the folders left empty; returns messages for files that failed.
/// Missing files are fine (they may never have been created); folders are removed only when empty.
pub(crate) fn delete_torrent_files(job_dir: &Path, name: &str, files: &[(usize, String, u64)]) -> Vec<String> {
    let (paths, dirs) = torrent_delete_plan(job_dir, name, files);
    let mut errors = Vec::new();
    for path in paths {
        if !path.starts_with(job_dir) {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => errors.push(format!("{}: {e}", path.display())),
        }
    }
    for dir in dirs {
        if !dir.starts_with(job_dir) || dir == job_dir {
            continue;
        }
        let _ = std::fs::remove_dir(&dir);
    }
    errors
}

/// True while a seeding poller should ignore a missing/paused handle: a session rebuild or a
/// deliberate reload ("Checking…") is in progress and the handle comes back.
pub(crate) fn seeding_gap_is_transient(reconfiguring: bool, phase: &str) -> bool {
    reconfiguring || phase == "Checking…"
}

/// The phase a reloaded torrent's watcher shows; None while the handle is still initializing
/// (or the job is running on its own). A handle in the error state is always "Failed".
pub(crate) fn reload_phase(status: &Status, seeding: bool, handle_state: &str) -> Option<&'static str> {
    if handle_state == "error" {
        return Some("Failed");
    }
    if handle_state == "initializing" {
        return None;
    }
    match (status, seeding) {
        (Status::Done, true) => Some("Seeding"),
        (Status::Done, false) => Some("Saved"),
        (Status::Paused, _) => Some("Paused"),
        (Status::Error, _) => Some("Failed"),
        _ => None,
    }
}

/// A finished download begins a fresh seeding period: override cleared, seed time zeroed.
pub(crate) fn begin_seed_period(job: &mut Job) {
    job.torrent.seed_override = false;
    job.torrent.seed_time_ms = 0;
}

/// What to do with a handle restored by librqbit's persistent session.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum RestoreAction {
    KeepSeeding(String),
    Pause(String),
    StopSeeding(String),
    Delete,
}

/// True when the seeding job has reached the global ratio or time limit (limits of 0 are off).
pub(crate) fn seed_limit_reached(ratio: f64, seed_time_ms: u64, settings: &Settings) -> bool {
    let by_ratio = settings.seed_ratio_limit > 0.0 && ratio >= settings.seed_ratio_limit;
    let limit_ms = settings.seed_time_limit_minutes as u64 * 60_000;
    let by_time = settings.seed_time_limit_minutes > 0 && seed_time_ms >= limit_ms;
    by_ratio || by_time
}

/// True when a seeding job should stop now: not overridden, and a ratio/time limit is reached.
pub(crate) fn seed_stop_due(job: &Job, settings: &Settings) -> bool {
    !job.torrent.seed_override && seed_limit_reached(job.torrent.ratio, job.torrent.seed_time_ms, settings)
}

/// Decide per restored info hash against `jobs.json` (the source of truth). Returns lower-case
/// hash → action, in restored order, duplicates dropped. Unknown/removed/cancelled/error/waiting
/// handles are deleted; finished seeds stay seeding unless the switch is on; paused jobs get a
/// paused handle that Resume reuses. (Plan 2 adds the seed-limit and override arms.)
pub(crate) fn restore_plan(jobs: &[Job], restored_hashes: &[String], settings: &Settings) -> Vec<(String, RestoreAction)> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in restored_hashes {
        let hash = raw.trim().to_ascii_lowercase();
        if hash.is_empty() || !seen.insert(hash.clone()) {
            continue;
        }
        let job = jobs.iter().find(|j| {
            j.engine == "torrent" && !j.torrent.gid.is_empty() && j.torrent.gid.eq_ignore_ascii_case(&hash) && j.status != Status::Cancelled
        });
        let action = match job {
            None => RestoreAction::Delete,
            Some(j) => match j.status {
                Status::Done if j.torrent.seeding => {
                    if settings.stop_seeding_after_download || seed_stop_due(j, settings) {
                        RestoreAction::StopSeeding(j.id.clone())
                    } else {
                        RestoreAction::KeepSeeding(j.id.clone())
                    }
                }
                Status::Done => RestoreAction::Delete,
                Status::Paused => RestoreAction::Pause(j.id.clone()),
                _ => RestoreAction::Delete,
            },
        };
        out.push((hash, action));
    }
    out
}

/// Where a torrent's files go: the download folder itself for a single-file torrent, or a
/// clean sub-folder named after the torrent for a multi-file one.
pub(crate) fn torrent_folder(dir: &Path, name: &str, multi: bool) -> PathBuf {
    if multi {
        dir.join(clean_name(name))
    } else {
        dir.to_path_buf()
    }
}

/// Completed paths from a torrent folder and the metadata's relative file names. Names with
/// anything but normal path components are skipped, so nothing can escape the folder.
pub(crate) fn torrent_paths(dir: &Path, names: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for name in names {
        let rel = Path::new(name);
        let mut components = rel.components();
        let first = components.next();
        if first.is_none() {
            continue;
        }
        let mut ok = matches!(first, Some(Component::Normal(_)));
        for c in components {
            if !matches!(c, Component::Normal(_)) {
                ok = false;
                break;
            }
        }
        if ok {
            out.push(dir.join(rel));
        }
    }
    out
}

/// The cached `.torrent` path for a 40-char info hash; None for anything else (old gids, junk).
pub(crate) fn torrent_cache_path(gid: &str) -> Option<PathBuf> {
    let gid = gid.trim().to_ascii_lowercase();
    if gid.len() != 40 || !gid.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some(data_dir().join("torrents").join(format!("{gid}.torrent")))
}

pub(crate) fn stats_state(stats: &Value) -> &str {
    stats.get("state").and_then(Value::as_str).unwrap_or("")
}

pub(crate) fn stats_error(stats: &Value) -> String {
    stats.get("error").and_then(Value::as_str).unwrap_or("").to_string()
}

pub(crate) fn stats_finished(stats: &Value) -> bool {
    stats.get("finished").and_then(Value::as_bool).unwrap_or(false)
}

fn speed_bytes(stats: &Value, key: &str) -> f64 {
    stats
        .get("live")
        .and_then(|l| l.get(key))
        .and_then(|s| s.get("mbps"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        * 1024.0
        * 1024.0
}

fn peer_totals(stats: &Value) -> (u32, u32) {
    let peers = stats.get("live").and_then(|l| l.get("snapshot")).and_then(|s| s.get("peer_stats"));
    let live = peers.and_then(|p| p.get("live")).and_then(Value::as_u64).unwrap_or(0) as u32;
    let seeders = peers.and_then(|p| p.get("live_seeders")).and_then(Value::as_u64).unwrap_or(0) as u32;
    (live, seeders)
}

/// Copies the live torrent numbers from librqbit's serialized `TorrentStats` into the job.
pub(crate) fn apply_stats(job: &mut Job, stats: &Value) {
    let total = stats.get("total_bytes").and_then(Value::as_u64).unwrap_or(0);
    let done = stats.get("progress_bytes").and_then(Value::as_u64).unwrap_or(0);
    let live_up = stats.get("uploaded_bytes").and_then(Value::as_u64).unwrap_or(0);
    let total_up = job.torrent.uploaded_base.saturating_add(live_up);
    let speed = speed_bytes(stats, "download_speed");
    let up_speed = speed_bytes(stats, "upload_speed");
    let (peers, seeders) = peer_totals(stats);
    job.downloaded = done;
    job.size = total;
    job.speed = speed;
    job.torrent.uploaded = total_up;
    job.torrent.upload_speed = up_speed;
    job.torrent.ratio = if done > 0 { total_up as f64 / done as f64 } else { 0.0 };
    job.torrent.peers = peers;
    job.torrent.seeders = seeders;
    job.detail = if total > 0 {
        format!("{} of {} • {}/s", format_bytes(done as f64), format_bytes(total as f64), format_bytes(speed))
    } else {
        format!("{} • {}/s", format_bytes(done as f64), format_bytes(speed))
    };
}

/// Seeding update: upload numbers only, never a download speed.
pub(crate) fn apply_seed_stats(job: &mut Job, stats: &Value) {
    let done = stats.get("progress_bytes").and_then(Value::as_u64).unwrap_or(0);
    let live_up = stats.get("uploaded_bytes").and_then(Value::as_u64).unwrap_or(0);
    let total_up = job.torrent.uploaded_base.saturating_add(live_up);
    let (peers, seeders) = peer_totals(stats);
    job.speed = 0.0;
    job.torrent.uploaded = total_up;
    job.torrent.upload_speed = speed_bytes(stats, "upload_speed");
    job.torrent.ratio = if done > 0 { total_up as f64 / done as f64 } else { 0.0 };
    job.torrent.peers = peers;
    job.torrent.seeders = seeders;
    job.detail.clear();
}

/// Peer rows from librqbit's serialized peer snapshot (`{ "peers": { "ip:port": {...} } }`).
pub(crate) fn peers_from_json(snapshot: &Value) -> Vec<TorrentPeer> {
    let Some(peers) = snapshot.get("peers").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (addr, p) in peers {
        let Some((ip, port)) = addr.rsplit_once(':') else { continue };
        let Ok(port) = port.parse::<u32>() else { continue };
        let counters = p.get("counters");
        out.push(TorrentPeer {
            ip: ip.trim_matches(|c| c == '[' || c == ']').to_string(),
            port,
            client: p.get("client_name").and_then(Value::as_str).unwrap_or("").to_string(),
            connection: p.get("conn_kind").and_then(Value::as_str).unwrap_or("").to_string(),
            state: p.get("state").and_then(Value::as_str).unwrap_or("").to_string(),
            downloaded: counters.and_then(|c| c.get("fetched_bytes")).and_then(Value::as_u64).unwrap_or(0),
            uploaded: counters.and_then(|c| c.get("uploaded_bytes")).and_then(Value::as_u64).unwrap_or(0),
            country: String::new(),
        });
    }
    out.sort_by(|a, b| a.ip.cmp(&b.ip).then(a.port.cmp(&b.port)));
    out
}

/// Files, peers and trackers of a torrent for the detail panel.
pub(crate) fn details_from(
    stats: &Value,
    files: &[(usize, String, u64)],
    peers_snapshot: &Value,
    trackers: &[String],
    only_files: Option<&[usize]>,
) -> TorrentDetails {
    let progress: Vec<u64> = stats
        .get("file_progress")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| v.as_u64().unwrap_or(0)).collect())
        .unwrap_or_default();
    let files = files
        .iter()
        .map(|(index, name, length)| TorrentFile {
            index: *index,
            name: name.clone(),
            length: *length,
            done: progress.get(*index).copied().unwrap_or(0).min(*length),
            selected: only_files.map_or(true, |s| s.contains(index)),
        })
        .collect();
    TorrentDetails { files, peers: peers_from_json(peers_snapshot), trackers: trackers.to_vec() }
}

/// The id of another torrent job with the same info hash (Cancelled ones and this job excluded).
pub(crate) fn find_duplicate_job(jobs: &[Job], info_hash: &str, current_id: &str) -> Option<String> {
    let hash = info_hash.trim();
    if hash.is_empty() {
        return None;
    }
    jobs.iter()
        .find(|j| {
            j.engine == "torrent"
                && j.id != current_id
                && j.status != Status::Cancelled
                && ((!j.torrent.info_hash.is_empty() && j.torrent.info_hash.eq_ignore_ascii_case(hash))
                    || (!j.torrent.gid.is_empty() && j.torrent.gid.eq_ignore_ascii_case(hash)))
        })
        .map(|j| j.id.clone())
}

pub(crate) fn phase_after_finish(seeding: bool) -> &'static str {
    if seeding {
        "Seeding"
    } else {
        "Saved"
    }
}

/// What the seeding poller should do for a librqbit stats state.
pub(crate) enum SeedTick {
    Update,
    Wait,
    Stop,
}

pub(crate) fn seed_tick(state: &str) -> SeedTick {
    match state {
        "live" => SeedTick::Update,
        "initializing" => SeedTick::Wait,
        _ => SeedTick::Stop,
    }
}

/// True when the folder holds every relative file name (and there is at least one).
pub(crate) fn torrent_files_present(dir: &Path, names: &[String]) -> bool {
    let paths = torrent_paths(dir, names);
    !paths.is_empty() && paths.iter().all(|p| p.is_file())
}

/// One tracker line is usable when it parses as an http, https or udp URL with a host.
pub(crate) fn tracker_is_valid(line: &str) -> bool {
    let line = line.trim();
    if line.chars().any(char::is_whitespace) {
        return false;
    }
    if !(has_scheme(line, "http://") || has_scheme(line, "https://") || has_scheme(line, "udp://")) {
        return false;
    }
    match reqwest::Url::parse(line) {
        Ok(u) => u.host_str().map(|h| !h.is_empty()).unwrap_or(false),
        Err(_) => false,
    }
}

/// Trim, validate and de-duplicate the editor's lines, keeping their order.
pub(crate) fn normalize_trackers(lines: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for raw in lines {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if !tracker_is_valid(line) {
            return Err(format!("Not a tracker address: {line}"));
        }
        if !out.iter().any(|t| t == line) {
            out.push(line.to_string());
        }
    }
    Ok(out)
}

fn put_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(bytes.len().to_string().as_bytes());
    out.push(b':');
    out.extend_from_slice(bytes);
}

fn bytes_value(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    put_bytes(&mut out, bytes);
    out
}

/// Rewrite the top-level `announce` (first tracker) and `announce-list` keys of a `.torrent`,
/// keeping every other top-level value — including the whole `info` dict — byte-for-byte, so
/// the info hash never changes. An empty list removes both keys.
pub(crate) fn with_trackers(bytes: &[u8], trackers: &[String]) -> anyhow::Result<Vec<u8>> {
    fn bad(msg: &str) -> anyhow::Error {
        anyhow::anyhow!("not a valid .torrent: {msg}")
    }
    fn skip(b: &[u8], i: usize, depth: usize) -> anyhow::Result<usize> {
        if depth > 64 {
            return Err(bad("nesting too deep"));
        }
        match *b.get(i).ok_or_else(|| bad("short value"))? {
            b'i' => {
                let mut p = i + 1;
                while p < b.len() && b[p] != b'e' {
                    p += 1;
                }
                if p >= b.len() {
                    return Err(bad("unterminated number"));
                }
                Ok(p + 1)
            }
            b'l' => {
                let mut p = i + 1;
                while *b.get(p).ok_or_else(|| bad("unterminated list"))? != b'e' {
                    p = skip(b, p, depth + 1)?;
                }
                Ok(p + 1)
            }
            b'd' => {
                let mut p = i + 1;
                while *b.get(p).ok_or_else(|| bad("unterminated dictionary"))? != b'e' {
                    p = skip(b, p, depth + 1)?;
                    p = skip(b, p, depth + 1)?;
                }
                Ok(p + 1)
            }
            b'0'..=b'9' => {
                let mut p = i;
                while p < b.len() && b[p].is_ascii_digit() {
                    p += 1;
                }
                if b.get(p) != Some(&b':') {
                    return Err(bad("bad string length"));
                }
                let len: usize = std::str::from_utf8(&b[i..p]).map_err(|_| bad("bad string length"))?.parse().map_err(|_| bad("bad string length"))?;
                let end = (p + 1).checked_add(len).ok_or_else(|| bad("string too long"))?;
                if end > b.len() {
                    return Err(bad("string past the end"));
                }
                Ok(end)
            }
            _ => Err(bad("unknown value")),
        }
    }
    if bytes.first() != Some(&b'd') {
        return Err(bad("not a dictionary"));
    }
    let mut p = 1usize;
    let mut kept: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let mut has_info = false;
    while *bytes.get(p).ok_or_else(|| bad("unterminated dictionary"))? != b'e' {
        let key_end = skip(bytes, p, 0)?;
        let colon = bytes[p..key_end].iter().position(|&c| c == b':').ok_or_else(|| bad("bad key"))? + p;
        if !bytes[p].is_ascii_digit() {
            return Err(bad("non-string key"));
        }
        let key = bytes[colon + 1..key_end].to_vec();
        let value_start = key_end;
        let value_end = skip(bytes, value_start, 0)?;
        if key == b"info" {
            has_info = true;
        }
        if key != b"announce" && key != b"announce-list" {
            kept.push((key, bytes[value_start..value_end].to_vec()));
        }
        p = value_end;
    }
    if p + 1 != bytes.len() {
        return Err(bad("trailing bytes"));
    }
    if !has_info {
        return Err(bad("missing info"));
    }
    if let Some(first) = trackers.first() {
        kept.push((b"announce".to_vec(), bytes_value(first.as_bytes())));
        let mut list = vec![b'l'];
        for t in trackers {
            list.push(b'l');
            put_bytes(&mut list, t.as_bytes());
            list.push(b'e');
        }
        list.push(b'e');
        kept.push((b"announce-list".to_vec(), list));
    }
    kept.sort_by(|a, b| a.0.cmp(&b.0));
    let mut out = vec![b'd'];
    for (key, value) in kept {
        put_bytes(&mut out, &key);
        out.extend_from_slice(&value);
    }
    out.push(b'e');
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{Job, Status};
    use serde_json::json;
    use std::path::Path;

    const HASH: &str = "5b1e0d988fc7a0c9e99bd852071681a59974b39f";

    fn live_stats() -> serde_json::Value {
        json!({
            "state": "live",
            "file_progress": [100, 700],
            "error": null,
            "progress_bytes": 2000000u64,
            "uploaded_bytes": 500000u64,
            "total_bytes": 10000000u64,
            "finished": false,
            "live": {
                "download_speed": { "mbps": 2.5 },
                "upload_speed": { "mbps": 0.25 },
                "snapshot": { "peer_stats": { "live": 7u32, "live_seeders": 2u32 } }
            }
        })
    }

    #[test]
    fn torrent_proxy_takes_only_a_well_formed_socks5_url() {
        assert_eq!(torrent_proxy("socks5://127.0.0.1:1080"), Ok(Some("socks5://127.0.0.1:1080".into())));
        assert_eq!(torrent_proxy("  SOCKS5H://proxy:9050 "), Ok(Some("SOCKS5H://proxy:9050".into())));
        assert_eq!(torrent_proxy("socks5://user:pass@127.0.0.1:9050"), Ok(Some("socks5://user:pass@127.0.0.1:9050".into())));
        assert_eq!(torrent_proxy(""), Ok(None));
        assert_eq!(torrent_proxy("http://127.0.0.1:8080"), Ok(None));
        assert_eq!(torrent_proxy("https://proxy:3128"), Ok(None));
        assert_eq!(torrent_proxy("127.0.0.1:1080"), Ok(None));
        assert!(torrent_proxy("socks5://127.0.0.1").is_err());
        assert!(torrent_proxy("socks5://:9050").is_err());
        assert!(torrent_proxy("socks5://127.0.0.1:notaport").is_err());
        assert!(torrent_proxy("socks5h://host:0").is_err());
        assert!(torrent_proxy("socks5://[::1:1080").is_err());
    }

    #[test]
    fn schemes_are_matched_without_case() {
        assert!(has_scheme("magnet:?xt=urn:btih:abc", "magnet:"));
        assert!(has_scheme("MAGNET:?xt=urn:btih:abc", "magnet:"));
        assert!(has_scheme("HTTPS://example.com/a.torrent", "https://"));
        assert!(has_scheme("http://example.com", "http://"));
        assert!(!has_scheme("https://example.com", "http://"));
        assert!(!has_scheme("", "magnet:"));
        assert!(!has_scheme("mag", "magnet:"));
    }

    #[test]
    fn torrent_folder_keeps_names_inside_the_download_folder() {
        let dir = Path::new("C:/dl");
        assert_eq!(torrent_folder(dir, "ubuntu.iso", false), dir.to_path_buf());
        assert_eq!(torrent_folder(dir, "My Torrent", true), dir.join("My Torrent"));
        assert_eq!(torrent_folder(dir, "../../evil", true), dir.join("evil"));
        assert_eq!(torrent_folder(dir, "", true), dir.join("download"));
        assert_eq!(torrent_folder(dir, "CON", true), dir.join("download"));
    }

    #[test]
    fn torrent_paths_skip_escapes() {
        let dir = Path::new("C:/dl/My Torrent");
        assert_eq!(
            torrent_paths(dir, &["a.iso".into(), "sub/b.txt".into(), "../evil".into(), "/abs/evil".into()]),
            vec![dir.join("a.iso"), dir.join("sub").join("b.txt")]
        );
    }

    #[test]
    fn torrent_cache_path_uses_only_info_hashes() {
        let p = torrent_cache_path(HASH).unwrap();
        assert!(p.ends_with("torrents/5b1e0d988fc7a0c9e99bd852071681a59974b39f.torrent"), "{p:?}");
        let upper = torrent_cache_path(&HASH.to_uppercase()).unwrap();
        assert!(upper.ends_with("torrents/5b1e0d988fc7a0c9e99bd852071681a59974b39f.torrent"), "{upper:?}");
        assert_eq!(torrent_cache_path("../evil"), None);
        assert_eq!(torrent_cache_path("abc123"), None);
        assert_eq!(torrent_cache_path(""), None);
    }

    #[test]
    fn apply_stats_fills_the_live_numbers() {
        let mut job = Job::default();
        apply_stats(&mut job, &live_stats());
        assert_eq!(job.downloaded, 2_000_000);
        assert_eq!(job.size, 10_000_000);
        assert_eq!(job.speed, 2.5 * 1024.0 * 1024.0);
        assert_eq!(job.torrent.uploaded, 500_000);
        assert_eq!(job.torrent.upload_speed, 0.25 * 1024.0 * 1024.0);
        assert_eq!(job.torrent.ratio, 0.25);
        assert_eq!(job.torrent.seeders, 2);
        assert_eq!(job.torrent.peers, 7);
    }

    #[test]
    fn apply_stats_handles_no_live_or_zero_progress() {
        let mut job = Job::default();
        apply_stats(&mut job, &json!({ "state": "paused", "progress_bytes": 0, "uploaded_bytes": 100, "total_bytes": 0, "live": null }));
        assert_eq!(job.downloaded, 0);
        assert_eq!(job.size, 0);
        assert_eq!(job.speed, 0.0);
        assert_eq!(job.torrent.ratio, 0.0);
        assert_eq!(job.torrent.peers, 0);
        assert_eq!(job.torrent.seeders, 0);
    }

    #[test]
    fn apply_seed_stats_updates_upload_and_leaves_download_zero() {
        let mut job = Job::default();
        job.speed = 123.0;
        let mut stats = live_stats();
        stats["finished"] = json!(true);
        apply_seed_stats(&mut job, &stats);
        assert_eq!(job.speed, 0.0);
        assert_eq!(job.torrent.uploaded, 500_000);
        assert_eq!(job.torrent.upload_speed, 0.25 * 1024.0 * 1024.0);
        assert_eq!(job.torrent.ratio, 0.25);
        assert_eq!(job.torrent.seeders, 2);
        assert_eq!(job.torrent.peers, 7);
    }

    #[test]
    fn stats_helpers_read_state_error_and_finished() {
        assert_eq!(stats_state(&live_stats()), "live");
        assert!(stats_finished(&json!({ "finished": true })));
        assert!(!stats_finished(&live_stats()));
        assert_eq!(stats_error(&json!({ "state": "error", "error": "boom" })), "boom");
        assert_eq!(stats_error(&live_stats()), "");
    }

    #[test]
    fn peers_from_json_maps_and_sorts_the_peer_rows() {
        let snap = json!({
            "peers": {
                "5.6.7.8:6881": {
                    "client_name": "qBittorrent/5.2.3", "conn_kind": "tcp", "state": "live",
                    "counters": { "fetched_bytes": 17317888u64, "uploaded_bytes": 123u64 }
                },
                "1.2.3.4:55555": {
                    "client_name": null, "conn_kind": "utp", "state": "live",
                    "counters": { "fetched_bytes": 16384u64, "uploaded_bytes": 0u64 }
                }
            }
        });
        let rows = peers_from_json(&snap);
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0],
        TorrentPeer { ip: "1.2.3.4".into(), port: 55555, client: String::new(), connection: "utp".into(), state: "live".into(), downloaded: 16384, uploaded: 0, country: String::new() }
        );
        assert_eq!(rows[1].client, "qBittorrent/5.2.3");
        assert_eq!(rows[1].downloaded, 17317888);
    }

    #[test]
    fn details_from_offers_files_peers_and_trackers() {
        let d = details_from(
            &live_stats(),
            &[(0usize, "a.txt".into(), 100), (1usize, "sub/b.txt".into(), 1000)],
            &json!({ "peers": {} }),
            &["udp://t:80".into()],
            None,
        );
        assert_eq!(d.files.len(), 2);
        assert_eq!(d.files[0], TorrentFile { index: 0, name: "a.txt".into(), length: 100, done: 100, selected: true });
        assert_eq!(d.files[1].done, 700);
        assert_eq!(d.peers.len(), 0);
        assert_eq!(d.trackers, vec!["udp://t:80".to_string()]);
    }

    #[test]
    fn files_keep_librqbit_indices_and_selection() {
        let stats = serde_json::json!({ "state": "live", "file_progress": [10, 20, 30] });
        let files = vec![(0usize, "a.txt".to_string(), 100u64), (2usize, "c.txt".to_string(), 50u64)];
        let none = serde_json::json!({});
        let d = details_from(&stats, &files, &none, &[], Some(&[2]));
        assert_eq!(d.files.len(), 2);
        assert_eq!(d.files[0].index, 0);
        assert_eq!(d.files[0].done, 10);
        assert!(!d.files[0].selected);
        assert_eq!(d.files[1].index, 2);
        assert_eq!(d.files[1].done, 30);
        assert!(d.files[1].selected);
        let all = details_from(&stats, &files, &none, &[], None);
        assert!(all.files.iter().all(|f| f.selected));
    }

    #[test]
    fn find_duplicate_job_skips_self_and_cancelled() {
        let mut active = Job::default();
        active.id = "active".into();
        active.engine = "torrent".into();
        active.status = Status::Downloading;
        active.torrent.info_hash = HASH.into();
        let mut cancelled = active.clone();
        cancelled.id = "cancelled".into();
        cancelled.status = Status::Cancelled;
        let mut plain = Job::default();
        plain.id = "plain".into();
        plain.engine = "http".into();
        let jobs = vec![cancelled, active, plain];
        assert_eq!(find_duplicate_job(&jobs, &HASH.to_uppercase(), "self").as_deref(), Some("active"));
        assert_eq!(find_duplicate_job(&jobs, HASH, "active"), None);
        assert_eq!(find_duplicate_job(&jobs, "", "self"), None);
    }

    #[test]
    fn phase_after_finish_names_seeding_or_saved() {
        assert_eq!(phase_after_finish(true), "Seeding");
        assert_eq!(phase_after_finish(false), "Saved");
    }

    #[test]
    fn seed_tick_waits_for_initializing_torrents() {
        assert!(matches!(seed_tick("live"), SeedTick::Update));
        assert!(matches!(seed_tick("initializing"), SeedTick::Wait));
        assert!(matches!(seed_tick("paused"), SeedTick::Stop));
        assert!(matches!(seed_tick("error"), SeedTick::Stop));
        assert!(matches!(seed_tick(""), SeedTick::Stop));
    }

    #[test]
    fn torrent_files_present_checks_every_path() {
        let dir = std::env::temp_dir().join(format!("spool-files-present-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), b"a").unwrap();
        std::fs::write(dir.join("sub/b.txt"), b"b").unwrap();
        assert!(torrent_files_present(&dir, &["a.txt".to_string(), "sub/b.txt".to_string()]));
        assert!(!torrent_files_present(&dir, &["a.txt".to_string(), "missing.txt".to_string()]));
        assert!(!torrent_files_present(&dir, &[]));
        assert!(!torrent_files_present(&dir, &["../a.txt".to_string()]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn torrent_job(id: &str, hash: &str, status: Status, seeding: bool) -> Job {
        let mut job = Job::default();
        job.id = id.into();
        job.engine = "torrent".into();
        job.status = status;
        job.torrent.gid = hash.into();
        job.torrent.info_hash = hash.into();
        job.torrent.seeding = seeding;
        job
    }

    #[test]
    fn session_plan_reads_the_torrent_settings() {
        let settings = Settings {
            proxy: " socks5h://127.0.0.1:9050 ".into(),
            torrent_upnp: true,
            torrent_max_peers: 300,
            torrent_listen_port: 7000,
            torrent_blocklist_url: " https://b.test/block.gz ".into(),
            torrent_download_limit_kbps: 300,
            torrent_upload_limit_kbps: 0,
            ..Default::default()
        };
        let plan = torrent_session_plan(&settings).unwrap();
        assert_eq!(plan.proxy.as_deref(), Some("socks5h://127.0.0.1:9050"));
        assert!(plan.upnp);
        assert_eq!((plan.max_peers, plan.listen_port), (300, 7000));
        assert_eq!(plan.blocklist_url.as_deref(), Some("https://b.test/block.gz"));
        assert_eq!(plan.download_bps, Some(300 * 1024));
        assert_eq!(plan.upload_bps, None);
        let empty = torrent_session_plan(&Settings::default()).unwrap();
        assert_eq!(empty.proxy, None);
        assert!(empty.upnp);
        assert_eq!((empty.max_peers, empty.listen_port), (128, 6881));
        assert_eq!(empty.blocklist_url, None);
    }

    #[test]
    fn session_plan_rejects_a_broken_socks_proxy() {
        let settings = Settings { proxy: "socks5://127.0.0.1".into(), ..Default::default() };
        assert!(torrent_session_plan(&settings).is_err());
    }

    #[test]
    fn session_option_comparison_ignores_rate_limits() {
        let a = SessionPlan {
            proxy: Some("socks5://p:1".into()),
            upnp: false,
            blocklist_url: None,
            max_peers: 128,
            listen_port: 6881,
            download_bps: None,
            upload_bps: None,
        };
        let mut b = a.clone();
        b.download_bps = Some(1024);
        assert!(same_session_options(&a, &b));
        b.upnp = true;
        assert!(!same_session_options(&a, &b));
        let mut c = a.clone();
        c.proxy = None;
        assert!(!same_session_options(&a, &c));
        let mut d = a.clone();
        d.blocklist_url = Some("https://b.test/l".into());
        assert!(!same_session_options(&a, &d));
        let mut e = a.clone();
        e.max_peers = 200;
        assert!(!same_session_options(&a, &e));
        let mut f = a.clone();
        f.listen_port = 7000;
        assert!(!same_session_options(&a, &f));
    }

    #[test]
    fn restore_plan_keeps_seeding_and_pauses_paused_jobs() {
        let settings = Settings::default();
        let jobs = vec![
            torrent_job("seed", "aa11", Status::Done, true),
            torrent_job("paused", "bb22", Status::Paused, false),
        ];
        let expected = vec![
            ("aa11".to_string(), RestoreAction::KeepSeeding("seed".into())),
            ("bb22".to_string(), RestoreAction::Pause("paused".into())),
        ];
        assert_eq!(restore_plan(&jobs, &["AA11".into(), "bb22".into()], &settings), expected);
    }

    #[test]
    fn restore_plan_stops_seeds_when_the_switch_is_on() {
        let settings = Settings { stop_seeding_after_download: true, ..Default::default() };
        let jobs = vec![torrent_job("seed", "aa11", Status::Done, true)];
        assert_eq!(restore_plan(&jobs, &["aa11".into()], &settings), vec![
            ("aa11".to_string(), RestoreAction::StopSeeding("seed".into())),
        ]);
    }

    #[test]
    fn restore_plan_deletes_unknown_and_unwanted_handles() {
        let settings = Settings::default();
        let jobs = vec![
            torrent_job("saved", "cc33", Status::Done, false),
            torrent_job("failed", "dd44", Status::Error, false),
            torrent_job("cancelled", "ee55", Status::Cancelled, false),
        ];
        let restored = ["cc33", "dd44", "ee55", "ff66", "cc33"];
        let restored: Vec<String> = restored.iter().map(|s| s.to_string()).collect();
        let expected = vec![
            ("cc33".to_string(), RestoreAction::Delete),
            ("dd44".to_string(), RestoreAction::Delete),
            ("ee55".to_string(), RestoreAction::Delete),
            ("ff66".to_string(), RestoreAction::Delete),
        ];
        assert_eq!(restore_plan(&jobs, &restored, &settings), expected);
    }

    #[test]
    fn running_torrent_jobs_are_the_ones_a_rebuild_pauses() {
        let mut http = Job::default();
        http.id = "http".into();
        http.engine = "http".into();
        http.status = Status::Downloading;
        let running = torrent_job("t1", "aa11", Status::Downloading, false);
        let paused = torrent_job("t2", "bb22", Status::Paused, false);
        let seeding = torrent_job("t3", "cc33", Status::Done, true);
        assert_eq!(running_torrent_ids(&[running, paused, seeding, http]), vec!["t1".to_string()]);
    }

    #[test]
    fn restoring_a_paused_job_pauses_live_or_unpaused_initializing_handles() {
        assert!(restore_pause_needed("live", false));
        assert!(restore_pause_needed("initializing", false));
        assert!(!restore_pause_needed("initializing", true));
        assert!(!restore_pause_needed("paused", false));
        assert!(!restore_pause_needed("error", false));
    }

    #[test]
    fn seed_limits_check_ratio_and_time() {
        let both = Settings { seed_ratio_limit: 2.0, seed_time_limit_minutes: 10, ..Default::default() };
        assert!(!seed_limit_reached(1.99, 0, &both));
        assert!(seed_limit_reached(2.0, 0, &both));
        assert!(seed_limit_reached(0.1, 600_000, &both));
        assert!(!seed_limit_reached(0.1, 599_999, &both));
        let off = Settings::default();
        assert!(!seed_limit_reached(99.0, 1_000_000_000, &off));
        let time_only = Settings { seed_time_limit_minutes: 1, ..Default::default() };
        assert!(seed_limit_reached(0.0, 60_000, &time_only));
        let ratio_only = Settings { seed_ratio_limit: 1.0, ..Default::default() };
        assert!(seed_limit_reached(1.0, 0, &ratio_only));
    }

    #[test]
    fn seed_stop_due_ignores_override() {
        let settings = Settings { seed_ratio_limit: 1.0, ..Default::default() };
        let mut job = torrent_job("over", "aa11", Status::Done, true);
        job.torrent.ratio = 1.5;
        assert!(seed_stop_due(&job, &settings));
        job.torrent.seed_override = true;
        assert!(!seed_stop_due(&job, &settings));
    }

    #[test]
    fn restore_plan_stops_seeds_at_limits_unless_overridden() {
        let limits = Settings { seed_ratio_limit: 1.0, seed_time_limit_minutes: 5, ..Default::default() };
        let mut over = torrent_job("over", "aa11", Status::Done, true);
        over.torrent.ratio = 1.5;
        let mut overridden = torrent_job("override", "bb22", Status::Done, true);
        overridden.torrent.ratio = 1.5;
        overridden.torrent.seed_override = true;
        let mut timed = torrent_job("timed", "cc33", Status::Done, true);
        timed.torrent.seed_time_ms = 300_000;
        let plan = restore_plan(&[over, overridden, timed], &["aa11".into(), "bb22".into(), "cc33".into()], &limits);
        assert_eq!(plan, vec![
            ("aa11".to_string(), RestoreAction::StopSeeding("over".into())),
            ("bb22".to_string(), RestoreAction::KeepSeeding("override".into())),
            ("cc33".to_string(), RestoreAction::StopSeeding("timed".into())),
        ]);
        let switch = Settings { stop_seeding_after_download: true, ..Default::default() };
        let mut overridden = torrent_job("override", "bb22", Status::Done, true);
        overridden.torrent.seed_override = true;
        assert_eq!(restore_plan(&[overridden], &["bb22".into()], &switch), vec![
            ("bb22".to_string(), RestoreAction::StopSeeding("override".into())),
        ]);
    }

    #[test]
    fn upload_totals_and_ratio_carry_across_handles() {
        let mut job = torrent_job("seed", "aa11", Status::Done, true);
        job.torrent.uploaded = 500;
        rebase_uploaded(&mut job, 0);
        let stats = serde_json::json!({
            "state": "live", "progress_bytes": 1000, "uploaded_bytes": 100, "total_bytes": 1000, "finished": true
        });
        apply_seed_stats(&mut job, &stats);
        assert_eq!(job.torrent.uploaded_base, 500);
        assert_eq!(job.torrent.uploaded, 600);
        assert_eq!(job.torrent.ratio, 0.6);
        rebase_uploaded(&mut job, 0);
        let stats2 = serde_json::json!({
            "state": "live", "progress_bytes": 1000, "uploaded_bytes": 200, "total_bytes": 1000, "finished": true
        });
        apply_seed_stats(&mut job, &stats2);
        assert_eq!(job.torrent.uploaded, 800);
        assert_eq!(job.torrent.ratio, 0.8);
    }

    #[test]
    fn rebasing_subtracts_bytes_the_new_handle_already_uploaded() {
        let mut job = Job::default();
        job.torrent.uploaded = 1000;
        rebase_uploaded(&mut job, 50);
        assert_eq!(job.torrent.uploaded_base, 950);
    }

    #[test]
    fn begin_seed_period_resets_the_seed_period() {
        let mut job = torrent_job("seed", "aa11", Status::Done, true);
        job.torrent.seed_override = true;
        job.torrent.seed_time_ms = 90_000;
        begin_seed_period(&mut job);
        assert!(!job.torrent.seed_override);
        assert_eq!(job.torrent.seed_time_ms, 0);
        assert!(job.torrent.seeding);
    }

    #[test]
    fn delete_plans_only_the_torrents_files_and_never_its_download_folder() {
        let root = std::path::Path::new("C:/Downloads/Spool");
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (1usize, "sub/b.txt".to_string(), 2u64)];
        let (paths, dirs) = torrent_delete_plan(root, "Pack", &files);
        assert_eq!(paths, vec![root.join("Pack").join("a.txt"), root.join("Pack").join("sub").join("b.txt")]);
        assert!(dirs.contains(&root.join("Pack").join("sub")));
        assert!(dirs.contains(&root.join("Pack")));
        assert!(!dirs.contains(&root.to_path_buf()));
        assert_eq!(dirs[0], root.join("Pack").join("sub"));
        let single = vec![(0usize, "a.txt".to_string(), 1u64)];
        let (paths, dirs) = torrent_delete_plan(root, "a.txt", &single);
        assert_eq!(paths, vec![root.join("a.txt")]);
        assert!(dirs.is_empty());
        let hostile = vec![(0usize, "../../escape".to_string(), 1u64)];
        let (paths, _) = torrent_delete_plan(root, "Pack", &hostile);
        assert!(paths.is_empty());
    }

    #[test]
    fn deleting_removes_only_torrent_files_and_empty_folders() {
        let root = std::env::temp_dir().join(format!("spool-delete-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folder = root.join("Pack");
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::write(folder.join("a.txt"), b"a").unwrap();
        std::fs::write(folder.join("sub").join("b.txt"), b"b").unwrap();
        std::fs::write(folder.join("keep.txt"), b"k").unwrap();
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (1usize, "sub/b.txt".to_string(), 2u64)];
        assert!(delete_torrent_files(&root, "Pack", &files).is_empty());
        assert!(!folder.join("a.txt").exists());
        assert!(!folder.join("sub").join("b.txt").exists());
        assert!(!folder.join("sub").exists());
        assert!(folder.join("keep.txt").exists());
        assert!(folder.exists());
        assert!(root.exists());
        std::fs::remove_file(folder.join("keep.txt")).unwrap();
        assert!(delete_torrent_files(&root, "Pack", &files).is_empty());
        assert!(!folder.exists());
        assert!(root.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deleting_reports_a_file_that_cannot_be_removed_and_continues() {
        let root = std::env::temp_dir().join(format!("spool-delete-errors-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folder = root.join("Pack");
        std::fs::create_dir_all(folder.join("locked.txt")).unwrap();
        std::fs::write(folder.join("a.txt"), b"a").unwrap();
        let files = vec![(0usize, "locked.txt".to_string(), 1u64), (1usize, "a.txt".to_string(), 1u64)];
        let errors = delete_torrent_files(&root, "Pack", &files);
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("locked.txt"));
        assert!(!folder.join("a.txt").exists());
        assert!(folder.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tracker_lines_are_validated_and_cleaned() {
        assert!(tracker_is_valid("http://tracker.test/announce"));
        assert!(tracker_is_valid("https://tracker.test:443/announce"));
        assert!(tracker_is_valid("udp://tracker.test:6969/announce"));
        assert!(!tracker_is_valid("ftp://tracker.test/announce"));
        assert!(!tracker_is_valid("tracker.test/announce"));
        assert!(!tracker_is_valid("udp://"));
        let input = vec![" http://a.test/A ".to_string(), "http://a.test/A".to_string(), "udp://b.test:80/B".to_string(), String::new()];
        assert_eq!(normalize_trackers(&input).unwrap(), vec!["http://a.test/A".to_string(), "udp://b.test:80/B".to_string()]);
        assert!(normalize_trackers(&["nope".to_string()]).is_err());
    }

    #[test]
    fn selections_keep_known_indices_and_require_one() {
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (2, "c.txt".to_string(), 2)];
        assert_eq!(normalize_selection(&files, &[2, 0, 2]).unwrap(), vec![0, 2]);
        assert_eq!(normalize_selection(&files, &[2]).unwrap(), vec![2]);
        assert_eq!(normalize_selection(&files, &[0, 1, 2]).unwrap_err(), "That file is not in this torrent.");
        assert_eq!(normalize_selection(&files, &[]).unwrap_err(), "Select at least one file.");
    }

    #[test]
    fn reload_phase_covers_handle_states_and_marks_errors_failed() {
        assert_eq!(reload_phase(&Status::Done, true, "live"), Some("Seeding"));
        assert_eq!(reload_phase(&Status::Done, false, "paused"), Some("Saved"));
        assert_eq!(reload_phase(&Status::Paused, false, "paused"), Some("Paused"));
        assert_eq!(reload_phase(&Status::Paused, false, "error"), Some("Failed"));
        assert_eq!(reload_phase(&Status::Done, true, "initializing"), None);
        assert_eq!(reload_phase(&Status::Error, false, "paused"), Some("Failed"));
        assert_eq!(reload_phase(&Status::Downloading, false, "live"), None);
    }

    #[test]
    fn seeding_gap_is_transient_while_checking_or_reconfiguring() {
        assert!(seeding_gap_is_transient(true, "Seeding"));
        assert!(seeding_gap_is_transient(false, "Checking…"));
        assert!(!seeding_gap_is_transient(false, "Seeding"));
    }

    #[test]
    fn with_trackers_keeps_info_bytes_and_replaces_announce_list() {
        let original: &[u8] = b"d8:announce10:http://old13:announce-list31:ll10:http://old11:http://old2ee7:comment5:hello4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        let edited = with_trackers(original, &["udp://new.test:80/announce".into()]).unwrap();
        let info_start = original.windows(6).position(|w| w == b"4:info").unwrap();
        let info_bytes = &original[info_start..original.len() - 1];
        assert!(edited.windows(info_bytes.len()).any(|w| w == info_bytes));
        let text = String::from_utf8_lossy(&edited);
        assert!(text.contains("7:comment5:hello"));
        assert!(!text.contains("http://old"));
        let cleared = with_trackers(original, &[]).unwrap();
        assert!(!String::from_utf8_lossy(&cleared).contains("announce"));
    }
}
