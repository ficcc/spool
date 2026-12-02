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
    /// pending | queued | starting | downloading | saving | paused | scheduled | done | error | cancelled
    pub status: String,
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
    pub dir: String,
    pub option_id: String,
    pub options: Vec<FormatOption>,
    pub probe: String, // "" | probing | ready | failed
    pub probe_error: String,
    pub thumbnail: String,
    pub duration: f64,
    pub resumable: bool,
    pub start_at: Option<u64>,
    pub limit_kbps: u32,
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

    // where a paused plain file stopped
    pub parts: Vec<Part>,
    pub part_path: String,
    pub final_path: String,

    /// the site's cookies, kept in memory only (never written to disk)
    #[serde(skip)]
    pub cookies: Vec<Cookie>,
}

impl Job {
    pub fn is_running(&self) -> bool {
        matches!(self.status.as_str(), "starting" | "downloading" | "saving")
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
            if job.is_running() || job.status == "queued" {
                job.status = "paused".into();
                job.phase = "Paused when Spool closed".into();
                job.speed = 0.0;
            }
            if job.status == "pending" {
                job.status = "cancelled".into();
            }
        }
        jobs.retain(|j| j.status != "cancelled");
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
            if job.status == "done" {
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
        let keep: Vec<&Job> = snap.iter().filter(|j| j.status != "pending" && j.status != "cancelled").collect();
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
