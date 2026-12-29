//! Our own downloader for plain files: splits a file into parts and fetches them over
//! several connections at once, retrying each part where it stopped. Each part's position is
//! kept in the job, so Pause (or quitting the app) and Resume carry on from there.

use crate::jobs::{Job, JobManager, Part, Status, Stop, CANCEL, PAUSE, RUN};
use crate::util::{clean_file_name, file_name_from_url, format_bytes, unique_path};
use anyhow::{anyhow, bail, Result};
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE, RANGE};
#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MIN_PART: u64 = 1024 * 1024;

/// Most attempts a single chunk makes before giving up.
const MAX_ATTEMPTS: u64 = 8;

/// Jittered exponential backoff: 600 ms, doubling up to ~10 s, plus ±20% jitter from the clock.
/// The jitter stops many workers (or many retrying downloads) hammering a server in lock-step.
fn backoff(attempt: u64) -> Duration {
    let base = 600f64 * 2f64.powi(attempt.saturating_sub(1).min(4) as i32);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0) as f64;
    let jitter = 0.8 + (nanos % 400.0) / 1000.0; // 0.8 .. 1.2
    Duration::from_millis((base * jitter) as u64)
}

/// The `Retry-After` header, in seconds (capped). The HTTP-date form is not parsed and falls
/// back to `backoff`; nearly every server that rate-limits sends a plain number of seconds.
fn retry_after(resp: &reqwest::Response) -> Option<Duration> {
    let v = resp.headers().get(reqwest::header::RETRY_AFTER)?.to_str().ok()?;
    let secs = v.trim().parse::<u64>().ok()?;
    Some(Duration::from_secs(secs.min(120)))
}

/// Lays out the byte ranges for a ranged download: `connections * 2` chunks so a fast worker can
/// steal a slow one's tail, each at least MIN_PART bytes, or one whole range when it can't split.
fn segment_ranges(total: u64, connections: u32) -> Vec<Part> {
    if total > MIN_PART * 2 && connections > 1 {
        let chunks = (connections as u64).saturating_mul(2).clamp(1, (total / MIN_PART).max(1));
        let size = total / chunks;
        (0..chunks)
            .map(|i| Part { start: i * size, end: if i == chunks - 1 { total - 1 } else { (i + 1) * size - 1 }, done: 0 })
            .collect()
    } else {
        vec![Part { start: 0, end: total.saturating_sub(1), done: 0 }]
    }
}

/// The process-wide proxy (empty = none). Kept in sync with Settings by settings.rs, so every
/// engine and the Grab window share it without threading the URL through every call.
static PROXY: Mutex<String> = Mutex::new(String::new());

pub fn set_proxy(url: String) {
    *PROXY.lock().unwrap() = url.trim().to_string();
}

pub(crate) fn proxy_url() -> Option<String> {
    let p = PROXY.lock().unwrap().clone();
    if p.is_empty() { None } else { Some(p) }
}

pub fn client() -> reqwest::Client {
    let mut b = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::limited(10));
    if let Some(p) = proxy_url() {
        if let Ok(px) = reqwest::Proxy::all(&p) {
            b = b.proxy(px);
        }
    }
    b.build().expect("http client")
}

pub struct Probe {
    pub size: u64,
    pub ranged: bool,
    pub name: String,
    /// The server's Content-Type, lower-case, without parameters ("" when it sent none).
    pub mime: String,
    /// The file's validators, for resume (so a changed file starts over instead of corrupting).
    pub etag: Option<String>,
    pub last_modified: Option<String>,
}

fn name_from_disposition(headers: &HeaderMap) -> Option<String> {
    let v = headers.get(CONTENT_DISPOSITION)?.to_str().ok()?;
    if let Some(i) = v.find("filename*=") {
        let rest = v[i + 10..].split(';').next()?.trim().trim_matches('"');
        let encoded = rest.rsplit("''").next()?;
        return Some(file_name_from_url(&format!("/{encoded}")));
    }
    let i = v.find("filename=")?;
    Some(v[i + 9..].split(';').next()?.trim().trim_matches('"').to_string())
}

fn total_from(resp: &reqwest::Response) -> (bool, u64) {
    let ranged = resp.status().as_u16() == 206;
    let total = if ranged {
        resp.headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit('/').next())
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0)
    } else {
        resp.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0)
    };
    (ranged, total)
}

/// The file's validators, so a resume can detect that the remote file changed.
fn etag_and_modified(headers: &HeaderMap) -> (Option<String>, Option<String>) {
    let etag = headers.get(reqwest::header::ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
    let last_modified = headers.get(reqwest::header::LAST_MODIFIED).and_then(|v| v.to_str().ok()).map(str::to_string);
    (etag, last_modified)
}

/// True when the job has a stored validator that no longer matches the server's: the remote file
/// changed while the download was paused, so resuming would corrupt it.
fn validators_changed(job: &Job, p: &Probe) -> bool {
    let etag_mismatch = !job.etag.is_empty() && p.etag.as_deref().is_some_and(|e| e != job.etag.as_str());
    let lm_mismatch = !job.last_modified.is_empty() && p.last_modified.as_deref().is_some_and(|m| m != job.last_modified.as_str());
    etag_mismatch || lm_mismatch
}

/// Asks the server for the first byte: the answer tells the size, the name and whether the
/// file can be fetched in parts (and so resumed).
pub async fn probe(url: &str, headers: &HeaderMap) -> Result<Probe> {
    let resp = client().get(url).headers(headers.clone()).header(RANGE, "bytes=0-0").send().await?;
    let status = resp.status();
    if !status.is_success() {
        bail!(friendly_status(status.as_u16()));
    }
    let (ranged, total) = total_from(&resp);
    let (etag, last_modified) = etag_and_modified(resp.headers());
    let name = name_from_disposition(resp.headers()).unwrap_or_else(|| file_name_from_url(resp.url().as_str()));
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_lowercase())
        .unwrap_or_default();
    Ok(Probe { size: total, ranged, name, mime, etag, last_modified })
}

/// A token bucket shared by all of a download's connections (bytes/second, 0 = off). Tokens
/// refill continuously at `rate` and the bucket holds up to one second of burst, so a paused
/// stream can catch up briefly instead of stalling hard.
struct Limiter {
    rate: AtomicU64,
    inner: Mutex<(f64, Instant)>, // (available tokens, last refill)
}

impl Limiter {
    fn new(rate_bytes_per_sec: u64) -> Self {
        Limiter {
            rate: AtomicU64::new(rate_bytes_per_sec),
            inner: Mutex::new((rate_bytes_per_sec as f64, Instant::now())),
        }
    }

    fn set_rate(&self, kbps: u32) {
        self.rate.store(kbps as u64 * 1024, Ordering::Relaxed);
    }

    async fn take(&self, n: u64) {
        let rate = self.rate.load(Ordering::Relaxed);
        if rate == 0 {
            return;
        }
        let wait = {
            let mut g = self.inner.lock().unwrap();
            let now = Instant::now();
            let elapsed = now.duration_since(g.1).as_secs_f64();
            g.1 = now;
            let cap = rate as f64; // one second of burst
            g.0 = (g.0 + elapsed * rate as f64).min(cap);
            let need = n as f64;
            if g.0 >= need {
                g.0 -= need;
                Duration::ZERO
            } else {
                let deficit = need - g.0;
                g.0 = 0.0;
                Duration::from_secs_f64(deficit / rate as f64)
            }
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }
}

pub struct HttpRun {
    pub url: String,
    pub headers: HeaderMap,
    pub dir: PathBuf,
    /// Wanted file name (with extension); empty = the server's name.
    pub file_name: String,
    pub connections: u32,
}

/// Downloads (or resumes) a plain file. Returns the saved path, or Err("Paused"/"Cancelled").
pub async fn download(run: HttpRun, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> Result<PathBuf> {
    std::fs::create_dir_all(&run.dir)?;
    let client = client();
    let job = jobs.get(job_id).ok_or_else(|| anyhow!("missing job"))?;

    // Resume when the partial file and the part map from last time are still there.
    let mut resume = !job.parts.is_empty()
        && !job.part_path.is_empty()
        && Path::new(&job.part_path).is_file()
        && job.size > 0
        && std::fs::metadata(&job.part_path).map(|m| m.len() == job.size).unwrap_or(false);

    let (parts, part_path, final_path, total, ranged) = if resume {
        jobs.update(job_id, |j| {
            j.status = Status::Downloading;
            j.phase = "Resuming".into();
        });
        // The link may have changed or expired: check it still offers the same file in parts,
        // and (when we have a validator) that the remote file itself hasn't changed.
        let check = probe(&run.url, &run.headers).await;
        match check {
            Ok(p) if p.ranged && p.size == job.size && !validators_changed(&job, &p) => {}
            Ok(_) => resume = false,
            Err(e) => return Err(anyhow!("{e:#} The link may have expired: open the page again and download it once more.")),
        }
        if resume {
            (job.parts.clone(), PathBuf::from(&job.part_path), PathBuf::from(&job.final_path), job.size, true)
        } else {
            jobs.update(job_id, |j| j.note = "The server can't continue where it stopped, so the download starts over.".into());
            fresh(&client, &run, job_id, &jobs).await?
        }
    } else {
        fresh(&client, &run, job_id, &jobs).await?
    };

    let file = Arc::new(std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(&part_path)?);
    if total > 0 && file.metadata()?.len() != total {
        file.set_len(total)?;
    }
    let done_total = Arc::new(AtomicU64::new(parts.iter().map(|p| p.done).sum()));
    let part_done: Arc<Vec<AtomicU64>> = Arc::new(parts.iter().map(|p| AtomicU64::new(p.done)).collect());
    let limiter = Arc::new(Limiter::new(crate::core::effective_download_limit(job.limit_kbps) as u64 * 1024));

    // Reporter: progress, speed and the part map, twice a second.
    let reporter = {
        let (jobs, id, done_total, part_done, parts, limiter, stop) =
            (jobs.clone(), job_id.to_string(), done_total.clone(), part_done.clone(), parts.clone(), limiter.clone(), stop.clone());
        tokio::spawn(async move {
            let mut last = (Instant::now(), done_total.load(Ordering::Relaxed));
            let mut speed = 0.0f64;
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let now = done_total.load(Ordering::Relaxed);
                let dt = last.0.elapsed().as_secs_f64().max(0.001);
                let inst = now.saturating_sub(last.1) as f64 / dt;
                speed = if speed == 0.0 { inst } else { speed * 0.7 + inst * 0.3 };
                last = (Instant::now(), now);
                let map: Vec<Part> = parts
                    .iter()
                    .zip(part_done.iter())
                    .map(|(p, d)| Part { start: p.start, end: p.end, done: d.load(Ordering::Relaxed) })
                    .collect();
                let mut limit = 0;
                jobs.update(&id, |j| {
                    j.downloaded = now;
                    j.speed = speed;
                    j.parts = map;
                    limit = j.limit_kbps;
                    if j.status == Status::Downloading {
                        j.phase = "Downloading".into();
                        j.detail = if j.size > 0 {
                            format!("{} of {} • {}/s", format_bytes(now as f64), format_bytes(j.size as f64), format_bytes(speed))
                        } else {
                            format!("{} • {}/s", format_bytes(now as f64), format_bytes(speed))
                        };
                    }
                });
                limiter.set_rate(crate::core::effective_download_limit(limit));
                if stop.load(Ordering::Relaxed) != RUN {
                    break;
                }
            }
        })
    };
    jobs.update(job_id, |j| {
        j.status = Status::Downloading;
        j.phase = "Downloading".into();
    });

    let result: Result<()> = if ranged && (parts.len() > 1 || resume) {
        // Work-stealing: a fixed number of workers pull the next unfinished chunk from a shared
        // cursor. A fast worker picks up chunks a slow one is stuck on, so one slow socket never
        // bottlenecks the last bytes of the file.
        let shared_parts = Arc::new(parts.clone());
        let next_part = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..run.connections.max(1) {
            let ctx = WorkerCtx {
                client: client.clone(),
                url: run.url.clone(),
                headers: run.headers.clone(),
                file: file.clone(),
                parts: shared_parts.clone(),
                part_done: part_done.clone(),
                done_total: done_total.clone(),
                stop: stop.clone(),
                limiter: limiter.clone(),
                next_part: next_part.clone(),
            };
            tasks.push(tokio::spawn(run_worker(ctx)));
        }
        let mut first_err = None;
        for t in tasks {
            match t.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    // one part failing for good stops the others (they keep their positions)
                    if stop.load(Ordering::Relaxed) == RUN {
                        stop.store(PAUSE, Ordering::Relaxed);
                    }
                    first_err.get_or_insert(e);
                }
                Err(e) => {
                    first_err.get_or_insert(anyhow!(e));
                }
            }
        }
        match first_err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    } else {
        // One stream from the start (the server can't send parts).
        part_done[0].store(0, Ordering::Relaxed);
        done_total.store(0, Ordering::Relaxed);
        let resp = client.get(&run.url).headers(run.headers.clone()).send().await?;
        if !resp.status().is_success() {
            Err(anyhow!(friendly_status(resp.status().as_u16())))
        } else {
            stream_whole(resp, &file, &part_done[0], &done_total, &stop, &limiter).await
        }
    };
    // Final part map, so Resume knows where every part stopped.
    let map: Vec<Part> = parts
        .iter()
        .zip(part_done.iter())
        .map(|(p, d)| Part { start: p.start, end: p.end, done: d.load(Ordering::Relaxed) })
        .collect();
    let got = done_total.load(Ordering::Relaxed);
    reporter.abort();
    jobs.update(job_id, |j| {
        j.parts = map;
        j.downloaded = got;
        j.speed = 0.0;
    });
    drop(file);

    match stop.load(Ordering::Relaxed) {
        CANCEL => {
            let _ = std::fs::remove_file(&part_path);
            jobs.update(job_id, |j| j.parts.clear());
            bail!("Cancelled");
        }
        PAUSE if result.is_ok() => bail!("Paused"),
        _ => {}
    }
    result?;
    if total > 0 && got < total {
        bail!("The connection ended early ({} of {}).", format_bytes(got as f64), format_bytes(total as f64));
    }
    if total == 0 {
        let f = std::fs::OpenOptions::new().write(true).open(&part_path)?;
        f.set_len(got)?;
    }
    let target = if final_path.exists() {
        unique_path(final_path.parent().unwrap_or(&run.dir), &final_path.file_name().unwrap().to_string_lossy())
    } else {
        final_path.clone()
    };
    std::fs::rename(&part_path, &target)?;
    jobs.update(job_id, |j| {
        j.downloaded = got;
        j.size = got;
        j.parts.clear();
        j.part_path.clear();
    });
    Ok(target)
}

/// Starts a new download: probes, names the file and lays out the parts.
async fn fresh(
    client: &reqwest::Client,
    run: &HttpRun,
    job_id: &str,
    jobs: &Arc<JobManager>,
) -> Result<(Vec<Part>, PathBuf, PathBuf, u64, bool)> {
    jobs.update(job_id, |j| {
        j.status = Status::Starting;
        j.phase = "Connecting".into();
    });
    let resp = client.get(&run.url).headers(run.headers.clone()).header(RANGE, "bytes=0-").send().await?;
    if !resp.status().is_success() {
        bail!(friendly_status(resp.status().as_u16()));
    }
    let (ranged, total) = total_from(&resp);
    let (etag, last_modified) = etag_and_modified(resp.headers());
    let mut name = if run.file_name.is_empty() {
        name_from_disposition(resp.headers()).unwrap_or_else(|| file_name_from_url(resp.url().as_str()))
    } else {
        run.file_name.clone()
    };
    drop(resp);
    name = clean_file_name(&name);
    if !name.contains('.') {
        name.push_str(".bin");
    }
    let final_path = unique_path(&run.dir, &name);
    let part_path = PathBuf::from(format!("{}.sppart", final_path.display()));

    // A server that can't send parts gets one connection, so there is one part to show too.
    let parts: Vec<Part> = segment_ranges(total, if ranged { run.connections } else { 1 });
    let label = final_path.file_name().unwrap().to_string_lossy().to_string();
    let (pp, fp) = (part_path.display().to_string(), final_path.display().to_string());
    jobs.update(job_id, |j| {
        j.size = total;
        j.resumable = ranged;
        j.files = vec![label];
        j.connections = run.connections;
        j.parts = parts.clone();
        j.part_path = pp;
        j.final_path = fp;
        j.etag = etag.unwrap_or_default();
        j.last_modified = last_modified.unwrap_or_default();
    });
    Ok((parts, part_path, final_path, total, ranged))
}

async fn stream_whole(
    resp: reqwest::Response,
    file: &std::fs::File,
    part_done: &AtomicU64,
    done_total: &AtomicU64,
    stop: &Stop,
    limiter: &Limiter,
) -> Result<()> {
    let mut stream = resp.bytes_stream();
    let mut pos = 0u64;
    while let Some(chunk) = stream.next().await {
        if stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        let chunk = chunk?;
        write_all_at(file, &chunk, pos)?;
        pos += chunk.len() as u64;
        part_done.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        done_total.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        limiter.take(chunk.len() as u64).await;
    }
    Ok(())
}

enum AttemptError {
    /// A status that won't improve with retries (file gone, not allowed, stale range).
    Fatal(u16),
    /// A status worth retrying (429/5xx), after this long.
    Retry { code: u16, wait: Duration },
    /// The connection dropped or a write failed.
    Transient(anyhow::Error),
}

struct WorkerCtx {
    client: reqwest::Client,
    url: String,
    headers: HeaderMap,
    file: Arc<std::fs::File>,
    parts: Arc<Vec<Part>>,
    part_done: Arc<Vec<AtomicU64>>,
    done_total: Arc<AtomicU64>,
    stop: Stop,
    limiter: Arc<Limiter>,
    next_part: Arc<AtomicUsize>,
}

/// One worker: keeps claiming the next unfinished chunk until none are left. Chunks are smaller
/// than the file and shared through `next_part`, so a fast worker "steals" the chunks a stalled
/// worker would otherwise still be waiting on.
async fn run_worker(c: WorkerCtx) -> Result<()> {
    loop {
        if c.stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        let i = c.next_part.fetch_add(1, Ordering::Relaxed);
        if i >= c.parts.len() {
            return Ok(());
        }
        // A chunk already finished by a previous run (resume) is skipped.
        if c.parts[i].start + c.part_done[i].load(Ordering::Relaxed) > c.parts[i].end {
            continue;
        }
        fetch_part(&c, i).await?;
    }
}

/// Downloads one chunk's remaining byte range, retrying transient failures with jittered
/// backoff and honouring `Retry-After`. Never retries 404/410/416/401/403.
async fn fetch_part(c: &WorkerCtx, index: usize) -> Result<()> {
    let start = c.parts[index].start;
    let end = c.parts[index].end;
    let mut attempts = 0u64;
    loop {
        if c.stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        let pos = start + c.part_done[index].load(Ordering::Relaxed);
        if pos > end {
            return Ok(());
        }
        let mut h = c.headers.clone();
        h.insert(RANGE, HeaderValue::from_str(&format!("bytes={pos}-{}", end))?);

        let outcome: Result<(), AttemptError> = async {
            let resp = match c.client.get(&c.url).headers(h).send().await {
                Ok(r) => r,
                Err(e) => return Err(AttemptError::Transient(e.into())),
            };
            let code = resp.status().as_u16();
            if code != 206 {
                return Err(match code {
                    404 | 410 | 416 | 401 | 403 => AttemptError::Fatal(code),
                    _ => AttemptError::Retry { code, wait: retry_after(&resp).unwrap_or_else(|| backoff(attempts)) },
                });
            }
            let mut stream = resp.bytes_stream();
            let mut at = pos;
            while let Some(chunk) = stream.next().await {
                if c.stop.load(Ordering::Relaxed) != RUN {
                    return Ok(());
                }
                let chunk = match chunk {
                    Ok(c) => c,
                    Err(e) => return Err(AttemptError::Transient(e.into())),
                };
                let take = chunk.len().min((end + 1 - at) as usize);
                write_all_at(&c.file, &chunk[..take], at).map_err(|e| AttemptError::Transient(e.into()))?;
                at += take as u64;
                c.part_done[index].fetch_add(take as u64, Ordering::Relaxed);
                c.done_total.fetch_add(take as u64, Ordering::Relaxed);
                c.limiter.take(take as u64).await;
                if at > end {
                    break;
                }
            }
            Ok(())
        }
        .await;

        if c.stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        if start + c.part_done[index].load(Ordering::Relaxed) > end {
            return Ok(()); // this chunk is complete
        }
        attempts += 1;
        match outcome {
            Err(AttemptError::Fatal(code)) => bail!(friendly_status(code)),
            Err(AttemptError::Retry { code, wait }) => {
                if attempts > MAX_ATTEMPTS {
                    bail!(friendly_status(code));
                }
                tokio::time::sleep(wait).await;
            }
            Err(AttemptError::Transient(e)) => {
                // A refusal won't get better by retrying fast.
                if format!("{e}").contains("refused") && attempts > 2 {
                    return Err(e);
                }
                if attempts > MAX_ATTEMPTS {
                    return Err(e);
                }
                tokio::time::sleep(backoff(attempts)).await;
            }
            Ok(()) => {
                // The stream ended before the chunk finished: retry the remainder.
                if attempts > MAX_ATTEMPTS {
                    bail!("The server kept ending this part early.");
                }
                tokio::time::sleep(backoff(attempts)).await;
            }
        }
    }
}

fn write_all_at(file: &std::fs::File, mut buf: &[u8], mut offset: u64) -> std::io::Result<()> {
    while !buf.is_empty() {
        #[cfg(windows)]
        let n = file.seek_write(buf, offset)?;
        #[cfg(unix)]
        let n = file.write_at(buf, offset)?;
        buf = &buf[n..];
        offset += n as u64;
    }
    Ok(())
}

pub fn friendly_status(code: u16) -> String {
    match code {
        401 | 403 => format!("The site refused the download (error {code}). It may need you to be signed in, or the link has expired."),
        404 | 410 => format!("The file is no longer there (error {code})."),
        416 => "The server couldn't continue where it stopped.".into(),
        _ => format!("The server answered with error {code}."),
    }
}

#[cfg(test)]
mod tests {
    use super::{segment_ranges, MIN_PART};

    #[test]
    fn segments_are_contiguous_and_cover_the_file() {
        let total = 100 * 1024 * 1024u64;
        let parts = segment_ranges(total, 8);
        assert!(parts.len() > 8, "more chunks than workers so a worker can steal");
        assert_eq!(parts[0].start, 0);
        assert_eq!(parts.last().unwrap().end, total - 1);
        for w in parts.windows(2) {
            assert_eq!(w[0].end + 1, w[1].start, "chunks are contiguous");
        }
        for p in &parts {
            assert!(p.end - p.start + 1 >= MIN_PART, "every chunk meets the minimum size");
        }
    }

    #[test]
    fn small_files_get_one_segment() {
        assert_eq!(segment_ranges(1024, 8).len(), 1);
        assert_eq!(segment_ranges(2 * MIN_PART - 1, 8).len(), 1);
    }
}
