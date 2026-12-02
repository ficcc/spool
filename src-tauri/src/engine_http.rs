//! Our own downloader for plain files: splits a file into parts and fetches them over
//! several connections at once, retrying each part where it stopped. Each part's position is
//! kept in the job, so Pause (or quitting the app) and Resume carry on from there.

use crate::jobs::{JobManager, Part, Stop, CANCEL, PAUSE, RUN};
use crate::util::{clean_name, file_name_from_url, format_bytes, unique_path};
use anyhow::{anyhow, bail, Result};
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE, RANGE};
#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MIN_PART: u64 = 1024 * 1024;

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .expect("http client")
}

pub struct Probe {
    pub size: u64,
    pub ranged: bool,
    pub name: String,
    /// The server's Content-Type, lower-case, without parameters ("" when it sent none).
    pub mime: String,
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

/// Asks the server for the first byte: the answer tells the size, the name and whether the
/// file can be fetched in parts (and so resumed).
pub async fn probe(url: &str, headers: &HeaderMap) -> Result<Probe> {
    let resp = client().get(url).headers(headers.clone()).header(RANGE, "bytes=0-0").send().await?;
    let status = resp.status();
    if !status.is_success() {
        bail!(friendly_status(status.as_u16()));
    }
    let (ranged, total) = total_from(&resp);
    let name = name_from_disposition(resp.headers()).unwrap_or_else(|| file_name_from_url(resp.url().as_str()));
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_lowercase())
        .unwrap_or_default();
    Ok(Probe { size: total, ranged, name, mime })
}

/// Shared speed limit for all of a download's connections (bytes per second, 0 = none).
struct Limiter {
    rate: AtomicU32,
    window: Mutex<(Instant, u64)>,
}

impl Limiter {
    async fn take(&self, n: u64) {
        let kbps = self.rate.load(Ordering::Relaxed) as u64;
        if kbps == 0 {
            return;
        }
        let wait = {
            let mut w = self.window.lock().unwrap();
            if w.0.elapsed() > Duration::from_secs(2) {
                *w = (Instant::now(), 0);
            }
            w.1 += n;
            let should_take = Duration::from_secs_f64(w.1 as f64 / (kbps * 1024) as f64);
            should_take.saturating_sub(w.0.elapsed())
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
            j.status = "downloading".into();
            j.phase = "Resuming".into();
        });
        // The link may have changed or expired: check it still offers the same file in parts.
        let check = probe(&run.url, &run.headers).await;
        match check {
            Ok(p) if p.ranged && p.size == job.size => {}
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
    let limiter = Arc::new(Limiter {
        rate: AtomicU32::new(job.limit_kbps),
        window: Mutex::new((Instant::now(), 0)),
    });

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
                    if j.status == "downloading" {
                        j.phase = "Downloading".into();
                        j.detail = if j.size > 0 {
                            format!("{} of {} • {}/s", format_bytes(now as f64), format_bytes(j.size as f64), format_bytes(speed))
                        } else {
                            format!("{} • {}/s", format_bytes(now as f64), format_bytes(speed))
                        };
                    }
                });
                limiter.rate.store(limit, Ordering::Relaxed);
                if stop.load(Ordering::Relaxed) != RUN {
                    break;
                }
            }
        })
    };
    jobs.update(job_id, |j| {
        j.status = "downloading".into();
        j.phase = "Downloading".into();
    });

    let result: Result<()> = if ranged && parts.len() > 1 || (ranged && resume) {
        let mut tasks = Vec::new();
        for (i, p) in parts.iter().enumerate() {
            if p.start + p.done > p.end {
                continue; // this part is complete
            }
            let ctx = PartCtx {
                client: client.clone(),
                url: run.url.clone(),
                headers: run.headers.clone(),
                file: file.clone(),
                start: p.start,
                end: p.end,
                index: i,
                part_done: part_done.clone(),
                done_total: done_total.clone(),
                stop: stop.clone(),
                limiter: limiter.clone(),
            };
            tasks.push(tokio::spawn(fetch_part(ctx)));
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
        j.status = "starting".into();
        j.phase = "Connecting".into();
    });
    let resp = client.get(&run.url).headers(run.headers.clone()).header(RANGE, "bytes=0-").send().await?;
    if !resp.status().is_success() {
        bail!(friendly_status(resp.status().as_u16()));
    }
    let (ranged, total) = total_from(&resp);
    let mut name = if run.file_name.is_empty() {
        name_from_disposition(resp.headers()).unwrap_or_else(|| file_name_from_url(resp.url().as_str()))
    } else {
        run.file_name.clone()
    };
    drop(resp);
    name = clean_name(&name);
    if !name.contains('.') {
        name.push_str(".bin");
    }
    let final_path = unique_path(&run.dir, &name);
    let part_path = PathBuf::from(format!("{}.sppart", final_path.display()));

    let parts: Vec<Part> = if ranged && total > MIN_PART * 2 && run.connections > 1 {
        let n = (run.connections as u64).min(total / MIN_PART).max(1);
        let size = total / n;
        (0..n)
            .map(|i| Part { start: i * size, end: if i == n - 1 { total - 1 } else { (i + 1) * size - 1 }, done: 0 })
            .collect()
    } else {
        vec![Part { start: 0, end: total.saturating_sub(1), done: 0 }]
    };
    let label = final_path.file_name().unwrap().to_string_lossy().to_string();
    let count = parts.len() as u32;
    let (pp, fp) = (part_path.display().to_string(), final_path.display().to_string());
    jobs.update(job_id, |j| {
        j.size = total;
        j.resumable = ranged;
        j.files = vec![label];
        j.connections = count;
        j.parts = parts.clone();
        j.part_path = pp;
        j.final_path = fp;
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

struct PartCtx {
    client: reqwest::Client,
    url: String,
    headers: HeaderMap,
    file: Arc<std::fs::File>,
    start: u64,
    end: u64,
    index: usize,
    part_done: Arc<Vec<AtomicU64>>,
    done_total: Arc<AtomicU64>,
    stop: Stop,
    limiter: Arc<Limiter>,
}

async fn fetch_part(c: PartCtx) -> Result<()> {
    let mut attempts = 0u64;
    loop {
        let pos = c.start + c.part_done[c.index].load(Ordering::Relaxed);
        if pos > c.end || c.stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        let mut h = c.headers.clone();
        h.insert(RANGE, HeaderValue::from_str(&format!("bytes={pos}-{}", c.end))?);
        let result: Result<()> = async {
            let resp = c.client.get(&c.url).headers(h).send().await?;
            if resp.status().as_u16() != 206 {
                bail!(friendly_status(resp.status().as_u16()));
            }
            let mut stream = resp.bytes_stream();
            let mut at = pos;
            while let Some(chunk) = stream.next().await {
                if c.stop.load(Ordering::Relaxed) != RUN {
                    return Ok(());
                }
                let chunk = chunk?;
                let take = chunk.len().min((c.end + 1 - at) as usize);
                write_all_at(&c.file, &chunk[..take], at)?;
                at += take as u64;
                c.part_done[c.index].fetch_add(take as u64, Ordering::Relaxed);
                c.done_total.fetch_add(take as u64, Ordering::Relaxed);
                c.limiter.take(take as u64).await;
                if at > c.end {
                    break;
                }
            }
            Ok(())
        }
        .await;
        if c.stop.load(Ordering::Relaxed) != RUN {
            return Ok(());
        }
        let now = c.start + c.part_done[c.index].load(Ordering::Relaxed);
        if now > c.end {
            return Ok(());
        }
        attempts += 1;
        if attempts > 8 {
            return Err(result.err().unwrap_or_else(|| anyhow!("The server kept closing the connection.")));
        }
        if let Err(e) = &result {
            // a refusal won't get better by retrying fast
            if format!("{e}").contains("refused") && attempts > 2 {
                return result;
            }
        }
        tokio::time::sleep(Duration::from_millis(600 * attempts)).await;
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
