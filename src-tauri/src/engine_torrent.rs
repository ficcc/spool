//! BitTorrent and magnet downloads through librqbit, embedded in the app process.

use crate::jobs::{Job, JobManager, Status, Stop, CANCEL, PAUSE};
use crate::settings::Settings;
use crate::torrent_map;
use crate::util::{clean_name, data_dir};
use anyhow::{bail, Context, Result};
use librqbit::limits::LimitsConfig;
use librqbit::dht::{DhtPersistenceConfig, PersistentDht};
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ConnectionOptions, DhtSessionConfig, ListenerMode,
    ListenerOptions, ManagedTorrent, Session, SessionOptions, SessionPersistenceConfig,
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::net::Ipv6Addr;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

pub use crate::torrent_map::TorrentDetails;

fn apply_bandwidth_caps(plan: &mut torrent_map::SessionPlan, settings: &Settings) {
    let (download_kbps, upload_kbps) = crate::bandwidth::torrent_caps(settings, crate::jobs::now_ms());
    plan.download_bps = (download_kbps > 0).then(|| download_kbps.saturating_mul(1024));
    plan.upload_bps = (upload_kbps > 0).then(|| upload_kbps.saturating_mul(1024));
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPreviewFile {
    pub index: usize,
    pub name: String,
    pub length: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPreview {
    pub name: String,
    pub info_hash: String,
    pub total_bytes: u64,
    pub files: Vec<TorrentPreviewFile>,
}

/// Stop flags for pending torrent metadata previews, keyed by job id.
static PREVIEW_STOPS: StdMutex<BTreeMap<String, Stop>> = StdMutex::new(BTreeMap::new());

struct PreviewGuard(String);
impl Drop for PreviewGuard {
    fn drop(&mut self) {
        PREVIEW_STOPS.lock().unwrap().remove(&self.0);
    }
}

/// Stop a pending torrent's metadata preview (called when its pending job is cancelled/removed).
pub fn cancel_preview(job_id: &str) {
    if let Some(stop) = PREVIEW_STOPS.lock().unwrap().get(job_id) {
        stop.store(CANCEL, Ordering::Relaxed);
    }
}

pub struct TorrentRun {
    /// A `magnet:` URI, a `.torrent` URL, or a local `.torrent` path.
    pub url: String,
    pub dir: PathBuf,
}

struct Engine {
    session: Arc<Session>,
    torrents: StdMutex<HashMap<String, Arc<ManagedTorrent>>>,
    plan: torrent_map::SessionPlan,
    blocklist_error: Option<String>,
    listen_warning: Option<String>,
}

static ENGINE: OnceLock<Mutex<Option<Arc<Engine>>>> = OnceLock::new();

/// Serializes "this hash is free" + "store it on this job" so two jobs can never claim one hash.
static CLAIM: StdMutex<()> = StdMutex::new(());

/// Stops still running per hash, so a Retry/Resume waits before attaching a fresh handle.
static PENDING_STOPS: StdMutex<BTreeMap<String, usize>> = StdMutex::new(BTreeMap::new());

/// Job ids with a live seeding poller (one per job).
static POLLERS: StdMutex<BTreeSet<String>> = StdMutex::new(BTreeSet::new());

/// Serializes session creation and settings rebuilds.
static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Serializes reload-style panel actions (Recheck, Reannounce, tracker edit, file selection)
/// so a double-click cannot interleave two reloads or two cache writes.
static ACTION_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// True while the session is being rebuilt from new settings.
static RECONFIGURING: AtomicBool = AtomicBool::new(false);

/// Last engine start/rebuild failure, shown in Settings until a later session starts.
static ENGINE_ERROR: StdMutex<Option<String>> = StdMutex::new(None);

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// Why the IP blocklist was not applied in the current session, or "".
    pub blocklist_error: String,
    /// Why the last session start or rebuild failed, or "".
    pub engine_error: String,
    /// The port the current session listens on, or 0 when no engine exists yet.
    pub listen_port: u16,
    /// Why the configured listening port was replaced by a random one, or "".
    pub listen_warning: String,
}

pub async fn engine_status() -> EngineStatus {
    let engine = existing_engine().await;
    let blocklist_error = engine.as_ref().map(|e| e.blocklist_error.clone().unwrap_or_default()).unwrap_or_default();
    let engine_error = ENGINE_ERROR.lock().unwrap().clone().unwrap_or_default();
    let listen_port = engine.as_ref().and_then(|e| e.session.listen_addr()).map(|a| a.port()).unwrap_or(0);
    let listen_warning = engine.as_ref().and_then(|e| e.listen_warning.clone()).unwrap_or_default();
    EngineStatus { blocklist_error, engine_error, listen_port, listen_warning }
}

fn engine_slot() -> &'static Mutex<Option<Arc<Engine>>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

/// The DHT keeps its port and known nodes in `file` (librqbit's own place when None). It insists
/// on the port it had last time, but another program may have that now, or Windows may have
/// reserved it (error 10013, and the reserved ranges move). Then a random port is used. This is
/// settled before starting: a session that fails to start keeps its other ports open.
fn dht_config(file: Option<PathBuf>) -> DhtSessionConfig {
    let saved = file.clone().or_else(|| PersistentDht::default_persistence_filename().ok());
    let blocked = saved.and_then(|f| saved_dht_port(&f)).is_some_and(|port| !udp_port_free(port));
    DhtSessionConfig {
        port: blocked.then_some(0),
        persistence: Some(DhtPersistenceConfig { config_filename: file, ..Default::default() }),
        ..Default::default()
    }
}

fn saved_dht_port(file: &Path) -> Option<u16> {
    #[derive(serde::Deserialize)]
    struct Saved {
        addr: std::net::SocketAddr,
    }
    let saved: Saved = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    Some(saved.addr.port())
}

/// The DHT listens on IPv4 and IPv6 at once, so both must be free.
fn udp_port_free(port: u16) -> bool {
    std::net::UdpSocket::bind((Ipv6Addr::UNSPECIFIED, port)).is_ok()
        && std::net::UdpSocket::bind((std::net::Ipv4Addr::UNSPECIFIED, port)).is_ok()
}

fn session_options(plan: &torrent_map::SessionPlan, blocklist: Option<&str>, persistence_dir: &Path) -> SessionOptions {
    SessionOptions {
        dht: Some(dht_config(None)),
        listen: Some(ListenerOptions {
            mode: ListenerMode::TcpAndUtp,
            listen_addr: (Ipv6Addr::UNSPECIFIED, plan.listen_port).into(),
            enable_upnp_port_forwarding: plan.upnp,
            ..Default::default()
        }),
        connect: plan.proxy.as_ref().map(|url| ConnectionOptions { proxy_url: Some(url.clone()), ..Default::default() }),
        ratelimits: LimitsConfig {
            download_bps: plan.download_bps.and_then(NonZeroU32::new),
            upload_bps: plan.upload_bps.and_then(NonZeroU32::new),
        },
        peer_limit: Some(plan.max_peers),
        persistence: Some(SessionPersistenceConfig::Json { folder: Some(persistence_dir.to_path_buf()) }),
        fastresume: true,
        blocklist_url: blocklist.map(|s| s.to_string()),
        ..Default::default()
    }
}

/// True when a session-creation error looks like a problem with the JSON persistence store.
fn persistence_suspect(err: &anyhow::Error) -> bool {
    let m = format!("{err:#}").to_ascii_lowercase();
    ["session persistence", "session database", "session file", "session storage"].iter().any(|s| m.contains(s))
}

/// Move a broken persistence store aside so the next session starts from a clean one.
fn quarantine_persistence(dir: &Path) {
    if !dir.exists() {
        return;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let aside = dir.with_file_name(format!("session.broken-{stamp}"));
    let _ = std::fs::rename(dir, aside);
}

/// Create the session with the fallbacks the design promises: a blocklist that fails to load is
/// dropped (and reported), and a corrupt persistence store is moved aside and the session is
/// retried without it so the add-from-cache path (with a recheck) still works.
async fn open_session<F>(default_dir: &Path, plan: &torrent_map::SessionPlan, persistence_dir: &Path, make: F) -> Result<(Arc<Session>, Option<String>)>
where
    F: Fn(Option<&str>, &Path) -> SessionOptions,
{
    async fn attempt(default_dir: &Path, opts: SessionOptions) -> Result<Arc<Session>> {
        Session::new_with_opts(default_dir.to_path_buf(), opts).await
    }
    let with_blocklist = plan.blocklist_url.clone();
    let first_err = match attempt(default_dir, make(with_blocklist.as_deref(), persistence_dir)).await {
        Ok(session) => return Ok((session, None)),
        Err(e) => e,
    };
    let mut last_err = first_err;
    let mut blocklist_dropped: Option<String> = None;
    if with_blocklist.is_some() && format!("{last_err:#}").to_ascii_lowercase().contains("blocklist") {
        match attempt(default_dir, make(None, persistence_dir)).await {
            Ok(session) => return Ok((session, Some(format!("{last_err:#}")))),
            Err(e) => {
                blocklist_dropped = Some(format!("{last_err:#}"));
                last_err = e;
            }
        }
    }
    if persistence_suspect(&last_err) {
        quarantine_persistence(persistence_dir);
        let blocklist = if blocklist_dropped.is_some() { None } else { with_blocklist.as_deref() };
        match attempt(default_dir, make(blocklist, persistence_dir)).await {
            Ok(session) => return Ok((session, blocklist_dropped)),
            Err(e) => last_err = e,
        }
        if blocklist.is_some() {
            match attempt(default_dir, make(None, persistence_dir)).await {
                Ok(session) => return Ok((session, Some(format!("{last_err:#}")))),
                Err(e) => last_err = e,
            }
        }
    }
    Err(last_err).context("could not start the torrent engine")
}

/// The one librqbit session, created on first use from the current settings. A blocklist that
/// cannot be loaded falls back to no blocklist and a corrupt persistence store is quarantined;
/// both are visible through `engine_status`.
async fn ensure_engine(default_dir: &Path) -> Result<Arc<Engine>> {
    // A session that already exists is the common path; do not queue behind the rebuild lock
    // here, so a download starting during a rebuild can see the PAUSE signal and bail.
    if let Some(engine) = existing_engine().await {
        return Ok(engine);
    }
    let _lifecycle = LIFECYCLE.lock().await;
    ensure_engine_locked(default_dir).await
}

async fn ensure_engine_locked(default_dir: &Path) -> Result<Arc<Engine>> {
    let slot = engine_slot();
    let mut guard = slot.lock().await;
    if let Some(engine) = guard.as_ref() {
        return Ok(engine.clone());
    }
    let settings = crate::core::core().settings.get();
    let result = async {
        let mut plan = torrent_map::torrent_session_plan(&settings).map_err(anyhow::Error::msg)?;
        apply_bandwidth_caps(&mut plan, &settings);
        let requested_port = plan.listen_port;
        let desired_plan = plan.clone();
        let persistence_dir = data_dir().join("torrents").join("session");
        let first = open_session(default_dir, &plan, &persistence_dir, |blocklist, persist| {
            session_options(&plan, blocklist, persist)
        })
        .await;
        let (session, blocklist_error, listen_warning) = match first {
            Ok((session, blocklist_error)) => (session, blocklist_error, None),
            Err(_) if requested_port != 0 => {
                let mut fallback = desired_plan.clone();
                fallback.listen_port = 0;
                let (session, blocklist_error) = open_session(default_dir, &fallback, &persistence_dir, |blocklist, persist| {
                    session_options(&fallback, blocklist, persist)
                })
                .await?;
                (
                    session,
                    blocklist_error,
                    Some(format!("Port {requested_port} could not be opened; using a random listening port.")),
                )
            }
            Err(e) => return Err(e),
        };
        let engine = Arc::new(Engine {
            session,
            torrents: StdMutex::new(HashMap::new()),
            plan: desired_plan,
            blocklist_error,
            listen_warning,
        });
        reconcile_restored(&engine, &settings).await;
        Ok::<_, anyhow::Error>(engine)
    }
    .await;
    match result {
        Ok(engine) => {
            *ENGINE_ERROR.lock().unwrap() = None;
            *guard = Some(engine.clone());
            Ok(engine)
        }
        Err(e) => {
            *ENGINE_ERROR.lock().unwrap() = Some(format!("{e:#}"));
            Err(e)
        }
    }
}

/// Apply what changed in settings since the session was created: torrent rate limits always, and
/// (when proxy/UPnP/blocklist differ) a session rebuild that pauses running torrent downloads,
/// keeps seeding (and restored paused handles), then resumes what it paused.
pub(crate) async fn sync_settings() {
    let _lifecycle = LIFECYCLE.lock().await;
    let settings = crate::core::core().settings.get();
    let Ok(mut plan) = torrent_map::torrent_session_plan(&settings) else { return };
    apply_bandwidth_caps(&mut plan, &settings);
    let Some(engine) = existing_engine().await else { return };
    engine.session.ratelimits.set_download_bps(plan.download_bps.and_then(NonZeroU32::new));
    engine.session.ratelimits.set_upload_bps(plan.upload_bps.and_then(NonZeroU32::new));
    if torrent_map::same_session_options(&engine.plan, &plan) {
        return;
    }
    RECONFIGURING.store(true, Ordering::SeqCst);
    let jobs = crate::core::core().jobs.clone();
    let paused = pause_running_torrents(&jobs).await;
    if let Some(old) = existing_engine().await {
        old.session.stop().await;
    }
    *engine_slot().lock().await = None;
    let dir = jobs
        .snapshot()
        .into_iter()
        .find(|j| j.engine == "torrent")
        .map(|j| PathBuf::from(j.dir))
        .unwrap_or_else(|| crate::core::download_dir(crate::core::core()));
    let rebuilt = ensure_engine_locked(&dir).await.is_ok();
    RECONFIGURING.store(false, Ordering::SeqCst);
    if rebuilt && crate::core::queue_auto_start_allowed() {
        for id in paused {
            crate::core::resume(&id);
        }
    }
}

/// Ask running torrent downloads to pause and wait until none is running; return the ids that
/// ended up paused, to be resumed once the new session exists.
async fn pause_running_torrents(jobs: &JobManager) -> Vec<String> {
    let running = torrent_map::running_torrent_ids(&jobs.snapshot());
    if running.is_empty() {
        return running;
    }
    for id in &running {
        jobs.signal(id, PAUSE);
    }
    for _ in 0..100 {
        if running.iter().all(|id| jobs.get(id).map(|j| !j.is_running()).unwrap_or(true)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    running
        .into_iter()
        .filter(|id| jobs.get(id).map(|j| j.status == Status::Paused).unwrap_or(false))
        .collect()
}

/// Make a registered handle run again. For an initializing handle `unpause` clears any pause
/// request and restarts an aborted initialization check (librqbit leaves a handle paused
/// mid-check in the initializing state and `start` recovers it); it ends live.
async fn ensure_running(engine: &Engine, handle: &Arc<ManagedTorrent>) -> Result<()> {
    if matches!(state_of(handle).as_str(), "paused" | "initializing") {
        engine.session.unpause(handle).await.context("could not resume the torrent")?;
    }
    Ok(())
}

/// Apply the restore plan to the handles librqbit restored from its persistent session:
/// finished seeds keep seeding, paused jobs get a paused handle, the switch-on cases stop
/// seeding, and anything else (removed, cancelled, failed, waiting) leaves the session.
async fn reconcile_restored(engine: &Arc<Engine>, settings: &Settings) {
    let jobs = crate::core::core().jobs.clone();
    let restored: Vec<String> = engine
        .session
        .with_torrents(|it| it.map(|(_, h)| h.info_hash().as_string().to_ascii_lowercase()).collect());
    for (hash, action) in torrent_map::restore_plan(&jobs.snapshot(), &restored, settings) {
        let handle = librqbit::api::TorrentIdOrHash::parse(&hash).ok().and_then(|id| engine.session.get(id));
        match action {
            torrent_map::RestoreAction::KeepSeeding(job_id) => {
                let Some(handle) = handle else { continue };
                let _ = ensure_running(engine, &handle).await;
                engine.torrents.lock().unwrap().insert(hash.clone(), handle.clone());
                rebase_job_uploaded(&jobs, &job_id, &handle);
                jobs.update(&job_id, |j| {
                    j.torrent.seeding = true;
                    if j.status == Status::Done {
                        j.phase = "Seeding".into();
                    }
                });
                spawn_seeding_poller(hash.clone(), job_id, jobs.clone());
            }
            torrent_map::RestoreAction::Pause(job_id) => {
                let Some(handle) = handle else { continue };
                let stats = json_stats(&handle);
                let state = torrent_map::stats_state(&stats).to_string();
                let initializing_paused = stats.get("initializing_paused").and_then(Value::as_bool).unwrap_or(false);
                if torrent_map::restore_pause_needed(&state, initializing_paused) {
                    let _ = engine.session.pause(&handle).await;
                }
                rebase_job_uploaded(&jobs, &job_id, &handle);
                engine.torrents.lock().unwrap().insert(hash.clone(), handle);
                let _ = job_id;
            }
            torrent_map::RestoreAction::StopSeeding(job_id) => {
                delete_from_session(engine, &hash).await;
                clear_seeding(&jobs, &job_id);
            }
            torrent_map::RestoreAction::Delete => {
                delete_from_session(engine, &hash).await;
            }
        }
    }
}

async fn existing_engine() -> Option<Arc<Engine>> {
    engine_slot().lock().await.as_ref().cloned()
}

/// Removes the torrent from the session (keeping its files) and from the handle registry.
async fn delete_from_session(engine: &Engine, hash: &str) {
    engine.torrents.lock().unwrap().remove(hash);
    if let Ok(id) = librqbit::api::TorrentIdOrHash::parse(hash) {
        let _ = engine.session.delete(id, false).await;
    }
}

/// `list_only` options with an explicit output folder, so librqbit's default-subfolder check
/// does not reject hostile multi-file root names before Spool's `clean_name` handles them.
fn list_only_options(dir: &Path) -> AddTorrentOptions {
    AddTorrentOptions { list_only: true, overwrite: true, output_folder: Some(dir.display().to_string()), ..Default::default() }
}

/// Checks for another job with this hash and stores it on this job, atomically in this process.
fn claim_job_hash(jobs: &JobManager, job_id: &str, hash: &str) -> bool {
    let _guard = CLAIM.lock().unwrap();
    if torrent_map::find_duplicate_job(&jobs.snapshot(), hash, job_id).is_some() {
        return false;
    }
    jobs.update(job_id, |j| {
        j.torrent.gid = hash.to_string();
        j.torrent.info_hash = hash.to_string();
    });
    true
}

fn stop_begin(hash: &str) {
    *PENDING_STOPS.lock().unwrap().entry(hash.to_string()).or_default() += 1;
}

fn stop_end(hash: &str) {
    let mut map = PENDING_STOPS.lock().unwrap();
    if let Some(n) = map.get_mut(hash) {
        *n = n.saturating_sub(1);
        if *n == 0 {
            map.remove(hash);
        }
    }
}

fn stop_pending(hash: &str) -> bool {
    PENDING_STOPS.lock().unwrap().contains_key(hash)
}

async fn wait_for_pending_stops(hash: &str) {
    while stop_pending(hash) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn json_stats(handle: &Arc<ManagedTorrent>) -> Value {
    serde_json::to_value(handle.stats()).unwrap_or(Value::Null)
}

fn state_of(handle: &Arc<ManagedTorrent>) -> String {
    torrent_map::stats_state(&json_stats(handle)).to_string()
}

fn live_uploaded(handle: &Arc<ManagedTorrent>) -> u64 {
    json_stats(handle).get("uploaded_bytes").and_then(Value::as_u64).unwrap_or(0)
}

fn rebase_job_uploaded(jobs: &JobManager, job_id: &str, handle: &Arc<ManagedTorrent>) {
    let live = live_uploaded(handle);
    jobs.update(job_id, |j| torrent_map::rebase_uploaded(j, live));
}

fn metadata_files(handle: &Arc<ManagedTorrent>) -> Option<Vec<(usize, String, u64)>> {
    handle
        .with_metadata(|m| {
            m.file_infos
                .iter()
                .enumerate()
                .filter(|(_, f)| !f.attrs.padding)
                .map(|(i, f)| (i, f.relative_filename.to_string_lossy().to_string(), f.len))
                .collect()
        })
        .ok()
}

/// Flattened, de-duplicated tracker list from the `.torrent` metadata (announce-list wins over
/// announce, as librqbit's iterator does). Empty on bad bytes.
fn trackers_from_bytes(bytes: &[u8]) -> Vec<String> {
    let Ok(torrent) = librqbit::torrent_from_bytes(bytes) else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    for t in torrent.iter_announce() {
        let s = String::from_utf8_lossy(t.as_ref()).trim().to_string();
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

fn trackers_of(handle: &Arc<ManagedTorrent>) -> Vec<String> {
    if let Ok(bytes) = handle.with_metadata(|m| m.torrent_bytes.to_vec()) {
        let list = trackers_from_bytes(&bytes);
        if !list.is_empty() {
            return list;
        }
    }
    let Some(live) = handle.live() else { return Vec::new() };
    let mut out: Vec<String> = live.torrent().trackers.iter().map(|u| u.to_string()).collect();
    out.sort();
    out.dedup();
    out
}

struct Resolved {
    hash: String,
    bytes: Vec<u8>,
    name: String,
    files: Vec<(usize, String, u64)>,
}

fn resolved_from(list: librqbit::ListOnlyResponse) -> Resolved {
    Resolved {
        hash: list.info_hash.as_string().to_ascii_lowercase(),
        bytes: list.torrent_bytes.to_vec(),
        name: list.info.name().map(|n| n.to_string()).unwrap_or_default(),
        files: list
            .info
            .iter_file_details()
            .enumerate()
            .filter(|(_, d)| !d.attrs().padding)
            .map(|(i, d)| (i, d.filename.to_pathbuf().to_string_lossy().to_string(), d.len))
            .collect(),
    }
}

/// Parses a `.torrent` (bytes or metadata already in memory) without starting it.
async fn parse_bytes(session: &Arc<Session>, dir: &Path, bytes: Vec<u8>) -> Result<Resolved> {
    let resp = session
        .add_torrent(AddTorrent::from_bytes(bytes), Some(list_only_options(dir)))
        .await
        .context("could not read the torrent metadata")?;
    match resp {
        AddTorrentResponse::ListOnly(list) => Ok(resolved_from(list)),
        _ => bail!("The torrent metadata could not be read."),
    }
}

/// Resolves a magnet link or a `.torrent` URL, with Pause/Cancel honoured while it waits.
async fn fetch_metadata(session: &Arc<Session>, dir: &Path, url: String, stop: &Stop) -> Result<Resolved> {
    let fut = session.add_torrent(AddTorrent::from_url(url), Some(list_only_options(dir)));
    tokio::pin!(fut);
    let resp = loop {
        tokio::select! {
            r = &mut fut => break r.context("could not fetch the torrent metadata")?,
            _ = tokio::time::sleep(Duration::from_millis(250)) => {
                match stop.load(Ordering::Relaxed) {
                    PAUSE => bail!("Paused"),
                    CANCEL => bail!("Cancelled"),
                    _ => {}
                }
            }
        }
    };
    match resp {
        AddTorrentResponse::ListOnly(list) => Ok(resolved_from(list)),
        _ => bail!("The torrent metadata could not be read."),
    }
}

async fn resolve_metadata(engine: &Engine, run: &TorrentRun, gid: &str, stop: &Stop) -> Result<Resolved> {
    if let Some(bytes) = torrent_map::torrent_cache_path(gid).and_then(|p| std::fs::read(p).ok()) {
        return parse_bytes(&engine.session, &run.dir, bytes).await;
    }
    if torrent_map::has_scheme(&run.url, "magnet:") || torrent_map::has_scheme(&run.url, "http://") || torrent_map::has_scheme(&run.url, "https://") {
        return fetch_metadata(&engine.session, &run.dir, run.url.clone(), stop).await;
    }
    let path = Path::new(&run.url);
    if !path.is_file() {
        bail!("The .torrent file is no longer there: {}", run.url);
    }
    let bytes = std::fs::read(path).with_context(|| format!("could not read {}", path.display()))?;
    parse_bytes(&engine.session, &run.dir, bytes).await
}

fn add_options(folder: &Path, only_files: Option<&[usize]>, paused: bool) -> AddTorrentOptions {
    AddTorrentOptions {
        output_folder: Some(folder.display().to_string()),
        overwrite: true,
        paused,
        only_files: only_files.map(|s| s.to_vec()),
        ..Default::default()
    }
}

async fn add_with(engine: &Engine, bytes: &[u8], folder: &Path, only_files: Option<&[usize]>, paused: bool) -> Result<Arc<ManagedTorrent>> {
    let resp = engine
        .session
        .add_torrent(AddTorrent::from_bytes(bytes.to_vec()), Some(add_options(folder, only_files, paused)))
        .await
        .context("could not start the torrent")?;
    match resp {
        AddTorrentResponse::Added(_, handle) | AddTorrentResponse::AlreadyManaged(_, handle) => Ok(handle),
        AddTorrentResponse::ListOnly(_) => bail!("This torrent could not be started."),
    }
}

async fn attach_or_add(engine: &Engine, run: &TorrentRun, resolved: &Resolved, only_files: Option<&[usize]>) -> Result<Arc<ManagedTorrent>> {
    let hash = &resolved.hash;
    let existing = engine.torrents.lock().unwrap().get(hash).cloned();
    if let Some(handle) = existing {
        let state = state_of(&handle);
        if state == "live" {
            return Ok(handle);
        }
        if state == "paused" || state == "initializing" {
            ensure_running(engine, &handle).await?;
            return Ok(handle);
        }
        engine.torrents.lock().unwrap().remove(hash);
    }
    let folder = torrent_map::torrent_folder(&run.dir, &resolved.name, resolved.files.len() >= 2);
    let mut handle = add_with(engine, &resolved.bytes, &folder, only_files, false).await?;
    if state_of(&handle) == "error" {
        if let Ok(id) = librqbit::api::TorrentIdOrHash::parse(hash) {
            let _ = engine.session.delete(id, false).await;
        }
        handle = add_with(engine, &resolved.bytes, &folder, only_files, false).await?;
    }
    ensure_running(engine, &handle).await?;
    engine.torrents.lock().unwrap().insert(hash.clone(), handle.clone());
    Ok(handle)
}

/// Resolve a pending torrent's metadata without attaching a handle or downloading pieces: writes
/// the cached .torrent atomically, fills the job and returns the file list for the start window.
pub async fn preview(job_id: &str) -> Result<TorrentPreview, String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    if job.status != Status::Pending {
        return Err("This torrent has already started.".into());
    }
    let dir = PathBuf::from(&job.dir);
    let hash = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    let hash = hash.trim().to_ascii_lowercase();
    let stop: Stop = Arc::new(AtomicU8::new(0));
    PREVIEW_STOPS.lock().unwrap().insert(job_id.to_string(), stop.clone());
    let _preview_guard = PreviewGuard(job_id.to_string());
    let engine = ensure_engine(&dir).await.map_err(|e| format!("{e:#}"))?;
    let run = TorrentRun { url: job.url.clone(), dir };
    let resolved = resolve_metadata(&engine, &run, &hash, &stop).await.map_err(|e| format!("{e:#}"))?;
    if jobs.get(job_id).is_none() {
        return Err("That torrent is gone.".into());
    }
    if let Some(existing) = torrent_map::find_duplicate_job(&jobs.snapshot(), &resolved.hash, job_id) {
        crate::core::focus_existing_torrent(&existing);
        return Err("This torrent is already in your list.".into());
    }
    if !claim_job_hash(&jobs, job_id, &resolved.hash) {
        if let Some(existing) = torrent_map::find_duplicate_job(&jobs.snapshot(), &resolved.hash, job_id) {
            crate::core::focus_existing_torrent(&existing);
        }
        return Err("This torrent is already in your list.".into());
    }
    let cache = torrent_map::torrent_cache_path(&resolved.hash).ok_or_else(|| "The torrent's info hash is not valid.".to_string())?;
    if let Some(parent) = cache.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = cache.with_extension(format!("torrent.tmp-{}-{}", std::process::id(), stamp));
    std::fs::write(&tmp, &resolved.bytes).map_err(|e| format!("The .torrent could not be saved: {e}"))?;
    std::fs::rename(&tmp, &cache).map_err(|e| format!("The .torrent could not be saved: {e}"))?;
    if jobs.get(job_id).is_none() {
        let _ = std::fs::remove_file(&cache);
        return Err("That torrent is gone.".into());
    }
    let name = resolved.name.clone();
    let info_hash = resolved.hash.clone();
    let total: u64 = resolved.files.iter().map(|(_, _, len)| *len).sum();
    let files: Vec<TorrentPreviewFile> = resolved
        .files
        .iter()
        .map(|(index, file, length)| TorrentPreviewFile { index: *index, name: file.clone(), length: *length })
        .collect();
    let trackers = trackers_from_bytes(&resolved.bytes);
    jobs.update(job_id, |j| {
        j.torrent.gid = info_hash.clone();
        j.torrent.info_hash = info_hash.clone();
        j.torrent.name = name.clone();
        j.torrent.trackers = trackers;
        j.torrent.selected_files = None;
        j.size = total;
        if j.title.is_empty() || j.title == "torrent" {
            j.title = name.clone();
        }
    });
    if jobs.get(job_id).is_none() {
        let _ = std::fs::remove_file(&cache);
        return Err("That torrent is gone.".into());
    }
    Ok(TorrentPreview { name, info_hash, total_bytes: total, files })
}

/// The torrent's file list (metadata name + real file indices) for remove-and-delete.
pub async fn delete_file_list(job_id: &str) -> Option<(String, Vec<(usize, String, u64)>)> {
    let job = crate::core::core().jobs.get(job_id)?;
    let gid = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    let gid = gid.trim().to_ascii_lowercase();
    if let Some(bytes) = torrent_map::torrent_cache_path(&gid).and_then(|p| std::fs::read(p).ok()) {
        let dir = PathBuf::from(&job.dir);
        if let Ok(engine) = ensure_engine(&dir).await {
            if let Ok(resolved) = parse_bytes(&engine.session, &dir, bytes).await {
                if !resolved.files.is_empty() {
                    return Some((resolved.name, resolved.files));
                }
            }
        }
    }
    if !gid.is_empty() {
        if let Some(engine) = existing_engine().await {
            let handle = engine.torrents.lock().unwrap().get(&gid).cloned();
            if let Some(handle) = handle {
                if let Some(files) = metadata_files(&handle) {
                    let name = if job.torrent.name.trim().is_empty() { job.title.clone() } else { job.torrent.name.clone() };
                    if !files.is_empty() && !name.trim().is_empty() {
                        return Some((name, files));
                    }
                }
            }
        }
    }
    None
}

/// Awaited removal from the engine and cache, used before deleting a torrent's files (unlike
/// the fire-and-forget `forget` used by Remove-keeping-files).
pub async fn remove_now(gid: &str) {
    let gid = gid.trim().to_ascii_lowercase();
    if gid.is_empty() {
        return;
    }
    if let Some(engine) = existing_engine().await {
        delete_from_session(&engine, &gid).await;
    }
    if let Some(path) = torrent_map::torrent_cache_path(&gid) {
        let _ = std::fs::remove_file(path);
    }
}

/// The cached `.torrent` bytes (or the live handle's metadata) for Export .torrent.
pub async fn export_bytes(job_id: &str) -> Result<Vec<u8>, String> {
    let job = crate::core::core().jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    let gid = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    let gid = gid.trim().to_ascii_lowercase();
    if let Some(bytes) = torrent_map::torrent_cache_path(&gid).and_then(|p| std::fs::read(p).ok()) {
        if !bytes.is_empty() {
            return Ok(bytes);
        }
    }
    if !gid.is_empty() {
        if let Some(engine) = existing_engine().await {
            let handle = engine.torrents.lock().unwrap().get(&gid).cloned();
            if let Some(handle) = handle {
                if let Ok(bytes) = handle.with_metadata(|m| m.torrent_bytes.to_vec()) {
                    if !bytes.is_empty() {
                        return Ok(bytes);
                    }
                }
            }
        }
    }
    Err("No .torrent metadata is available for this torrent.".into())
}

/// Saves the file selection on a live handle (librqbit file indices; None = every file).
pub async fn set_files(gid: &str, only: Option<Vec<usize>>) -> Result<(), String> {    let _action = ACTION_LOCK.lock().await;
    let gid = gid.trim().to_ascii_lowercase();
    let Some(engine) = existing_engine().await else { return Ok(()) };
    let handle = engine.torrents.lock().unwrap().get(&gid).cloned();
    let Some(handle) = handle else { return Ok(()) };
    let all: Vec<usize> = metadata_files(&handle).unwrap_or_default().into_iter().map(|(i, _, _)| i).collect();
    if all.is_empty() {
        return Ok(());
    }
    let wanted: Vec<usize> = match only {
        None => all,
        Some(mut list) => {
            list.sort_unstable();
            list.dedup();
            if list.is_empty() {
                return Err("Select at least one file.".into());
            }
            if list.iter().any(|i| !all.contains(i)) {
                return Err("That file is not in this torrent.".into());
            }
            list
        }
    };
    let set: std::collections::HashSet<usize> = wanted.into_iter().collect();
    engine.session.update_only_files(&handle, &set).await.map_err(|e| format!("{e:#}"))?;
    Ok(())
}

fn downloading_or_fetching(job: &Job) -> bool {
    job.is_running() || job.torrent.fetching_metadata
}

fn reload_guard_at(job: &Job, reconfiguring: bool) -> Result<(), String> {
    if reconfiguring {
        return Err("Torrents are reconnecting — try again in a moment.".into());
    }
    if downloading_or_fetching(job) {
        return Err("Pause first.".into());
    }
    if job.phase == "Checking…" {
        return Err("A check is already running.".into());
    }
    Ok(())
}

fn reload_guard(job: &Job) -> Result<(), String> {
    reload_guard_at(job, RECONFIGURING.load(Ordering::SeqCst))
}

fn cached_bytes(job: &Job, engine: Option<&Engine>) -> Option<Vec<u8>> {
    if let Some(bytes) = torrent_map::torrent_cache_path(&job.torrent.gid).and_then(|p| std::fs::read(p).ok()) {
        return Some(bytes);
    }
    let handle = engine?.torrents.lock().unwrap().get(&job.torrent.gid).cloned()?;
    handle.with_metadata(|m| m.torrent_bytes.to_vec()).ok().filter(|b| !b.is_empty())
}

/// Delete the session handle (keep files) and add it again from `bytes`, paused or not,
/// keeping the job's folder and file selection. Registers the handle and rebases uploads.
async fn reload_job(job_id: &str, bytes: &[u8], paused: bool) -> Result<Arc<ManagedTorrent>, String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    let dir = PathBuf::from(&job.dir);
    let hash = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    let hash = hash.trim().to_ascii_lowercase();
    if hash.is_empty() {
        return Err("That torrent has no metadata yet.".into());
    }
    let engine = ensure_engine(&dir).await.map_err(|e| format!("{e:#}"))?;
    delete_from_session(&engine, &hash).await;
    let resolved = parse_bytes(&engine.session, &dir, bytes.to_vec()).await.map_err(|e| format!("{e:#}"))?;
    let folder = torrent_map::torrent_folder(&dir, &resolved.name, resolved.files.len() >= 2);
    let handle = add_with(&engine, bytes, &folder, job.torrent.selected_files.as_deref(), paused).await.map_err(|e| format!("{e:#}"))?;
    if jobs.get(job_id).is_none() {
        delete_from_session(&engine, &resolved.hash).await;
        return Err("That torrent is gone.".into());
    }
    if !paused {
        ensure_running(&engine, &handle).await.map_err(|e| format!("{e:#}"))?;
    }
    if jobs.get(job_id).is_none() {
        delete_from_session(&engine, &resolved.hash).await;
        return Err("That torrent is gone.".into());
    }
    engine.torrents.lock().unwrap().insert(resolved.hash.clone(), handle.clone());
    let trackers = trackers_of(&handle);
    let new_hash = resolved.hash.clone();
    let name = resolved.name.clone();
    jobs.update(job_id, |j| {
        j.torrent.gid = new_hash.clone();
        j.torrent.info_hash = new_hash;
        j.torrent.name = name;
        j.torrent.trackers = trackers;
        j.torrent.fetching_metadata = false;
    });
    if jobs.get(job_id).is_none() {
        delete_from_session(&engine, &resolved.hash).await;
        return Err("That torrent is gone.".into());
    }
    rebase_job_uploaded(&jobs, job_id, &handle);
    Ok(handle)
}

/// Watch a reloaded paused/saved torrent until librqbit stops initializing and show its phase.
fn spawn_reload_watcher(job_id: String) {
    tauri::async_runtime::spawn(async move {
        let jobs = crate::core::core().jobs.clone();
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Some(job) = jobs.get(&job_id) else { break };
            if job.phase != "Checking…" {
                break;
            }
            if RECONFIGURING.load(Ordering::SeqCst) {
                continue;
            }
            let Some(engine) = existing_engine().await else { continue };
            let handle = engine.torrents.lock().unwrap().get(&job.torrent.gid).cloned();
            let state = handle.as_ref().map(state_of).unwrap_or_else(|| "paused".to_string());
            let Some(phase) = torrent_map::reload_phase(&job.status, job.torrent.seeding, &state) else { continue };
            jobs.update(&job_id, |j| {
                if j.phase == "Checking…" {
                    j.phase = phase.into();
                    if phase == "Failed" {
                        j.error = "The torrent could not be reloaded.".into();
                    }
                }
            });
            break;
        }
    });
}

/// Force a recheck of a paused or finished torrent by reloading it from its cached bytes.
pub async fn recheck(job_id: &str) -> Result<(), String> {
    let _action = ACTION_LOCK.lock().await;
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    if job.status != Status::Paused && job.status != Status::Done {
        return Err("Pause the torrent first.".into());
    }
    let engine = existing_engine().await;
    let bytes = cached_bytes(&job, engine.as_deref()).ok_or_else(|| "No .torrent metadata is available for this torrent.".to_string())?;
    let paused = !(job.status == Status::Done && job.torrent.seeding);
    jobs.update(job_id, |j| j.phase = "Checking…".into());
    if let Err(e) = reload_job(job_id, &bytes, paused).await {
        let fallback = if job.status == Status::Paused { "Paused" } else if job.torrent.seeding { "Seeding" } else { "Saved" };
        jobs.update(job_id, |j| j.phase = fallback.into());
        return Err(e);
    }
    spawn_reload_watcher(job_id.to_string());
    Ok(())
}

/// Re-announce a seeding torrent (pause + unpause builds a fresh peer stream with announce).
pub async fn reannounce(job_id: &str) -> Result<(), String> {
    let _action = ACTION_LOCK.lock().await;
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    if job.status != Status::Done || !job.torrent.seeding {
        return Err("Only a seeding torrent can be re-announced.".into());
    }
    let engine = existing_engine().await.ok_or_else(|| "Start seeding first.".to_string())?;
    let handle = engine.torrents.lock().unwrap().get(&job.torrent.gid.to_ascii_lowercase()).cloned().ok_or_else(|| "Start seeding first.".to_string())?;
    engine.session.pause(&handle).await.map_err(|e| format!("{e:#}"))?;
    engine.session.unpause(&handle).await.map_err(|e| format!("{e:#}"))?;
    Ok(())
}

/// Replace a paused/finished torrent's trackers: rewrite the cached .torrent (info bytes kept),
/// update the job, and reload a live handle from the new bytes.
pub async fn set_trackers(job_id: &str, trackers: Vec<String>) -> Result<(), String> {
    let _action = ACTION_LOCK.lock().await;
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    let trackers = torrent_map::normalize_trackers(&trackers)?;
    let engine = existing_engine().await;
    let bytes = cached_bytes(&job, engine.as_deref()).ok_or_else(|| "No .torrent metadata to edit yet.".to_string())?;
    let new_bytes = torrent_map::with_trackers(&bytes, &trackers).map_err(|e| format!("{e:#}"))?;
    if let Some(cache) = torrent_map::torrent_cache_path(&job.torrent.gid) {
        if let Some(parent) = cache.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let tmp = cache.with_extension(format!("torrent.tmp-{}-{}", std::process::id(), stamp));
        std::fs::write(&tmp, &new_bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &cache).map_err(|e| e.to_string())?;
    }
    jobs.update(job_id, |j| j.torrent.trackers = trackers.clone());
    let has_handle = engine.as_ref().map(|e| e.torrents.lock().unwrap().contains_key(&job.torrent.gid.to_ascii_lowercase())).unwrap_or(false);
    if has_handle {
        match (job.status, job.torrent.seeding) {
            (Status::Done, true) => {
                let previous = job.phase.clone();
                jobs.update(job_id, |j| j.phase = "Checking…".into());
                if let Err(e) = reload_job(job_id, &new_bytes, false).await {
                    jobs.update(job_id, |j| {
                        if j.phase == "Checking…" {
                            j.phase = previous;
                        }
                    });
                    return Err(e);
                }
                spawn_reload_watcher(job_id.to_string());
            }
            (Status::Done, false) | (Status::Paused, _) => {
                reload_job(job_id, &new_bytes, true).await?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn spawn_seeding_poller(hash: String, job_id: String, jobs: Arc<JobManager>) {
    if !POLLERS.lock().unwrap().insert(job_id.clone()) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut last_tick = Instant::now();
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if RECONFIGURING.load(Ordering::SeqCst) {
                last_tick = Instant::now();
                continue;
            }
            let now = Instant::now();
            let elapsed = now.saturating_duration_since(last_tick).as_millis() as u64;
            last_tick = now;
            let Some(engine) = existing_engine().await else { continue };
            let handle = engine.torrents.lock().unwrap().get(&hash).cloned();
            let Some(handle) = handle else {
                let phase = jobs.get(&job_id).map(|j| j.phase.clone()).unwrap_or_default();
                if torrent_map::seeding_gap_is_transient(RECONFIGURING.load(Ordering::SeqCst), &phase) {
                    continue;
                }
                clear_seeding(&jobs, &job_id);
                break;
            };
            let stats = json_stats(&handle);
            match torrent_map::seed_tick(torrent_map::stats_state(&stats)) {
                torrent_map::SeedTick::Update => {
                    if RECONFIGURING.load(Ordering::SeqCst) {
                        continue;
                    }
                    let trackers = trackers_of(&handle);
                    let mut stop = false;
                    {
                        let guard = engine.torrents.lock().unwrap();
                        if !guard.contains_key(&hash) {
                            drop(guard);
                            clear_seeding(&jobs, &job_id);
                            break;
                        }
                        let settings = crate::core::core().settings.get();
                        jobs.update(&job_id, |j| {
                            torrent_map::apply_seed_stats(j, &stats);
                            j.torrent.seed_time_ms = j.torrent.seed_time_ms.saturating_add(elapsed);
                            j.speed = 0.0;
                            j.torrent.seeding = true;
                            j.torrent.trackers = trackers;
                            if j.status == Status::Done {
                                j.phase = "Seeding".into();
                            }
                            if torrent_map::seed_stop_due(j, &settings) {
                                stop = true;
                            }
                        });
                    }
                    if stop {
                        delete_from_session(&engine, &hash).await;
                        clear_seeding(&jobs, &job_id);
                        break;
                    }
                }
                torrent_map::SeedTick::Wait => {
                    let guard = engine.torrents.lock().unwrap();
                    if !guard.contains_key(&hash) {
                        drop(guard);
                        clear_seeding(&jobs, &job_id);
                        break;
                    }
                    jobs.update(&job_id, |j| {
                        j.torrent.seeding = true;
                    });
                }
                torrent_map::SeedTick::Stop => {
                    let phase = jobs.get(&job_id).map(|j| j.phase.clone()).unwrap_or_default();
                    if torrent_map::seeding_gap_is_transient(RECONFIGURING.load(Ordering::SeqCst), &phase) {
                        continue;
                    }
                    let Some(current) = existing_engine().await else { continue };
                    if !Arc::ptr_eq(&engine, &current) {
                        continue;
                    }
                    current.torrents.lock().unwrap().remove(&hash);
                    clear_seeding(&jobs, &job_id);
                    break;
                }
            }
        }
        POLLERS.lock().unwrap().remove(&job_id);
    });
}

fn clear_seeding(jobs: &JobManager, id: &str) {
    jobs.update(id, |j| {
        j.torrent.seeding = false;
        j.torrent.seed_override = false;
        j.torrent.upload_speed = 0.0;
        j.speed = 0.0;
        j.torrent.peers = 0;
        j.torrent.seeders = 0;
        if j.status == Status::Done {
            j.phase = "Saved".into();
        }
    });
}

/// Stops seeding a finished torrent (keeps files and the cached .torrent).
pub async fn stop_seeding(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" || job.status != Status::Done {
        return Err("Only a finished torrent can stop seeding.".into());
    }
    let gid = job.torrent.gid.to_ascii_lowercase();
    if !gid.is_empty() {
        if let Some(engine) = existing_engine().await {
            delete_from_session(&engine, &gid).await;
        }
    }
    while RECONFIGURING.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    clear_seeding(&jobs, job_id);
    Ok(())
}

/// Starts seeding a finished torrent again from the cached .torrent (the files are checked first).
pub async fn start_seeding(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" || job.status != Status::Done {
        return Err("Only a finished torrent can start seeding.".into());
    }
    if job.torrent.seeding {
        return Ok(());
    }
    while RECONFIGURING.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let dir = PathBuf::from(&job.dir);
    let bytes = torrent_map::torrent_cache_path(&job.torrent.gid)
        .and_then(|p| std::fs::read(p).ok())
        .ok_or_else(|| "The .torrent for this torrent is no longer cached.".to_string())?;
    let engine = ensure_engine(&dir).await.map_err(|e| format!("{e:#}"))?;
    let resolved = parse_bytes(&engine.session, &dir, bytes).await.map_err(|e| format!("{e:#}"))?;
    let names: Vec<String> = resolved.files.iter().map(|(_, name, _)| name.clone()).collect();
    let folder = torrent_map::torrent_folder(&dir, &resolved.name, resolved.files.len() >= 2);
    if !torrent_map::torrent_files_present(&folder, &names) {
        return Err("The torrent's files are missing, so it cannot seed.".into());
    }
    let run = TorrentRun { url: job.url.clone(), dir };
    let handle = attach_or_add(&engine, &run, &resolved, job.torrent.selected_files.as_deref()).await.map_err(|e| format!("{e:#}"))?;
    match jobs.get(job_id) {
        Some(current) if current.status == Status::Done => {}
        Some(_) => {
            delete_from_session(&engine, &resolved.hash).await;
            return Err("Only a finished torrent can start seeding.".into());
        }
        None => {
            delete_from_session(&engine, &resolved.hash).await;
            return Ok(());
        }
    }
    let trackers = trackers_of(&handle);
    let hash = resolved.hash.clone();
    let name = resolved.name.clone();
    jobs.update(job_id, |j| {
        j.torrent.gid = hash.clone();
        j.torrent.info_hash = hash.clone();
        j.torrent.name = name;
        j.torrent.seeding = true;
        j.torrent.seed_override = true;
        j.torrent.trackers = trackers;
        j.phase = "Checking…".into();
    });
    rebase_job_uploaded(&jobs, job_id, &handle);
    spawn_seeding_poller(hash, job_id.to_string(), jobs.clone());
    Ok(())
}

/// Runs (or resumes) one torrent job until its download finishes. Seeding continues in the
/// session through the seeding poller unless the stop-seeding setting is on.
pub async fn download(run: &TorrentRun, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> Result<Vec<PathBuf>> {
    loop {
        match stop.load(Ordering::Relaxed) {
            PAUSE => bail!("Paused"),
            CANCEL => bail!("Cancelled"),
            _ => {}
        }
        if !RECONFIGURING.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let engine = ensure_engine(&run.dir).await?;
    let gid = jobs.get(job_id).map(|j| j.torrent.gid).unwrap_or_default();
    jobs.update(job_id, |j| {
        j.status = Status::Downloading;
        j.phase = "Fetching metadata".into();
        j.torrent.fetching_metadata = true;
        j.detail.clear();
    });
    let resolved = match resolve_metadata(&engine, run, &gid, &stop).await {
        Ok(resolved) => resolved,
        Err(e) => {
            jobs.update(job_id, |j| j.torrent.fetching_metadata = false);
            return Err(e);
        }
    };
    jobs.update(job_id, |j| j.torrent.fetching_metadata = false);
    if !claim_job_hash(&jobs, job_id, &resolved.hash) {
        bail!("This torrent is already in the list.");
    }
    wait_for_pending_stops(&resolved.hash).await;
    if let Some(cache) = torrent_map::torrent_cache_path(&resolved.hash) {
        if let Some(parent) = cache.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&cache, &resolved.bytes);
    }
    let stored = jobs.get(job_id).and_then(|j| j.torrent.selected_files);
    let only_files = match stored {
        None => None,
        Some(list) => Some(torrent_map::normalize_selection(&resolved.files, &list).map_err(anyhow::Error::msg)?),
    };
    let engine = loop {
        match stop.load(Ordering::Relaxed) {            PAUSE => bail!("Paused"),
            CANCEL => bail!("Cancelled"),
            _ => {}
        }
        if RECONFIGURING.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        }
        let candidate = ensure_engine(&run.dir).await?;
        if !RECONFIGURING.load(Ordering::SeqCst) {
            break candidate;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let handle = attach_or_add(&engine, run, &resolved, only_files.as_deref()).await?;
    rebase_job_uploaded(&jobs, job_id, &handle);
    let trackers = trackers_of(&handle);
    let total: u64 = resolved.files.iter().map(|(_, _, len)| *len).sum();
    {
        let hash = resolved.hash.clone();
        let name = resolved.name.clone();
        let trackers = trackers.clone();
        jobs.update(job_id, |j| {
            j.torrent.gid = hash.clone();
            j.torrent.info_hash = hash;
            j.torrent.name = name.clone();
            j.torrent.fetching_metadata = false;
            if j.file_name.is_empty() || j.file_name == "torrent" {
                j.file_name = clean_name(&name);
            }
            if j.size == 0 {
                j.size = total;
            }
            j.torrent.trackers = trackers;
        });
    }
    loop {
        match stop.load(Ordering::Relaxed) {
            PAUSE => {
                let _ = engine.session.pause(&handle).await;
                bail!("Paused");
            }
            CANCEL => {
                delete_from_session(&engine, &resolved.hash).await;
                bail!("Cancelled");
            }
            _ => {}
        }
        let stats = json_stats(&handle);
        match torrent_map::stats_state(&stats) {
            "error" => {
                engine.torrents.lock().unwrap().remove(&resolved.hash);
                let msg = torrent_map::stats_error(&stats);
                bail!(if msg.is_empty() { "The torrent failed.".to_string() } else { msg });
            }
            "paused" => bail!("Paused"),
            _ => {}
        }
        let trackers = trackers_of(&handle);
        let hash = resolved.hash.clone();
        let name = resolved.name.clone();
        jobs.update(job_id, |j| {
            torrent_map::apply_stats(j, &stats);
            j.status = Status::Downloading;
            j.phase = "Downloading".into();
            j.torrent.trackers = trackers;
            j.torrent.name = name;
            j.torrent.fetching_metadata = false;
            j.torrent.gid = hash.clone();
            j.torrent.info_hash = hash;
        });
        if torrent_map::stats_finished(&stats) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let names: Vec<String> = metadata_files(&handle)
        .map(|files| files.into_iter().map(|(_, name, _)| name).collect())
        .unwrap_or_else(|| resolved.files.iter().map(|(_, name, _)| name.clone()).collect());
    let out_dir = handle.output_folder().to_path_buf();
    let paths: Vec<PathBuf> = torrent_map::torrent_paths(&out_dir, &names).into_iter().filter(|p| p.is_file()).collect();
    if paths.is_empty() {
        delete_from_session(&engine, &resolved.hash).await;
        bail!("The torrent finished but produced no files.");
    }
    let stop_seeding = crate::core::core().settings.get().stop_seeding_after_download;
    if stop_seeding {
        delete_from_session(&engine, &resolved.hash).await;
        clear_seeding(&jobs, job_id);
    } else {
        jobs.update(job_id, |j| {
            j.torrent.seeding = true;
            torrent_map::begin_seed_period(j);
        });
        if crate::core::core().settings.get().stop_seeding_after_download {
            delete_from_session(&engine, &resolved.hash).await;
            clear_seeding(&jobs, job_id);
        } else {
            spawn_seeding_poller(resolved.hash.clone(), job_id.to_string(), jobs.clone());
        }
    }
    Ok(paths)
}

/// Live files, peers and trackers of a torrent while its panel or window is open.
pub async fn details(gid: &str) -> TorrentDetails {
    let gid = gid.trim().to_ascii_lowercase();
    let Some(engine) = existing_engine().await else { return TorrentDetails::default() };
    let handle = engine.torrents.lock().unwrap().get(&gid).cloned();
    let Some(handle) = handle else { return TorrentDetails::default() };
    let stats = json_stats(&handle);
    let files = metadata_files(&handle).unwrap_or_default();
    let peers = handle
        .live()
        .map(|live| serde_json::to_value(live.per_peer_stats_snapshot(Default::default())).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    let trackers = trackers_of(&handle);
    let only = handle.only_files();
    let mut details = torrent_map::details_from(&stats, &files, &peers, &trackers, only.as_deref());
    for peer in &mut details.peers {
        peer.country = crate::geoip::country_of(&peer.ip);
    }
    details
}

fn spawn_stop(gid: &str, delete_cache: bool) {
    let gid = gid.trim().to_ascii_lowercase();
    if gid.is_empty() {
        return;
    }
    stop_begin(&gid);
    tauri::async_runtime::spawn(async move {
        if let Some(engine) = existing_engine().await {
            delete_from_session(&engine, &gid).await;
        }
        if delete_cache {
            if let Some(path) = torrent_map::torrent_cache_path(&gid) {
                let _ = std::fs::remove_file(path);
            }
        }
        stop_end(&gid);
    });
}

/// Stops a non-running torrent (keeps its files, cache and info hash for Retry).
pub fn stop(gid: &str) {
    spawn_stop(gid, false);
}

/// Removes a torrent from the engine and deletes its cached `.torrent` (Remove from list).
pub fn forget(gid: &str) {
    spawn_stop(gid, true);
}

/// Stops every currently seeding torrent; called when "Stop seeding after download" is turned on.
pub async fn stop_all_seeding(jobs: &JobManager) {
    let engine = existing_engine().await;
    for job in jobs.snapshot() {
        if job.engine != "torrent" || !job.torrent.seeding {
            continue;
        }
        if let Some(engine) = engine.as_ref() {
            delete_from_session(engine, &job.torrent.gid).await;
        }
        clear_seeding(jobs, &job.id);
    }
}

/// Startup: create the session (restoring and reconciling known torrents) when any torrent job
/// exists, then re-add finished seeds the restored session did not already bring back.
pub async fn startup(jobs: Arc<JobManager>, settings: &Settings) {
    let snapshot = jobs.snapshot();
    let Some(first) = snapshot.iter().find(|j| j.engine == "torrent") else { return };
    let dir = PathBuf::from(&first.dir);
    let engine = match ensure_engine(&dir).await {
        Ok(engine) => engine,
        Err(_) => {
            for job in snapshot.iter().filter(|j| j.engine == "torrent" && j.status == Status::Done && j.torrent.seeding) {
                clear_seeding(&jobs, &job.id);
            }
            return;
        }
    };
    for job in jobs.snapshot() {
        if job.engine != "torrent" || job.status != Status::Done || !job.torrent.seeding {
            continue;
        }
        if settings.stop_seeding_after_download {
            clear_seeding(&jobs, &job.id);
            continue;
        }
        if torrent_map::seed_stop_due(&job, settings) {
            clear_seeding(&jobs, &job.id);
            continue;
        }
        if engine.torrents.lock().unwrap().contains_key(&job.torrent.gid.to_ascii_lowercase()) {
            continue;
        }
        let Some(bytes) = torrent_map::torrent_cache_path(&job.torrent.gid).and_then(|p| std::fs::read(p).ok()) else {
            clear_seeding(&jobs, &job.id);
            continue;
        };
        let run = TorrentRun { url: job.url.clone(), dir: PathBuf::from(&job.dir) };
        let Ok(resolved) = parse_bytes(&engine.session, &run.dir, bytes).await else {
            clear_seeding(&jobs, &job.id);
            continue;
        };
        let names: Vec<String> = resolved.files.iter().map(|(_, name, _)| name.clone()).collect();
        let folder = torrent_map::torrent_folder(&run.dir, &resolved.name, resolved.files.len() >= 2);
        if !torrent_map::torrent_files_present(&folder, &names) {
            clear_seeding(&jobs, &job.id);
            continue;
        }
        let Ok(handle) = attach_or_add(&engine, &run, &resolved, job.torrent.selected_files.as_deref()).await else {
            clear_seeding(&jobs, &job.id);
            continue;
        };
        rebase_job_uploaded(&jobs, &job.id, &handle);
        let trackers = trackers_of(&handle);
        let hash = resolved.hash.clone();
        let name = resolved.name.clone();
        jobs.update(&job.id, |j| {
            j.torrent.gid = hash.clone();
            j.torrent.info_hash = hash;
            j.torrent.name = name;
            j.torrent.seeding = true;
            j.torrent.trackers = trackers;
            j.phase = "Seeding".into();
        });
        spawn_seeding_poller(resolved.hash.clone(), job.id.clone(), jobs.clone());
    }
}

/// The info hash of a local `.torrent` file, without any network access.
pub fn local_torrent_hash(url: &str) -> Option<String> {
    let path = Path::new(url);
    if !path.is_file() {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let torrent = librqbit::torrent_from_bytes(&bytes).ok()?;
    Some(torrent.info_hash.as_string().to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::Job;

    #[test]
    fn local_torrent_hash_reads_a_torrent_file() {
        let dir = std::env::temp_dir().join(format!("spool-torrent-hash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tiny.torrent");
        let torrent: &[u8] = b"d8:announce23:http://tracker.test/ann4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        std::fs::write(&path, torrent).unwrap();
        let hash = local_torrent_hash(path.to_str().unwrap()).unwrap();
        assert_eq!(hash.len(), 40);
        assert!(hash.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)), "{hash}");
        assert_eq!(local_torrent_hash(dir.join("missing.torrent").to_str().unwrap()), None);
        assert_eq!(local_torrent_hash("not a path at all"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claim_job_hash_stops_the_second_job() {
        let dir = std::env::temp_dir().join(format!("spool-claim-hash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let jobs = JobManager::load(dir.join("jobs.json"));
        let mut first = Job::default();
        first.id = "first".into();
        first.engine = "torrent".into();
        let mut second = Job::default();
        second.id = "second".into();
        second.engine = "torrent".into();
        jobs.add(first);
        jobs.add(second);
        let hash = "5b1e0d988fc7a0c9e99bd852071681a59974b39f";
        assert!(claim_job_hash(&jobs, "first", hash));
        assert_eq!(jobs.get("first").unwrap().torrent.info_hash, hash);
        assert!(!claim_job_hash(&jobs, "second", hash));
        assert_eq!(jobs.get("second").unwrap().torrent.info_hash, "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_only_options_use_an_explicit_output_folder() {
        let opts = list_only_options(Path::new("C:/dl"));
        assert!(opts.list_only);
        assert!(opts.overwrite);
        assert_eq!(opts.output_folder.as_deref(), Some("C:/dl"));
    }

    #[test]
    fn stopping_seeding_zeroes_the_upload_numbers() {
        let dir = std::env::temp_dir().join(format!("spool-clear-seeding-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let jobs = JobManager::load(dir.join("jobs.json"));
        let mut job = Job::default();
        job.id = "j".into();
        job.engine = "torrent".into();
        job.status = Status::Done;
        job.phase = "Seeding".into();
        job.speed = 5.0;
        job.torrent.seeding = true;
        job.torrent.seed_override = true;
        job.torrent.upload_speed = 4096.0;
        job.torrent.peers = 7;
        job.torrent.seeders = 2;
        job.torrent.uploaded = 500;
        jobs.add(job);
        clear_seeding(&jobs, "j");
        let j = jobs.get("j").unwrap();
        assert!(!j.torrent.seeding);
        assert!(!j.torrent.seed_override);
        assert_eq!(j.phase, "Saved");
        assert_eq!(j.speed, 0.0);
        assert_eq!(j.torrent.upload_speed, 0.0);
        assert_eq!(j.torrent.peers, 0);
        assert_eq!(j.torrent.seeders, 0);
        assert_eq!(j.torrent.uploaded, 500);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pending_stops_are_tracked_until_finished() {
        let hash = "pending-test-hash";
        assert!(!stop_pending(hash));
        stop_begin(hash);
        assert!(stop_pending(hash));
        stop_begin(hash);
        assert!(stop_pending(hash));
        stop_end(hash);
        assert!(stop_pending(hash));
        stop_end(hash);
        assert!(!stop_pending(hash));
    }

    #[test]
    fn trackers_come_from_the_metadata_announce_list() {
        let list: &[u8] = b"d8:announce15:http://a.test/A13:announce-listll15:http://a.test/Ael14:udp://b.test/Bee4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        assert_eq!(trackers_from_bytes(list), vec!["http://a.test/A".to_string(), "udp://b.test/B".to_string()]);
        let single: &[u8] = b"d8:announce15:http://a.test/A4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        assert_eq!(trackers_from_bytes(single), vec!["http://a.test/A".to_string()]);
        assert!(trackers_from_bytes(b"not bencode").is_empty());
    }

    fn test_session_options(persist: &Path) -> SessionOptions {
        SessionOptions {
            dht: None,
            listen: None,
            disable_local_service_discovery: true,
            disable_trackers: true,
            persistence: Some(SessionPersistenceConfig::Json { folder: Some(persist.to_path_buf()) }),
            fastresume: true,
            ..Default::default()
        }
    }

    #[test]
    fn editing_trackers_keeps_the_info_hash() {
        let original: &[u8] = b"d8:announce15:http://a.test/A7:comment5:hello4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        let before = librqbit::torrent_from_bytes(original).unwrap().info_hash.as_string();
        let edited = torrent_map::with_trackers(original, &["udp://x.test:80/announce".into(), "https://y.test/announce".into()]).unwrap();
        let parsed = librqbit::torrent_from_bytes(&edited).unwrap();
        assert_eq!(parsed.info_hash.as_string(), before);
        assert_eq!(parsed.comment.as_ref().map(|c| c.as_ref()), Some(&b"hello"[..]));
        assert_eq!(trackers_from_bytes(&edited), vec!["udp://x.test:80/announce".to_string(), "https://y.test/announce".to_string()]);
        let cleared = torrent_map::with_trackers(original, &[]).unwrap();
        assert!(trackers_from_bytes(&cleared).is_empty());
        assert_eq!(librqbit::torrent_from_bytes(&cleared).unwrap().info_hash.as_string(), before);
        assert!(torrent_map::with_trackers(b"not bencode", &["http://a.test/A".into()]).is_err());
    }

    #[test]
    fn preview_serializes_camel_case_files_and_totals() {
        let preview = TorrentPreview {
            name: "Pack".into(),
            info_hash: "aa11".into(),
            total_bytes: 4,
            files: vec![
                TorrentPreviewFile { index: 0, name: "a.txt".into(), length: 1 },
                TorrentPreviewFile { index: 2, name: "c.txt".into(), length: 3 },
            ],
        };
        let v = serde_json::to_value(&preview).unwrap();
        assert_eq!(v["name"], "Pack");
        assert_eq!(v["infoHash"], "aa11");
        assert_eq!(v["totalBytes"], 4);
        assert_eq!(v["files"][0]["index"], 0);
        assert_eq!(v["files"][1]["index"], 2);
        assert_eq!(v["files"][1]["length"], 3);
    }

    #[test]
    fn reload_guard_refuses_busy_jobs_and_checks() {
        let mut job = Job::default();
        job.engine = "torrent".into();
        job.status = Status::Paused;
        assert!(reload_guard_at(&job, false).is_ok());
        assert!(reload_guard_at(&job, true).is_err());
        job.status = Status::Downloading;
        assert_eq!(reload_guard_at(&job, false).unwrap_err(), "Pause first.");
        job.status = Status::Paused;
        job.torrent.fetching_metadata = true;
        assert_eq!(reload_guard_at(&job, false).unwrap_err(), "Pause first.");
        job.torrent.fetching_metadata = false;
        job.phase = "Checking…".into();
        assert!(reload_guard_at(&job, false).is_err());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_corrupt_session_store_is_quarantined_and_the_engine_still_starts() {
        let dir = std::env::temp_dir().join(format!("spool-corrupt-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let persist = dir.join("session");
        std::fs::create_dir_all(&persist).unwrap();
        std::fs::write(persist.join("session.json"), b"not json").unwrap();
        let plan = torrent_map::torrent_session_plan(&Settings::default()).unwrap();
        let (session, blocklist_error) = open_session(&dir, &plan, &persist, |_, p| test_session_options(p)).await.unwrap();
        assert!(blocklist_error.is_none());
        let moved: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("session.broken-"))
            .collect();
        assert_eq!(moved.len(), 1, "{moved:?}");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn dht_file(name: &str, port: u16) -> PathBuf {
        let file = std::env::temp_dir().join(format!("spool-dht-{name}-{}.json", std::process::id()));
        std::fs::write(&file, format!(r#"{{"addr":"[::]:{port}","table":null}}"#)).unwrap();
        file
    }

    #[test]
    fn a_remembered_dht_port_that_is_blocked_is_not_used_again() {
        let taken = std::net::UdpSocket::bind("[::]:0").unwrap();
        let file = dht_file("taken", taken.local_addr().unwrap().port());
        assert_eq!(dht_config(Some(file.clone())).port, Some(0), "a random port was not chosen");
        drop(taken);
        assert_eq!(dht_config(Some(file.clone())).port, None, "a free port should be kept");
        std::fs::remove_file(&file).unwrap();
        assert_eq!(dht_config(Some(file)).port, None);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_valid_session_store_is_kept() {
        let dir = std::env::temp_dir().join(format!("spool-valid-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let persist = dir.join("session");
        std::fs::create_dir_all(&persist).unwrap();
        std::fs::write(persist.join("session.json"), b"{\"torrents\":{}}").unwrap();
        let plan = torrent_map::torrent_session_plan(&Settings::default()).unwrap();
        let (session, blocklist_error) = open_session(&dir, &plan, &persist, |_, p| test_session_options(p)).await.unwrap();
        assert!(blocklist_error.is_none());
        assert_eq!(std::fs::read_to_string(persist.join("session.json")).unwrap(), "{\"torrents\":{}}");
        let moved: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("session.broken-"))
            .collect();
        assert!(moved.is_empty(), "{moved:?}");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn engine_status_serializes_listening_fields() {
        let s = EngineStatus {
            blocklist_error: "blocked".into(),
            engine_error: "failed".into(),
            listen_port: 6881,
            listen_warning: "Port 6881 could not be opened; using a random listening port.".into(),
        };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["blocklistError"], "blocked");
        assert_eq!(v["engineError"], "failed");
        assert_eq!(v["listenPort"], 6881);
        assert_eq!(v["listenWarning"], "Port 6881 could not be opened; using a random listening port.");
    }
}
