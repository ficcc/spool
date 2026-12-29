//! The outside tools Spool drives: yt-dlp (YouTube and 1000+ sites), ffmpeg (joining
//! picture and sound, converting audio) and a small JavaScript runtime yt-dlp needs for YouTube.
//! They live in the tools folder inside the data folder (see util::data_dir).
//!
//! Nothing here downloads or updates on its own: the app checks, tells the person what it found,
//! and only `setup()` / `update_ytdlp()` (called after they say yes) change anything.

use crate::util::{data_dir, exe_name, NoWindow};
use anyhow::{bail, Context, Result};
use futures_util::StreamExt;
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const YTDLP_LATEST_API: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";

/// Where each tool comes from on this system, and how big the download is (for the question
/// the app asks before setup).
#[cfg(windows)]
mod source {
    pub const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
    pub const YTDLP_SIZE: &str = "about 23 MB";
    /// One zip holding bin/ffmpeg.exe and bin/ffprobe.exe.
    pub const FFMPEG: &[&str] = &["https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"];
    pub const FFMPEG_SIZE: &str = "about 140 MB";
    pub const QJS: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-windows-x86_64.exe";
}

#[cfg(target_os = "macos")]
mod source {
    /// A universal build (Apple silicon and Intel).
    pub const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
    pub const YTDLP_SIZE: &str = "about 37 MB";
    /// yt-dlp's FFmpeg-Builds has no macOS version, so these are Martin Riedl's static macOS
    /// builds: one zip for ffmpeg, one for ffprobe.
    #[cfg(target_arch = "aarch64")]
    pub const FFMPEG: &[&str] = &[
        "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip",
        "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffprobe.zip",
    ];
    #[cfg(not(target_arch = "aarch64"))]
    pub const FFMPEG: &[&str] = &[
        "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip",
        "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffprobe.zip",
    ];
    pub const FFMPEG_SIZE: &str = "about 55 MB";
    #[cfg(target_arch = "aarch64")]
    pub const QJS: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-darwin-arm64";
    #[cfg(not(target_arch = "aarch64"))]
    pub const QJS: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-darwin-x86_64";
}

#[cfg(all(unix, not(target_os = "macos")))]
mod source {
    #[cfg(target_arch = "aarch64")]
    pub const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64";
    #[cfg(not(target_arch = "aarch64"))]
    pub const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
    pub const YTDLP_SIZE: &str = "about 41 MB";
    /// One .tar.xz holding <folder>/bin/ffmpeg and <folder>/bin/ffprobe.
    #[cfg(target_arch = "aarch64")]
    pub const FFMPEG: &[&str] = &["https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz"];
    #[cfg(not(target_arch = "aarch64"))]
    pub const FFMPEG: &[&str] = &["https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz"];
    pub const FFMPEG_SIZE: &str = "about 65 MB";
    #[cfg(target_arch = "aarch64")]
    pub const QJS: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-linux-aarch64";
    #[cfg(not(target_arch = "aarch64"))]
    pub const QJS: &str = "https://github.com/quickjs-ng/quickjs/releases/latest/download/qjs-linux-x86_64";
}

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

/// Finds a program (named without ".exe") on PATH. Apps started from the Dock or a desktop
/// menu get a short PATH on macOS and Linux, so the usual Homebrew and per-user install folders
/// are looked in too.
fn find_on_path(name: &str) -> Option<PathBuf> {
    let file = exe_name(name);
    #[cfg_attr(windows, allow(unused_mut))]
    let mut folders: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    #[cfg(unix)]
    {
        folders.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
        if let Some(home) = dirs::home_dir() {
            folders.extend([".deno/bin", ".bun/bin", ".local/bin"].map(|d| home.join(d)));
        }
    }
    folders.into_iter().map(|d| d.join(&file)).find(|p| p.is_file())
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
        self.dir.join(exe_name("yt-dlp"))
    }

    pub fn ffmpeg_dir(&self) -> Option<PathBuf> {
        self.ffmpeg_dir.lock().unwrap().clone()
    }

    pub fn js_runtime(&self) -> Option<(String, PathBuf)> {
        self.js.lock().unwrap().clone()
    }

    fn find_ffmpeg(&self) -> Option<PathBuf> {
        if self.dir.join(exe_name("ffmpeg")).is_file() {
            Some(self.dir.clone())
        } else {
            find_on_path("ffmpeg").and_then(|p| p.parent().map(Path::to_path_buf))
        }
    }

    fn find_js(&self) -> Option<(String, PathBuf)> {
        ["deno", "node", "bun"]
            .iter()
            .find_map(|n| find_on_path(n).map(|p| (n.to_string(), p)))
            .or_else(|| {
                let q = self.dir.join(exe_name("qjs"));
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
            missing.push(format!("yt-dlp ({})", source::YTDLP_SIZE));
        }
        if ff.is_none() {
            missing.push(format!("ffmpeg ({})", source::FFMPEG_SIZE));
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
        self.detect().await;
        // (the window shows this; detect() would have overwritten it in the status)
        result.map_err(|e| anyhow::anyhow!("Setup didn't finish: {e:#}. Check the internet connection and try again."))
    }

    async fn setup_inner(&self) -> Result<()> {
        self.set(|s| s.busy = true);
        if !self.ytdlp().is_file() {
            self.fetch(source::YTDLP, &self.ytdlp(), "yt-dlp").await?;
        }
        if self.find_ffmpeg().is_none() {
            let mut archives = Vec::new();
            for (i, url) in source::FFMPEG.iter().enumerate() {
                let ext = if url.ends_with(".tar.xz") { "tar.xz" } else { "zip" };
                let path = self.dir.join(format!("ffmpeg-{i}.{ext}"));
                self.fetch(url, &path, "ffmpeg").await?;
                archives.push(path);
            }
            self.set(|s| s.message = "Unpacking ffmpeg…".into());
            let (dir, list) = (self.dir.clone(), archives.clone());
            let unpacked = tokio::task::spawn_blocking(move || extract_ffmpeg(&list, &dir)).await?;
            for a in &archives {
                let _ = std::fs::remove_file(a);
            }
            unpacked?;
        }
        if self.find_js().is_none() {
            // YouTube still works without it, with fewer qualities, so a failure here is not fatal.
            let _ = self.fetch(source::QJS, &self.dir.join(exe_name("qjs")), "JavaScript runtime").await;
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
            .no_window()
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
            .no_window()
            .output()
            .await;
        let out = match out {
            Ok(out) => out,
            Err(e) => {
                self.set(|s| {
                    s.busy = false;
                    s.message = "Could not update yt-dlp right now.".into();
                });
                return Err(e).context("yt-dlp did not start");
            }
        };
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
        set_executable(dest);
        Ok(())
    }
}

/// Programs downloaded on macOS and Linux need the "may run" permission.
fn set_executable(_path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(_path, std::fs::Permissions::from_mode(0o755));
    }
}

/// Takes ffmpeg and ffprobe out of the downloaded archives (zip, or .tar.xz on Linux) and puts
/// them in the tools folder.
fn extract_ffmpeg(archives: &[PathBuf], dir: &Path) -> Result<()> {
    let wanted = [exe_name("ffmpeg"), exe_name("ffprobe")];
    for archive in archives {
        if archive.to_string_lossy().ends_with(".tar.xz") {
            untar(archive, dir, &wanted)?;
        } else {
            unzip(archive, dir, &wanted)?;
        }
    }
    if !wanted.iter().all(|w| dir.join(w).is_file()) {
        bail!("ffmpeg archive did not contain the programs");
    }
    Ok(())
}

fn unzip(zip_path: &Path, dir: &Path, wanted: &[String]) -> Result<()> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip_path)?)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().replace('\\', "/");
        let file = name.rsplit('/').next().unwrap_or("").to_string();
        if wanted.contains(&file) {
            let mut out = std::fs::File::create(dir.join(&file))?;
            std::io::copy(&mut entry, &mut out)?;
            drop(out);
            set_executable(&dir.join(&file));
        }
    }
    Ok(())
}

/// The Linux builds come as .tar.xz; the system's own tar unpacks them (every desktop Linux has
/// tar and xz).
#[cfg(all(unix, not(target_os = "macos")))]
fn untar(archive: &Path, dir: &Path, wanted: &[String]) -> Result<()> {
    let tmp = dir.join("ffmpeg-unpack");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp)?;
    let patterns: Vec<String> = wanted.iter().map(|w| format!("*/bin/{w}")).collect();
    let status = std::process::Command::new("tar")
        .arg("-xJf")
        .arg(archive)
        .arg("-C")
        .arg(&tmp)
        .arg("--wildcards")
        .args(&patterns)
        .status()
        .context("tar did not start")?;
    let result = (|| {
        if !status.success() {
            bail!("tar could not unpack ffmpeg ({status})");
        }
        for top in std::fs::read_dir(&tmp)?.flatten() {
            for w in wanted {
                let from = top.path().join("bin").join(w);
                if from.is_file() {
                    std::fs::copy(&from, dir.join(w))?;
                    set_executable(&dir.join(w));
                }
            }
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn untar(_archive: &Path, _dir: &Path, _wanted: &[String]) -> Result<()> {
    bail!("unexpected .tar.xz ffmpeg archive")
}
