//! The list of downloads. Every engine reports into it; a ticker pushes changes to the
//! windows and to the browser extension a few times a second, and the list is saved to disk
//! (including where each part of a paused file stopped) so downloads survive a restart.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// One choice in the confirm window ("1080p · MP4 · 412.6 MB").
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FormatOption {
    pub id: String,
    pub label: String,
    /// yt-dlp format selector, or empty for a plain file
    pub selector: String,
    pub ext: String,
    /// "video" | "audio" | "file"
    pub kind: String,
    pub size: u64,
}

/// One connection's slice of a plain file: bytes [start, end] with `done` received.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Part {
    pub start: u64,
    pub end: u64,
    pub done: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    pub name: String,
    pub value: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub expiration_date: Option<f64>,
}

/// One download's place in its life. The strings are what the windows and the browser
/// extension see, so they stay exactly as before.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Pending,
    Queued,
    Starting,
    Downloading,
    Saving,
    Paused,
    Scheduled,
    Done,
    Error,
    Cancelled,
}

impl Status {
    /// The wire string for this state (kept identical to the old raw strings).
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Pending => "pending",
            Status::Queued => "queued",
            Status::Starting => "starting",
            Status::Downloading => "downloading",
            Status::Saving => "saving",
            Status::Paused => "paused",
            Status::Scheduled => "scheduled",
            Status::Done => "done",
            Status::Error => "error",
            Status::Cancelled => "cancelled",
        }
    }

    /// Bytes are moving right now (as opposed to waiting, paused or finished).
    pub fn is_running(self) -> bool {
        matches!(self, Status::Starting | Status::Downloading | Status::Saving)
    }
}

/// The torrent's own metadata and live state (empty for non-torrent jobs).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TorrentInfo {
    /// The torrent's info-hash (40-char lower-case hex) while the engine knows it.
    pub gid: String,
    /// Lower-case hex info hash of the torrent.
    pub info_hash: String,
    /// The torrent name from `bittorrent.info.name`.
    pub name: String,
    /// Connected seeders (the engine's live seeder count).
    pub seeders: u32,
    /// Connected peers.
    pub peers: u32,
    pub uploaded: u64,
    pub upload_speed: f64,
    /// uploaded / downloaded (0 while nothing is downloaded).
    pub ratio: f64,
    /// Announce list, flattened and de-duplicated.
    pub trackers: Vec<String>,
    /// No `bittorrent.info` and no size yet.
    pub fetching_metadata: bool,
    /// Download finished and the torrent is still seeding in the engine.
    pub seeding: bool,
    /// Files to fetch (librqbit file indices); None = all files.
    pub selected_files: Option<Vec<usize>>,
    /// Milliseconds counted while this job has been seeding (persisted).
    pub seed_time_ms: u64,
    /// A manual Start seeding; automatic ratio/time limits do not stop this seeding stretch.
    pub seed_override: bool,
    /// Uploaded bytes from handles before the current one (the ratio is cumulative).
    pub uploaded_base: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Job {
    pub id: String,
    pub title: String,
    pub url: String,
    pub page_url: String,
    /// "video" or "audio"
    pub mode: String,
    /// MP4, HLS, DASH, YOUTUBE, PAGE, OTHER…
    pub format: String,
    /// "http" (our own multi-part downloader) or "ytdlp"
    pub engine: String,
    pub status: Status,
    pub phase: String,
    pub detail: String,
    pub error: String,
    pub note: String,
    pub files: Vec<String>,
    pub paths: Vec<String>,
    pub downloaded: u64,
    pub size: u64,
    pub speed: f64,
    pub fraction: f64,
    pub started_at: u64,
    pub finished_at: u64,
    pub tab_id: Option<i64>,
    pub connections: u32,

    // what the confirm window decided
    pub file_name: String,
    /// How long it has really been downloading, without the waits and pauses.
    pub active_ms: u64,
    /// The type in the name the download came with ("pdf"), for when the server doesn't tell.
    pub ext_hint: String,
    pub dir: String,
    pub option_id: String,
    pub options: Vec<FormatOption>,
    pub probe: String, // "" | probing | ready | failed
    pub probe_error: String,
    pub thumbnail: String,
    /// Optional artwork the browser extension saw for the download's source page.
    pub site_icon: String,
    pub page_preview: String,
    /// Local organisation labels. They never affect files, routing or download state.
    pub category: String,
    pub tags: Vec<String>,
    pub duration: f64,
    pub resumable: bool,
    pub start_at: Option<u64>,
    pub limit_kbps: u32,
    /// "Start now" on a queued download: run it even when the global cap is full (one run).
    pub force_start: bool,
    pub audio_format: String,
    pub user_agent: String,
    /// the error is one a newer yt-dlp usually fixes
    pub needs_update: bool,
    /// handed over from a download the browser had started
    pub handover: bool,
    /// Downloads picked together in a "Grab links" window share a batch: at most `batch_limit`
    /// of them run at once, the rest wait their turn ("queued").
    pub batch: String,
    pub batch_limit: u32,
    /// BitTorrent details (empty for every other kind of download).
    pub torrent: TorrentInfo,

    // where a paused plain file stopped
    pub parts: Vec<Part>,
    pub part_path: String,
    pub final_path: String,
    /// The server's validators when the file was first fetched, so a resume can tell the remote
    /// file changed and start over instead of corrupting the download (empty = unknown).
    pub etag: String,
    pub last_modified: String,
    /// An optional expected SHA-256 hex the person pasted; verified after the download.
    pub verify_checksum: String,
    /// "" (not checked) | "ok" | "mismatch: …" | "error: …"
    pub checksum_result: String,

    /// the site's cookies, kept in memory only (never written to disk)
    #[serde(skip)]
    pub cookies: Vec<Cookie>,
}

impl Job {
    pub fn is_running(&self) -> bool {
        self.status.is_running()
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// How a running engine is told to stop.
pub const RUN: u8 = 0;
pub const PAUSE: u8 = 1;
pub const CANCEL: u8 = 2;

pub type Stop = Arc<AtomicU8>;

pub struct JobManager {
    jobs: Mutex<Vec<Job>>,
    stops: Mutex<HashMap<String, Stop>>,
    dirty: AtomicBool,
    store: PathBuf,
}

const MAX_JOBS: usize = 500;

impl JobManager {
    pub fn load(store: PathBuf) -> Self {
        let mut jobs: Vec<Job> = std::fs::read(&store)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        for job in jobs.iter_mut() {
            // Whatever was running when the app closed comes back paused, ready to resume.
            // Those still waiting their turn come back paused too, so nothing starts on its own.
            if job.is_running() || job.status == Status::Queued {
                job.status = Status::Paused;
                job.phase = "Paused when Spool closed".into();
                job.speed = 0.0;
            }
            if job.status == Status::Pending {
                job.status = Status::Cancelled;
            }
        }
        jobs.retain(|j| j.status != Status::Cancelled);
        JobManager { jobs: Mutex::new(jobs), stops: Mutex::new(HashMap::new()), dirty: AtomicBool::new(true), store }
    }

    pub fn add(&self, job: Job) {
        let mut jobs = self.jobs.lock().unwrap();
        jobs.insert(0, job);
        jobs.truncate(MAX_JOBS);
        self.dirty.store(true, Ordering::Relaxed);
    }

    /// A fresh stop flag for a run of this job.
    pub fn arm(&self, id: &str) -> Stop {
        let flag: Stop = Arc::new(AtomicU8::new(RUN));
        self.stops.lock().unwrap().insert(id.to_string(), flag.clone());
        flag
    }

    pub fn disarm(&self, id: &str) {
        self.stops.lock().unwrap().remove(id);
    }

    pub fn signal(&self, id: &str, how: u8) -> bool {
        match self.stops.lock().unwrap().get(id) {
            Some(flag) => {
                flag.store(how, Ordering::Relaxed);
                true
            }
            None => false,
        }
    }

    pub fn update(&self, id: &str, f: impl FnOnce(&mut Job)) {
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(job) = jobs.iter_mut().find(|j| j.id == id) {
            f(job);
            if job.size > 0 {
                job.fraction = (job.downloaded as f64 / job.size as f64).min(1.0);
            }
            if job.status == Status::Done {
                job.fraction = 1.0;
                job.speed = 0.0;
            }
            self.dirty.store(true, Ordering::Relaxed);
        }
    }

    pub fn get(&self, id: &str) -> Option<Job> {
        self.jobs.lock().unwrap().iter().find(|j| j.id == id).cloned()
    }

    pub fn snapshot(&self) -> Vec<Job> {
        self.jobs.lock().unwrap().clone()
    }

    pub fn remove(&self, ids: &[String]) {
        self.jobs.lock().unwrap().retain(|j| !ids.contains(&j.id));
        self.dirty.store(true, Ordering::Relaxed);
    }

    pub fn touch(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    /// Returns a snapshot when something changed since the last call (and saves it).
    pub fn take_changes(&self) -> Option<Vec<Job>> {
        if !self.dirty.swap(false, Ordering::Relaxed) {
            return None;
        }
        let snap = self.snapshot();
        let keep: Vec<&Job> = snap.iter().filter(|j| j.status != Status::Pending && j.status != Status::Cancelled).collect();
        if let Ok(bytes) = serde_json::to_vec(&keep) {
            let tmp = self.store.with_extension("tmp");
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, &self.store);
            }
        }
        Some(snap)
    }
}

pub fn new_job_id() -> String {
    use std::sync::atomic::AtomicU64;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    format!("sp{}{}", now_ms(), SEQ.fetch_add(1, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::Status;

    /// The wire format must stay byte-for-byte identical to the old raw strings, so the
    /// windows and the extension keep working unchanged.
    #[test]
    fn status_serde_matches_as_str() {
        let all = [
            Status::Pending,
            Status::Queued,
            Status::Starting,
            Status::Downloading,
            Status::Saving,
            Status::Paused,
            Status::Scheduled,
            Status::Done,
            Status::Error,
            Status::Cancelled,
        ];
        for s in all {
            let json = serde_json::to_string(&s).unwrap();
            assert_eq!(json, format!("\"{}\"", s.as_str()));
            let back: Status = serde_json::from_str(&json).unwrap();
            assert_eq!(back, s);
        }
    }

    #[test]
    fn torrent_info_uses_camel_case_and_defaults() {
        let info = crate::jobs::TorrentInfo {
            gid: "g".into(), info_hash: "abc".into(), name: "iso".into(), seeders: 3, peers: 12,
            uploaded: 100, upload_speed: 5.5, ratio: 0.5, trackers: vec!["udp://t.example:80".into()],
            fetching_metadata: false, seeding: false, selected_files: None, seed_time_ms: 0, seed_override: false, uploaded_base: 0,
        };
        let v = serde_json::to_value(&info).unwrap();
        assert_eq!(v["infoHash"], "abc");
        assert_eq!(v["uploadSpeed"], 5.5);
        assert_eq!(v["fetchingMetadata"], false);
        assert_eq!(v["seeding"], false);
        assert_eq!(v["seedTimeMs"], 0);
        assert_eq!(v["seedOverride"], false);
        assert_eq!(v["uploadedBase"], 0);
        assert!(v["selectedFiles"].is_null());
        let picked = crate::jobs::TorrentInfo { selected_files: Some(vec![0, 2]), ..Default::default() };
        assert_eq!(serde_json::to_value(&picked).unwrap()["selectedFiles"], serde_json::json!([0, 2]));
        let back: crate::jobs::TorrentInfo = serde_json::from_value(v).unwrap();
        assert_eq!(back.peers, 12);
        let seeding = crate::jobs::TorrentInfo { seeding: true, ..Default::default() };
        assert_eq!(serde_json::to_value(&seeding).unwrap()["seeding"], true);
        let job = crate::jobs::Job::default();
        let j = serde_json::to_value(&job).unwrap();
        assert_eq!(j["torrent"]["fetchingMetadata"], false);
        let seeded = crate::jobs::TorrentInfo { seed_time_ms: 90_000, seed_override: true, uploaded_base: 250, ..Default::default() };
        let sv = serde_json::to_value(&seeded).unwrap();
        assert_eq!(sv["seedTimeMs"], 90_000);
        assert_eq!(sv["seedOverride"], true);
        assert_eq!(sv["uploadedBase"], 250);
    }

    #[test]
    fn old_jobs_default_artwork_and_labels() {
        let job: crate::jobs::Job = serde_json::from_str("{}").unwrap();
        assert_eq!(job.site_icon, "");
        assert_eq!(job.page_preview, "");
        assert_eq!(job.category, "");
        assert!(job.tags.is_empty());
        let value = serde_json::to_value(&job).unwrap();
        assert_eq!(value["siteIcon"], "");
        assert_eq!(value["pagePreview"], "");
        assert_eq!(value["category"], "");
        assert_eq!(value["tags"], serde_json::json!([]));
    }
}
