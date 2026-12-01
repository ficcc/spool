//! The outside tools Spool drives: yt-dlp (YouTube and 1000+ sites), ffmpeg (joining
//! picture and sound, converting audio) and a small JavaScript runtime yt-dlp needs for YouTube.
//! They live in %LOCALAPPDATA%\Spool\tools.
//!
//! Nothing here downloads or updates on its own: the app checks, tells the person what it found,
//! and only `setup()` / `update_ytdlp()` (called after they say yes) change anything.

use crate::util::{data_dir, CREATE_NO_WINDOW};
use anyhow::{bail, Context, Result};
use futures_util::StreamExt;
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YTDLP_LATEST_API: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const FFMPEG_URL: &str = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";
const QJS_URL: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-windows-x86_64.exe";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
    /// yt-dlp is installed, so videos can be downloaded
    pub ready: bool,
    pub busy: bool,
    pub message: String,
    pub ytdlp_version: String,
    pub ffmpeg: bool,
    pub js_runtime: String,
    /// What setup would download, in words ("yt-dlp (23 MB)"); empty when nothing is missing.
    pub missing: Vec<String>,
    pub checking: bool,
    pub latest_ytdlp: String,
    pub update_available: bool,
    pub last_check: u64,
    pub check_failed: bool,
}

pub struct Tools {
    dir: PathBuf,
    status: Mutex<ToolsStatus>,
    ffmpeg_dir: Mutex<Option<PathBuf>>,
    js: Mutex<Option<(String, PathBuf)>>,
    work: tokio::sync::Mutex<()>,
    on_change: Mutex<Option<Box<dyn Fn(ToolsStatus) + Send + Sync>>>,
}

fn find_on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// "2026.11.23" < "2026.12.01" (yt-dlp versions are dates, sometimes with a fourth part).
pub fn version_newer(latest: &str, current: &str) -> bool {
    let parse = |v: &str| v.trim().trim_start_matches('v').split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parse(latest) > parse(current)
}

impl Tools {
    pub fn new() -> Self {
        let dir = data_dir().join("tools");
        let _ = std::fs::create_dir_all(&dir);
        Tools {
            dir,
            status: Mutex::new(ToolsStatus { message: "Checking download tools…".into(), ..Default::default() }),
            ffmpeg_dir: Mutex::new(None),
            js: Mutex::new(None),
            work: tokio::sync::Mutex::new(()),
            on_change: Mutex::new(None),
        }
    }

    pub fn set_listener(&self, f: impl Fn(ToolsStatus) + Send + Sync + 'static) {
        *self.on_change.lock().unwrap() = Some(Box::new(f));
    }

    pub fn status(&self) -> ToolsStatus {
        self.status.lock().unwrap().clone()
    }

    fn set(&self, f: impl FnOnce(&mut ToolsStatus)) {
        let snap = {
            let mut s = self.status.lock().unwrap();
            f(&mut s);
            s.clone()
        };
        if let Some(cb) = self.on_change.lock().unwrap().as_ref() {
            cb(snap);
        }
    }

    pub fn ytdlp(&self) -> PathBuf {
        self.dir.join("yt-dlp.exe")
    }

    pub fn ffmpeg_dir(&self) -> Option<PathBuf> {
        self.ffmpeg_dir.lock().unwrap().clone()
    }

    pub fn js_runtime(&self) -> Option<(String, PathBuf)> {
        self.js.lock().unwrap().clone()
    }

    fn find_ffmpeg(&self) -> Option<PathBuf> {
        if self.dir.join("ffmpeg.exe").is_file() {
            Some(self.dir.clone())
        } else {
            find_on_path("ffmpeg.exe").and_then(|p| p.parent().map(Path::to_path_buf))
        }
    }

    fn find_js(&self) -> Option<(String, PathBuf)> {
        ["deno", "node", "bun"]
            .iter()
            .find_map(|n| find_on_path(&format!("{n}.exe")).map(|p| (n.to_string(), p)))
            .or_else(|| {
                let q = self.dir.join("qjs.exe");
                q.is_file().then(|| ("quickjs".to_string(), q))
            })
    }

    /// Looks at what is installed (downloads nothing) and reports what setup would add.
    pub async fn detect(&self) {
        let ff = self.find_ffmpeg();
        let js = self.find_js();
        *self.ffmpeg_dir.lock().unwrap() = ff.clone();
        *self.js.lock().unwrap() = js.clone();
        let has_ytdlp = self.ytdlp().is_file();
        let version = if has_ytdlp { self.ytdlp_version().await.unwrap_or_default() } else { String::new() };
        let mut missing = vec![];
        if !has_ytdlp {
            missing.push("yt-dlp (about 23 MB)".to_string());
        }
        if ff.is_none() {
            missing.push("ffmpeg (about 140 MB)".to_string());
        }
        if js.is_none() {
            missing.push("a small JavaScript runtime for YouTube (about 2 MB)".to_string());
        }
        self.set(|s| {
            s.ready = has_ytdlp;
            s.ytdlp_version = version;
            s.ffmpeg = ff.is_some();
            s.js_runtime = js.map(|(n, _)| n).unwrap_or_default();
            s.missing = missing;
            s.busy = false;
            s.message = if has_ytdlp { "Ready".into() } else { "Video downloads need setting up".into() };
        });
    }

    /// Downloads whatever is missing. Only called after the person agreed.
    pub async fn setup(&self) -> Result<()> {
        let _guard = self.work.lock().await;
        let result = self.setup_inner().await;
        if let Err(e) = &result {
            self.set(|s| {
                s.busy = false;
                s.message = format!("Setup didn't finish: {e:#}. Check the internet connection and try again.");
            });
        }
        self.detect().await;
        result
    }

    async fn setup_inner(&self) -> Result<()> {
        self.set(|s| s.busy = true);
        if !self.ytdlp().is_file() {
            self.fetch(YTDLP_URL, &self.ytdlp(), "yt-dlp").await?;
        }
        if self.find_ffmpeg().is_none() {
            let zip_path = self.dir.join("ffmpeg.zip");
            self.fetch(FFMPEG_URL, &zip_path, "ffmpeg").await?;
            self.set(|s| s.message = "Unpacking ffmpeg…".into());
            let (dir, zp) = (self.dir.clone(), zip_path.clone());
            tokio::task::spawn_blocking(move || extract_ffmpeg(&zp, &dir)).await??;
            let _ = std::fs::remove_file(&zip_path);
        }
        if self.find_js().is_none() {
            // YouTube still works without it, with fewer qualities, so a failure here is not fatal.
            let _ = self.fetch(QJS_URL, &self.dir.join("qjs.exe"), "JavaScript runtime").await;
        }
        Ok(())
    }

    /// Asks GitHub for the newest yt-dlp. Changes nothing.
    pub async fn check_updates(&self) {
        if !self.ytdlp().is_file() {
            return;
        }
        self.set(|s| {
            s.checking = true;
            s.check_failed = false;
        });
        let latest = async {
            let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(20)).build()?;
            let v: serde_json::Value = client
                .get(YTDLP_LATEST_API)
                .header("User-Agent", "Spool")
                .header("Accept", "application/vnd.github+json")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            anyhow::Ok(v.get("tag_name").and_then(|t| t.as_str()).unwrap_or("").to_string())
        }
        .await;
        let current = self.status().ytdlp_version;
        self.set(|s| {
            s.checking = false;
            s.last_check = crate::jobs::now_ms();
            match latest {
                Ok(tag) if !tag.is_empty() => {
                    s.latest_ytdlp = tag.clone();
                    s.update_available = version_newer(&tag, &current);
                }
                _ => s.check_failed = true,
            }
        });
    }

    pub async fn ytdlp_version(&self) -> Option<String> {
        let out = tokio::process::Command::new(self.ytdlp())
            .arg("--version")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .ok()?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// yt-dlp.exe replaces itself with the newest release. Only called after the person agreed.
    pub async fn update_ytdlp(&self) -> Result<String> {
        let _guard = self.work.lock().await;
        self.set(|s| {
            s.busy = true;
            s.message = "Updating yt-dlp…".into();
        });
        let out = tokio::process::Command::new(self.ytdlp())
            .arg("-U")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .context("yt-dlp did not start")?;
        let version = self.ytdlp_version().await.unwrap_or_default();
        let ok = out.status.success();
        self.set(|s| {
            s.busy = false;
            s.ytdlp_version = version.clone();
            s.update_available = ok && version_newer(&s.latest_ytdlp, &version);
            s.message = if ok { "Ready".into() } else { "Could not update yt-dlp right now.".into() };
        });
        if ok {
            Ok(version)
        } else {
            bail!(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    async fn fetch(&self, url: &str, dest: &Path, label: &str) -> Result<()> {
        let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build()?;
        let resp = client.get(url).header("User-Agent", "Spool").send().await?;
        if !resp.status().is_success() {
            bail!("{label}: HTTP {}", resp.status());
        }
        let total = resp.content_length().unwrap_or(0);
        let tmp = dest.with_extension("download");
        let mut file = std::fs::File::create(&tmp)?;
        let mut got = 0u64;
        let mut last_pct = 101;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            file.write_all(&chunk)?;
            got += chunk.len() as u64;
            let pct = if total > 0 { got * 100 / total } else { 0 };
            if pct != last_pct {
                last_pct = pct;
                self.set(|s| s.message = format!("Downloading {label} ({pct}%)…"));
            }
        }
        drop(file);
        std::fs::rename(&tmp, dest)?;
        Ok(())
    }
}

fn extract_ffmpeg(zip_path: &Path, dir: &Path) -> Result<()> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip_path)?)?;
    let mut found = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.name().replace('\\', "/");
        let file = name.rsplit('/').next().unwrap_or("").to_string();
        if name.contains("/bin/") && (file == "ffmpeg.exe" || file == "ffprobe.exe") {
            let mut out = std::fs::File::create(dir.join(&file))?;
            std::io::copy(&mut entry, &mut out)?;
            found += 1;
        }
    }
    if found < 2 {
        bail!("ffmpeg archive did not contain the programs");
    }
    Ok(())
}
