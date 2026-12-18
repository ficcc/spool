# Torrent Engine Swap to librqbit — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Spool's aria2c torrent daemon with librqbit 9.1 embedded in the Spool process, keeping every existing torrent flow and adding default-on seeding with a global stop-seeding switch, per-peer stats data, and a cached `.torrent` store.

**Architecture:** `engine_torrent.rs` owns one process-wide librqbit `Session` and a registry of live/paused/seeding handles, keyed by info-hash hex. `core::start` still spawns one task per job; `engine_torrent::download` resolves metadata, adds or attaches the torrent, polls stats, and returns when the download finishes, leaving seeding to a small poller. Pure mapping helpers (JSON → Job/DTOs, folder rules, proxy, duplicates) live in a new `torrent_map.rs` so they can be tested without a network. aria2 is deleted; the torrent tool auto-download, JSON-RPC client and exit hook go with it.

**Tech Stack:** Rust (Tauri 2 app, edition 2021), librqbit 9.1.0 (Apache-2.0), tokio, serde_json; React/TypeScript UI; NSIS installer via `npx tauri build`.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-engine-librqbit-design.md` (read it with this plan; the plan argues from it).

## Global Constraints

- App version stays `1.0.6` in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package.json`, `extension/manifest.json` (`node scripts/check-version.mjs` → four `ok 1.0.6`).
- Add `librqbit = "9.1"` (Cargo.lock pins 9.1.0); raise the app's `rust-version` from `1.80` to `1.85` (librqbit is edition 2024). Keep Spool's own `reqwest = "0.12"`.
- No commit, push, tag, publish or install without the user's explicit go-ahead. The commit steps below are deferred until then; record a `Ruling:` in the ledger when a task completes without its commit.
- `Job.torrent` stays small (live numbers only); files/peers are fetched only through `torrent_details`.
- Windows-first; CI (`.github/workflows/check.yml`) builds Windows, macOS and Ubuntu 22.04 — keep all three compiling.
- No secrets, tokens or telemetry in code, job data or logs.
- The design doc and all code stay uncommitted on `feature/download-engine`.

## Review Focus

1. Adding the same torrent twice (same magnet twice, magnet plus its `.torrent`, `.torrent` URL whose hash is already in the list, Explorer opened twice): one job, focused, never two jobs sharing one librqbit handle with conflicting folders/pause/remove. Pinned by Task 2's `find_duplicate_job_skips_self_and_cancelled`, Task 3's request/engine checks and Task 5 manual check 3.
2. A magnet with no metadata yet (slow or no peers): the row says "Fetching metadata"; Pause and Cancel take effect promptly instead of the job hanging in Starting. Pinned by Task 3's stop-aware resolve step and Task 5 manual check 4.
3. Seeding lifecycle (default keeps seeding; the Settings switch stops at completion even when toggled mid-download; turning it on stops current seeds; Remove stops seeding; restart resumes seeding only while the switch is off): no stale "Seeding" phase or uploads after Remove/switch-off. Pinned by Task 1's settings test, Task 2's `apply_seed_stats_*` / `phase_after_finish_names_*`, Task 3's poller and Task 5 manual check 8.
4. A multi-file torrent with a hostile or odd name (absolute path, `/`, `\`, `..`, reserved or empty): every file stays under `<job.dir>/<clean_name(name)>`; single-file and multi-file completion paths point at real files that hooks/checksum can use. Pinned by Task 2's `torrent_folder_keeps_names_inside_the_download_folder` / `torrent_paths_skip_escapes` and Task 5 manual check 7.
5. A configured proxy (`socks5://` / `socks5h://` vs `http://` / `https://`): torrents use only SOCKS at session start; HTTP(S) proxies never break torrent peer connections and stay for web downloads; the panel and Settings say a change needs a restart. Pinned by Task 2's `torrent_proxy_accepts_only_socks`, Task 4 copy and Task 5 manual check 9.

## File Structure

- `src-tauri/src/torrent_map.rs` (new): pure helpers and DTOs — proxy rule, folder/path/cache safety, stats/peer/file mapping from serialized librqbit data, duplicate finder, seeding phase names.
- `src-tauri/src/engine_torrent.rs` (rewritten): librqbit `Session` lifecycle, metadata resolution, add/attach, download loop, seeding poller, details, stop/forget, seeding restore, local `.torrent` hash helper.
- `src-tauri/src/aria2.rs` (deleted): old daemon, RPC and proxy helpers go away.
- `src-tauri/src/settings.rs`: new `stop_seeding_after_download` field (default false) and its tests.
- `src-tauri/src/jobs.rs`: `TorrentInfo.seeding`; comment that `gid` is the info-hash hex.
- `src-tauri/src/core.rs`: `TorrentRun` call, finished phase, Cancel keeps hash/cache via `stop`, Remove uses `forget`, one-job-per-hash check and focus in `request`.
- `src-tauri/src/lib.rs`: `mod torrent_map;`, remove `mod aria2;` and the exit hook, `set_settings` stops current seeds when switched on, startup seeding restore, keep `torrent_details`/`take_view`.
- `src-tauri/src/tools.rs`: remove aria2c constants, `aria2c()`, `ensure_aria2c()`, the missing/setup entries.
- `src-tauri/Cargo.toml` + `Cargo.lock`: librqbit dependency and Rust version.
- `src/desktop/api.ts`: `TorrentInfo.seeding`, `Settings.stopSeedingAfterDownload`, new `TorrentPeer` shape, comment updates.
- `src/desktop/TorrentsView.tsx`: derived per-peer rates and new peer rows; new proxy note copy.
- `src/desktop/SettingsView.tsx`: "Stop seeding after download" switch row; proxy description update.

---

### Task 1: Seeding fields on Job and Settings

**Files:**
- Modify: `src-tauri/src/settings.rs`
- Modify: `src-tauri/src/jobs.rs` (the `TorrentInfo` struct and the existing `torrent_info_uses_camel_case_and_defaults` test)

**Interfaces:**
- Produces: `Settings.stop_seeding_after_download: bool` (serde camelCase `stopSeedingAfterDownload`, default `false`); `TorrentInfo.seeding: bool` (serde `seeding`, default `false`).
- Whole-task test command: `cargo test --locked --manifest-path src-tauri/Cargo.toml`

- [ ] **Step 1: Write the failing tests**

Add to `src-tauri/src/settings.rs` (new module at the end of the file; the file has no tests yet):

```rust
#[cfg(test)]
mod tests {
    use super::Settings;

    #[test]
    fn seeding_switch_defaults_off_and_old_files_load() {
        let defaults = Settings::default();
        assert!(!defaults.stop_seeding_after_download);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert!(!old.stop_seeding_after_download);
        let v = serde_json::to_value(&defaults).unwrap();
        assert_eq!(v["stopSeedingAfterDownload"], false);
        let on: Settings = serde_json::from_str(r#"{"stopSeedingAfterDownload":true}"#).unwrap();
        assert!(on.stop_seeding_after_download);
    }
}
```

In the existing `torrent_info_uses_camel_case_and_defaults` test in `src-tauri/src/jobs.rs`, add `seeding: false,` to the `TorrentInfo` literal and append:

```rust
        assert_eq!(v["seeding"], false);
        let seeding = crate::jobs::TorrentInfo { seeding: true, ..Default::default() };
        assert_eq!(serde_json::to_value(&seeding).unwrap()["seeding"], true);
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --locked seeding_switch` in `src-tauri/`
Expected: FAIL to compile — no field `stop_seeding_after_download` (and `seeding` missing in `TorrentInfo`).

- [ ] **Step 3: Add the fields**

In `settings.rs`, add to `Settings` after `proxy`:

```rust
    /// Keep sharing finished torrents by default; true stops seeding at completion.
    pub stop_seeding_after_download: bool,
```

and `stop_seeding_after_download: false,` in `impl Default for Settings`.

In `jobs.rs`, add to `TorrentInfo`:

```rust
    /// Download finished and the torrent is still seeding in the engine.
    pub seeding: bool,
```

Update the `TorrentInfo.gid` doc comment to say it is the 40-character lower-case info-hash hex.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --locked` in `src-tauri/`
Expected: all tests pass (0 failed), including the two changed tests.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/settings.rs src-tauri/src/jobs.rs
git commit -m "feat: torrent seeding fields on jobs and settings"
```

---

### Task 2: Pure torrent mapping helpers

**Files:**
- Create: `src-tauri/src/torrent_map.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod torrent_map;` beside `mod engine_torrent;`)

**Interfaces:**
- Produces (in `torrent_map.rs`; all used by later tasks):
  ```rust
  #[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
  #[serde(rename_all = "camelCase")]
  pub struct TorrentDetails { pub files: Vec<TorrentFile>, pub peers: Vec<TorrentPeer>, pub trackers: Vec<String> }
  pub struct TorrentFile { pub name: String, pub length: u64, pub done: u64, pub selected: bool }
  pub struct TorrentPeer { pub ip: String, pub port: u32, pub client: String, pub connection: String, pub state: String, pub downloaded: u64, pub uploaded: u64 }
  pub(crate) fn torrent_proxy(proxy: &str) -> Option<String>;
  pub(crate) fn torrent_folder(dir: &Path, name: &str, multi: bool) -> PathBuf;
  pub(crate) fn torrent_paths(dir: &Path, names: &[String]) -> Vec<PathBuf>;
  pub(crate) fn torrent_cache_path(gid: &str) -> Option<PathBuf>;
  pub(crate) fn stats_state(stats: &Value) -> &str;
  pub(crate) fn stats_error(stats: &Value) -> String;
  pub(crate) fn stats_finished(stats: &Value) -> bool;
  pub(crate) fn apply_stats(job: &mut Job, stats: &Value);
  pub(crate) fn apply_seed_stats(job: &mut Job, stats: &Value);
  pub(crate) fn peers_from_json(snapshot: &Value) -> Vec<TorrentPeer>;
  pub(crate) fn details_from(stats: &Value, files: &[(String, u64)], peers_snapshot: &Value, trackers: &[String]) -> TorrentDetails;
  pub(crate) fn find_duplicate_job(jobs: &[Job], info_hash: &str, current_id: &str) -> Option<String>;
  pub(crate) fn phase_after_finish(seeding: bool) -> &'static str;
  ```
- Consumes: `crate::jobs::{Job, Status}`, `crate::util::{clean_name, data_dir, format_bytes}`, `serde_json::Value`.
- Values the tests pin: stats JSON shapes below (serde serialization of librqbit 9.1 `TorrentStats` / the per-peer snapshot); folder = `dir` (single-file) or `dir.join(clean_name(name))` (≥2 files); paths only with `Component::Normal` components; cache only for 40 hex chars; duplicate = first non-Cancelled torrent job with the same info hash other than the current id.
- Whole-task test command: `cargo test --locked --manifest-path src-tauri/Cargo.toml`

- [ ] **Step 1: Write the failing tests**

Create `src-tauri/src/torrent_map.rs` containing only this test module for now, and add `mod torrent_map;` to `src-tauri/src/lib.rs` next to `mod engine_torrent;`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{Job, Status};
    use serde_json::json;
    use std::path::{Path, PathBuf};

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
    fn torrent_proxy_accepts_only_socks() {
        assert_eq!(torrent_proxy("socks5://127.0.0.1:1080"), Some("socks5://127.0.0.1:1080".into()));
        assert_eq!(torrent_proxy("  SOCKS5H://proxy:9050 "), Some("SOCKS5H://proxy:9050".into()));
        assert_eq!(torrent_proxy("http://127.0.0.1:8080"), None);
        assert_eq!(torrent_proxy("https://proxy:3128"), None);
        assert_eq!(torrent_proxy(""), None);
        assert_eq!(torrent_proxy("127.0.0.1:1080"), None);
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
            TorrentPeer { ip: "1.2.3.4".into(), port: 55555, client: String::new(), connection: "utp".into(), state: "live".into(), downloaded: 16384, uploaded: 0 }
        );
        assert_eq!(rows[1].client, "qBittorrent/5.2.3");
        assert_eq!(rows[1].downloaded, 17317888);
    }

    #[test]
    fn details_from_offers_files_peers_and_trackers() {
        let d = details_from(
            &live_stats(),
            &[("a.txt".into(), 100), ("sub/b.txt".into(), 1000)],
            &json!({ "peers": {} }),
            &["udp://t:80".into()],
        );
        assert_eq!(d.files.len(), 2);
        assert_eq!(d.files[0], TorrentFile { name: "a.txt".into(), length: 100, done: 100, selected: true });
        assert_eq!(d.files[1].done, 700);
        assert_eq!(d.peers.len(), 0);
        assert_eq!(d.trackers, vec!["udp://t:80".to_string()]);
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
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --locked torrent_map` in `src-tauri/`
Expected: FAIL to compile — the types and functions do not exist yet.

- [ ] **Step 3: Implement the helpers**

Add above the test module (top of `torrent_map.rs`):

```rust
use crate::jobs::{Job, Status};
use crate::util::{clean_name, data_dir, format_bytes};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
```

Implement with these exact rules:

- **DTOs**: derive `Clone, Debug, Default, PartialEq, serde::Serialize`; `#[serde(rename_all = "camelCase")]`; field sets exactly as in the Interfaces block.
- `torrent_proxy(proxy)`: trim; empty → `None`; lower-cased starts with `socks5://` or `socks5h://` → `Some(trimmed.to_string())`; anything else → `None`.
- `torrent_folder(dir, name, multi)`: `multi` → `dir.join(clean_name(name))`, else `dir.to_path_buf()`.
- `torrent_paths(dir, names)`: keep a name only when `Path::new(name).components()` is non-empty and every component is `Component::Normal`; push `dir.join(name)`; skip the rest (in order).
- `torrent_cache_path(gid)`: trim, lower-case; `Some(data_dir().join("torrents").join(format!("{gid}.torrent")))` only if the trimmed string is exactly 40 ASCII hex digits; else `None`.
- `stats_state(v)`: `v["state"]` string or `""`. `stats_error(v)`: `v["error"]` string or `""`. `stats_finished(v)`: `v["finished"]` bool, default false.
- `apply_stats(job, v)`: `downloaded = progress_bytes`, `size = total_bytes`, `speed = live.download_speed.mbps × 1024 × 1024` (0 when `live` is null/absent), `torrent.uploaded = uploaded_bytes`, `torrent.upload_speed = live.upload_speed.mbps × 1024 × 1024`, `torrent.ratio = uploaded / downloaded` (0 when downloaded is 0), `torrent.seeders = live.snapshot.peer_stats.live_seeders`, `torrent.peers = live.snapshot.peer_stats.live` (0 when missing); set `detail` like the old torrent engine: `"{done} of {size} • {speed}/s"` when size > 0 else `"{done} • {speed}/s"` using `format_bytes`. Do not touch status/phase/name.
- `apply_seed_stats(job, v)`: same upload numbers/ratio/seeders/peers; `job.speed = 0.0`; clear `detail`; do not touch downloaded/size/status/phase.
- `peers_from_json(snapshot)`: walk `snapshot["peers"]` object; for each key split at the last `:` (ip, port); strip `[` `]` from the ip; skip when the port is not a number; read `client_name`, `conn_kind`, `state` strings (default `""`) and `counters.fetched_bytes` / `counters.uploaded_bytes` u64 (default 0); sort by `(ip, port)`.
- `details_from(stats, files, peers_snapshot, trackers)`: read `stats["file_progress"]` as `Vec<u64>`; for each `(name, length)` index `i` set `done = min(file_progress[i] or 0, length)`, `selected = true`; `peers = peers_from_json(peers_snapshot)`; `trackers` as given.
- `find_duplicate_job(jobs, info_hash, current_id)`: trim hash; empty → `None`; first job where `engine == "torrent"`, `id != current_id`, `status != Status::Cancelled`, and (`torrent.info_hash` or `torrent.gid`) equals the hash case-insensitively (skip empty values); return its id.
- `phase_after_finish(seeding)`: `"Seeding"` when true, else `"Saved"`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --locked` in `src-tauri/`
Expected: all tests pass (0 failed), including the 12 `torrent_map` tests.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/lib.rs
git commit -m "feat: pure torrent mapping helpers for the librqbit engine"
```

---

### Task 3: Swap the engine to librqbit and wire core/lib/tools

**Files:**
- Modify: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`
- Delete: `src-tauri/src/aria2.rs`
- Rewrite: `src-tauri/src/engine_torrent.rs`
- Modify: `src-tauri/src/core.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tools.rs`

**Interfaces:**
- Consumes (Task 1/2): `torrent_map::*` (all helpers and DTOs), `Settings.stop_seeding_after_download`, `TorrentInfo.seeding`.
- Produces (in `engine_torrent.rs`):
  ```rust
  pub use crate::torrent_map::TorrentDetails;
  pub struct TorrentRun { pub url: String, pub dir: PathBuf }
  pub async fn download(run: &TorrentRun, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> anyhow::Result<Vec<PathBuf>>;
  pub async fn details(gid: &str) -> TorrentDetails;
  pub fn stop(gid: &str);       // delete from session (keep files), keep cache + hash
  pub fn forget(gid: &str);     // delete from session (keep files), drop cached .torrent
  pub async fn resume_seeding(jobs: Arc<JobManager>, settings: &Settings);
  pub async fn stop_all_seeding(jobs: &JobManager);
  pub fn local_torrent_hash(url: &str) -> Option<String>;
  ```
- Ruling to record in the ledger: `TorrentRun.stop_seeding` from the design is dropped; the completion path reads the live setting (`crate::core::core().settings.get().stop_seeding_after_download`), so a start-time copy would be dead state that contradicts the live re-read. Cost if wrong: none (behavior identical). Paused torrents keep their handle in the registry (design §3 said drop it on Pause) so details keep working and Resume reuses the handle; a handle leaves the registry only when deleted from the session (Cancel/stop/forget/completion-without-seeding) or on error.
- Whole-task test command: `cargo test --locked --manifest-path src-tauri/Cargo.toml`

- [ ] **Step 1: Add the dependency and Rust version**

In `src-tauri/Cargo.toml`: set `rust-version = "1.85"` and add `librqbit = "9.1"` to `[dependencies]`.
Run in `src-tauri/`: `cargo check`
Expected: Cargo resolves and compiles the new dependencies (first run takes several minutes; `Cargo.lock` updates), exit 0. Later commands use `--locked` again.

- [ ] **Step 2: Write the failing test for `local_torrent_hash`**

Add to `src-tauri/src/engine_torrent.rs` (new test module; the old engine tests are replaced by this task):

```rust
#[cfg(test)]
mod tests {
    use super::*;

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
}
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cargo test --locked local_torrent_hash` in `src-tauri/`
Expected: FAIL to compile — no `local_torrent_hash` (and the old module may still compile; if it does not because of the new dependency, continue to Step 4).

- [ ] **Step 4: Implement `engine_torrent.rs` over librqbit**

Delete the whole old engine body and write the module with the following shape (keep the Step 2 test):

```rust
//! BitTorrent and magnet downloads through librqbit, embedded in the app process.
  pub use crate::torrent_map::TorrentDetails;

pub struct TorrentRun { pub url: String, pub dir: PathBuf }
```

Imports: `crate::jobs::{JobManager, Status, Stop, CANCEL, PAUSE}`, `crate::settings::Settings`, `crate::torrent_map`, `clean_name`, `anyhow::{bail, Context, Result}`, `librqbit::{AddTorrent, AddTorrentOptions, AddTorrentResponse, ConnectionOptions, DhtSessionConfig, ListenerMode, ListenerOptions, ManagedTorrent, Session, SessionOptions}`, `serde_json::Value`, `std::collections::HashMap`, `std::net::Ipv6Addr`, `std::path::{Path, PathBuf}`, `std::sync::atomic::Ordering`, `std::sync::{Arc, Mutex as StdMutex, OnceLock}`, `std::time::Duration`, `tokio::sync::Mutex`.

Internals, with these behaviors:

- `struct Engine { session: Arc<Session>, torrents: StdMutex<HashMap<String, Arc<ManagedTorrent>>> }` and `static ENGINE: OnceLock<Mutex<Option<Arc<Engine>>>>`. `ensure_engine(default_dir)` builds the session once (`Session::new_with_opts(default_dir.to_path_buf(), SessionOptions { dht: Some(DhtSessionConfig::default()), listen: Some(ListenerOptions { mode: ListenerMode::TcpAndUtp, listen_addr: (Ipv6Addr::UNSPECIFIED, 0).into(), enable_upnp_port_forwarding: false, ..Default::default() }), connect: torrent_map::torrent_proxy(&crate::core::core().settings.get().proxy).map(|url| ConnectionOptions { proxy_url: Some(url), ..Default::default() }), ..Default::default() }).await`), stores it, returns it; `existing_engine()` returns the stored one without creating it.
- `fn json_stats(handle: &Arc<ManagedTorrent>) -> Value` = `serde_json::to_value(handle.stats()).unwrap_or(Value::Null)`.
- `fn metadata_files(handle) -> Option<Vec<(String, u64)>>` from `handle.with_metadata(|m| m.file_infos.iter().map(|f| (f.relative_filename.to_string_lossy().to_string(), f.len)).collect()).ok()`.
- `fn trackers_of(handle) -> Vec<String>`: from `handle.live().map(|l| l.torrent().trackers...)` sorted and de-duplicated (URLs → strings); empty when not live.
- `struct Resolved { hash: String, bytes: Vec<u8>, name: String, files: Vec<(String, u64)> }`.
- `async fn parse_bytes(session: &Arc<Session>, bytes: Vec<u8>) -> Result<Resolved>`: `session.add_torrent(AddTorrent::from_bytes(bytes), Some(AddTorrentOptions { list_only: true, overwrite: true, ..Default::default() })).await?`; accept only `AddTorrentResponse::ListOnly(l)`; `hash = l.info_hash.as_string().to_ascii_lowercase()`, `name = l.info.name().map(|n| n.to_string()).unwrap_or_default()`, `files = l.info.iter_file_details().map(|d| (d.filename.to_pathbuf().to_string_lossy().to_string(), d.len)).collect()`, `bytes = l.torrent_bytes.to_vec()`.
- `async fn fetch_metadata(session: &Arc<Session>, url: String, stop: &Stop) -> Result<Resolved>`: same call with `AddTorrent::from_url(url)`, but run the `add_torrent` future under `tokio::pin!` + a 250 ms `tokio::select!` loop that reads `stop` each wake and `bail!("Paused")` / `bail!("Cancelled")` before the add completes (dropping the future). Then extract exactly as `parse_bytes`.
- `async fn resolve_metadata(engine, run, gid, stop) -> Result<Resolved>`: if `torrent_map::torrent_cache_path(gid)` yields a readable file → `parse_bytes`; else if the URL starts with `magnet:`, `http://` or `https://` → `fetch_metadata`; else require an existing local file and `parse_bytes` (missing file → `bail!("The .torrent file is no longer there: {}", run.url)`).
- `async fn attach_or_add(engine, run, resolved) -> Result<Arc<ManagedTorrent>>`: registry hit → `live` return it; `paused`/`initializing` → `session.unpause(&handle).await` and return it; anything else → drop the registry entry. Compute `folder = torrent_map::torrent_folder(&run.dir, &resolved.name, resolved.files.len() >= 2)`. Add `AddTorrent::from_bytes(resolved.bytes.clone())` with `AddTorrentOptions { output_folder: Some(folder.display().to_string()), overwrite: true, paused: false, ..Default::default() }`; accept `Added` or `AlreadyManaged`. If the resulting stats state is `error`, delete it (`librqbit::api::TorrentIdOrHash::parse(&resolved.hash)`, `session.delete(id, false)`) and add once more the same way; if the state is `paused`/`initializing`, `session.unpause(&handle).await`. Insert into the registry and return the handle.
- `pub async fn download(run, job_id, jobs, stop)`:
  1. `ensure_engine(&run.dir).await?`.
  2. Update the job to `status = Downloading`, `phase = "Fetching metadata"`, `torrent.fetching_metadata = true`, `detail.clear()` when the job has no cached metadata (always do it before resolving; the next poll overwrites it).
  3. `resolved = resolve_metadata(&engine, run, &job_gid, stop).await?` (job_gid from `jobs.get(job_id)`).
  4. Write `resolved.bytes` to `torrent_map::torrent_cache_path(&resolved.hash)` (create the directory; ignore write errors).
  5. If `torrent_map::find_duplicate_job(&jobs.snapshot(), &resolved.hash, job_id)` is `Some(_)` → `bail!("This torrent is already in the list.")`.
  6. `handle = attach_or_add(&engine, run, &resolved).await?`; update the job: `torrent.gid = torrent.info_hash = resolved.hash`, `torrent.name = resolved.name`, `torrent.fetching_metadata = false`, `file_name = clean_name(&resolved.name)` when it is empty or `"torrent"`, `size = sum of resolved.files lengths` when `size == 0`, `torrent.trackers = trackers_of(&handle)`.
  7. Loop every 500 ms: first check `stop` (`PAUSE` → `session.pause(&handle).await`, `bail!("Paused")`; `CANCEL` → delete from session, remove registry entry, `bail!("Cancelled")`); `stats = json_stats(&handle)`; state `"error"` → remove registry entry, `bail!(stats_error(&stats) or "The torrent failed.")`; state `"paused"` → `bail!("Paused")` (keep the registry handle); otherwise update the job (`apply_stats`, `status = Downloading`, `phase = "Downloading"`, `torrent.trackers = trackers_of(&handle)`, `torrent.name`, `fetching_metadata = false`, `torrent.gid`/`info_hash`); break when `stats_finished(&stats)`.
  8. Completion: `names` from `metadata_files(&handle)` (fallback `resolved.files` names), `out_dir = handle.output_folder().to_path_buf()`, `paths = torrent_map::torrent_paths(&out_dir, &names)` filtered with `p.is_file()`; if empty → delete from session, remove registry entry, `bail!("The torrent finished but produced no files.")`.
  9. Seeding: `let stop_seeding = crate::core::core().settings.get().stop_seeding_after_download;` If true → delete from session (`parse` + `delete(_, false)`), remove registry entry, `jobs.update(job_id, |j| j.torrent.seeding = false)`. Else → `jobs.update(job_id, |j| j.torrent.seeding = true)`, spawn the seeding poller. Return `Ok(paths)`.
- Seeding poller (`spawn_seeding_poller(engine, hash, job_id, jobs)`): every 1 s while the registry has the handle: `stats = json_stats`; if `stats_state != "live"` → `jobs.update` clearing `torrent.seeding` and setting `phase = "Saved"` when the job is `Done`, then stop; else `jobs.update(job_id, |j| { apply_seed_stats(j, &stats); j.torrent.seeding = true; j.speed = 0.0; j.torrent.trackers = trackers_of(&handle); if j.status == Status::Done { j.phase = "Seeding".into(); } })`. When the registry entry is gone (Remove/stop/forget) the loop stops.
- `pub async fn details(gid)`: normalize gid; no engine or no handle → `TorrentDetails::default()`; otherwise `stats = json_stats(&handle)`, `files = metadata_files(&handle).unwrap_or_default()`, `peers_json = handle.live().map(|l| serde_json::to_value(l.per_peer_stats_snapshot(Default::default())).unwrap_or(Value::Null)).unwrap_or(Value::Null)`, `trackers = trackers_of(&handle)`; return `torrent_map::details_from(&stats, &files, &peers_json, &trackers)`.
- `fn spawn_stop(gid: &str, delete_cache: bool)`: lowercase/trim; empty → return; `tauri::async_runtime::spawn` an async block: if `existing_engine()` exists → remove the registry entry, and if `librqbit::api::TorrentIdOrHash::parse(&gid)` succeeds → `session.delete(id, false).await` (ignore errors); if `delete_cache` → remove `torrent_cache_path(&gid)` when it is `Some`. `stop(gid)` = `spawn_stop(gid, false)`; `forget(gid)` = `spawn_stop(gid, true)`.
- `pub async fn stop_all_seeding(jobs)`: for every snapshot job with `engine == "torrent"` and `torrent.seeding`: if the engine exists, delete it from the session (parse gid + `delete(false)`) and remove the registry entry; then `jobs.update` clearing `torrent.seeding` and setting `phase = "Saved"` when the job is `Done`.
- `pub async fn resume_seeding(jobs, settings)`: for every snapshot job with `engine == "torrent"`, `status == Done` and `torrent.seeding`: if `settings.stop_seeding_after_download` → clear the flag and set phase "Saved"; else read the cached `.torrent` bytes (`torrent_cache_path`); when missing → clear the flag/phase "Saved" and continue; `ensure_engine(job.dir)`, `resolved = parse_bytes(...)`, `handle = attach_or_add(...)` (on error clear the flag and continue); update the job (`gid`/`info_hash`/`name`/`trackers`, `seeding = true`, `phase = "Seeding"`) and spawn the seeding poller.
- `pub fn local_torrent_hash(url: &str) -> Option<String>`: path must be an existing file; read bytes; `librqbit::torrent_from_bytes(&bytes).ok()?.info_hash.as_string()` lower-cased.

- [ ] **Step 5: Wire core.rs, lib.rs and tools.rs; delete aria2.rs**

`src-tauri/src/core.rs`:

- In `start`: `let run = TorrentRun { url: job.url.clone(), dir };` and `engine_torrent::download(&run, &id, jobs.clone(), stop.clone()).await.map_err(|e| (format!("{e:#}"), false))` (no `&c.tools`).
- In `request`, right after `let c = core().clone();`:
  ```rust
    if is_torrent {
        let known = magnet_hash(&req.url).or_else(|| {
            if req.url.starts_with("http://") || req.url.starts_with("https://") || req.url.starts_with("magnet:") {
                None
            } else {
                engine_torrent::local_torrent_hash(&req.url)
            }
        });
        if let Some(hash) = known {
            if let Some(existing) = crate::torrent_map::find_duplicate_job(&c.jobs.snapshot(), &hash, "") {
                want_view("torrents");
                crate::show_in_main(c.app.clone(), existing.clone());
                let _ = c.app.emit_to("main", "show-view", "torrents");
                return Ok(existing);
            }
        }
    }
  ```
- In the `Ok(paths)` branch of `start`, set `j.phase = crate::torrent_map::phase_after_finish(j.torrent.seeding).into();` in place of `"Saved"` (uses Task 2's helper, so it is not dead code).
- In `cancel`'s non-signal branch: call `engine_torrent::stop(&job.torrent.gid)` instead of `forget`, and delete the `j.torrent.gid.clear();` line from its `jobs.update` (the hash stays for Retry).
- Change the `is_torrent_link` doc comment (line ~202, currently says aria2c fetches the metadata) so it no longer mentions aria2.

`src-tauri/src/lib.rs`:

- Remove `mod aria2;` and `mod torrent_map;` stays (added in Task 2).
- Remove the `if let tauri::RunEvent::Exit = &_event { aria2::kill_daemon(); }` block from `.run(...)`.
- `set_settings` becomes:
  ```rust
  #[tauri::command]
  async fn set_settings(settings: Settings) -> Settings {
      let saved = core().settings.set(settings);
      core::broadcast_settings(core());
      if saved.stop_seeding_after_download {
          engine_torrent::stop_all_seeding(&core().jobs).await;
      }
      saved
  }
  ```
  (drop the old `engine_torrent::apply_proxy` call).
- In `.setup`, after the `for path in &torrents { ... }` loop, add:
  ```rust
            {
                let (jobs, settings) = (c.jobs.clone(), c.settings.get());
                tauri::async_runtime::spawn(async move {
                    engine_torrent::resume_seeding(jobs, &settings).await;
                });
            }
  ```

`src-tauri/src/tools.rs`:

- Remove `ARIA2` / `ARIA2_SIZE` from all three `source` modules, `aria2c()` (lines ~169-173), the `missing.push(format!("aria2c ..."))` block in `detect`, the Windows `ensure_aria2c` block in `setup_inner`, and `ensure_aria2c` itself.

Delete `src-tauri/src/aria2.rs`.

- [ ] **Step 6: Check and test**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed; `local_torrent_hash_reads_a_torrent_file` + the 12 `torrent_map` tests + Task 1's tests + the remaining job/core/util tests), `cargo check` exit 0 with no warnings. If a librqbit method name differs from the plan, fix the call and read its error; record a ruling only if an interface in this plan changes.

- [ ] **Step 7: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/engine_torrent.rs src-tauri/src/aria2.rs src-tauri/src/core.rs src-tauri/src/lib.rs src-tauri/src/tools.rs
git commit -m "feat: run torrents on embedded librqbit instead of aria2"
```

---

### Task 4: Torrent UI for peers, proxy copy and the seeding switch

**Files:**
- Modify: `src/desktop/api.ts`
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/SettingsView.tsx`

**Interfaces:**
- Consumes: `TorrentDetails`/`TorrentPeer` from the Rust `torrent_details` command (`ip, port, client, connection, state, downloaded, uploaded`), `Settings.stopSeedingAfterDownload`, `TorrentInfo.seeding`.
- Produces: `TorrentPeer` TS type, `Settings.stopSeedingAfterDownload`, `TorrentInfo.seeding`; the details hook returns `{ details, speeds }` where `speeds` maps `${ip}:${port}` to derived bytes/second.
- Whole-task test command: `npx tsc -b` (in `app/`), with `npm run build` as the second check.

- [ ] **Step 1: Update the TS types**

In `src/desktop/api.ts`:

- `TorrentInfo`: add `seeding: boolean;` after `fetchingMetadata`; change the `gid` doc comment to "info-hash hex while the engine knows the torrent" (no aria2 mention).
- `TorrentPeer` replaces its body with:
  ```ts
  export interface TorrentPeer {
    ip: string;
    port: number;
    client: string;
    connection: string;
    state: string;
    downloaded: number;
    uploaded: number;
  }
  ```
- `Settings`: add `stopSeedingAfterDownload: boolean;` next to `proxy` (match the Rust camelCase field).

Run: `npx tsc -b` in `app/`
Expected: FAIL — `TorrentsView.tsx` still reads `seeder` / `downloadSpeed` / `uploadSpeed`.

- [ ] **Step 2: Update the torrent panel**

In `src/desktop/TorrentsView.tsx`:

- Import `useRef` from `react` if needed. Change the hook to return `{ details, speeds }`:
  ```ts
  type PeerRates = { down: number; up: number };

  function useTorrentDetails(id: string): { details: TorrentDetails | null; speeds: Record<string, PeerRates> } {
    const [details, setDetails] = useState<TorrentDetails | null>(null);
    const [speeds, setSpeeds] = useState<Record<string, PeerRates>>({});
    useEffect(() => {
      setDetails(null);
      setSpeeds({});
      let dead = false;
      let timer: number | undefined;
      let previous: { at: number; bytes: Record<string, { down: number; up: number }> } | null = null;
      const tick = async () => {
        try {
          const next = await api.torrentDetails(id);
          if (!dead) {
            const at = performance.now();
            const bytes: Record<string, { down: number; up: number }> = {};
            const rates: Record<string, PeerRates> = {};
            for (const p of next.peers) {
              const key = `${p.ip}:${p.port}`;
              bytes[key] = { down: p.downloaded, up: p.uploaded };
              const prev = previous?.bytes[key];
              const seconds = previous ? (at - previous.at) / 1000 : 0;
              if (prev && seconds > 0) {
                rates[key] = { down: Math.max(0, (p.downloaded - prev.down) / seconds), up: Math.max(0, (p.uploaded - prev.up) / seconds) };
              }
            }
            previous = { at, bytes };
            setDetails(next);
            setSpeeds(rates);
          }
        } catch {
          // the torrent is gone or the app is closing
        }
        if (!dead) timer = window.setTimeout(tick, 1200);
      };
      void tick();
      return () => {
        dead = true;
        if (timer) window.clearTimeout(timer);
      };
    }, [id]);
    return { details, speeds };
  }
  ```
- In `TorrentPanel`, replace `const details = useTorrentDetails(job.id);` with `const { details, speeds } = useTorrentDetails(job.id);`.
- Replace the Peers list rows with:
  ```tsx
          <div className="tscroll">
            {details.peers.map((p) => {
              const key = `${p.ip}:${p.port}`;
              const rate = speeds[key] ?? { down: 0, up: 0 };
              return (
                <div className="tpeer" key={key}>
                  <span className="num">
                    {p.ip}:{p.port}
                    {p.client ? ` · ${p.client}` : ''}
                    {p.connection ? ` · ${p.connection}` : ''}
                  </span>
                  <span className="num">
                    ↓ {speed(rate.down)} ↑ {speed(rate.up)} · {bytes(p.downloaded)} ↓ · {bytes(p.uploaded)} ↑
                  </span>
                </div>
              );
            })}
          </div>
  ```
- Replace `proxyNote` with:
  ```ts
  function proxyNote(proxy: string): string {
    if (!proxy) return 'Torrents use no proxy.';
    const lower = proxy.toLowerCase();
    if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) return 'Torrents use this SOCKS5 proxy. A change applies when Spool starts.';
    if (lower.startsWith('http://') || lower.startsWith('https://')) return 'HTTP proxies apply to web downloads only — torrents need a socks5:// proxy.';
    return 'Torrents need a socks5:// proxy URL (or leave it empty).';
  }
  ```

- [ ] **Step 3: Add the Settings switch and update the proxy description**

In `src/desktop/SettingsView.tsx`, after the "Ask before every download" `setrow`, add:

```tsx
        <div className="setrow">
          <div className="l">
            <b>Stop seeding after download</b>
            <span>Finished torrents keep sharing in the background, like qBittorrent. Turn this on to stop as soon as the download completes.</span>
          </div>
          <Switch on={settings.stopSeedingAfterDownload} label="Stop seeding after download" onChange={(v) => save({ stopSeedingAfterDownload: v })} />
        </div>
```

Change the Proxy description to: `Route web downloads through an http://, https:// or socks5:// proxy; torrents use socks5:// proxies (applied when Spool starts). Empty means a direct connection.`

- [ ] **Step 4: Type-check and build**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: exit 0 for both.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src/desktop/api.ts src/desktop/TorrentsView.tsx src/desktop/SettingsView.tsx
git commit -m "feat: torrent peer rows, proxy note and stop-seeding setting"
```

---

### Task 5: Verification and installer

**Files:** none (checks only); installer output `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`.

- [ ] **Step 1: Run the checks**

In `src-tauri/`: `cargo test --locked`, then `cargo check --locked --all-targets`
Expected: tests 0 failed; check exit 0 with no warnings.

In `app/`: `npm run build`, `node scripts/check-version.mjs`
Expected: build exit 0; four `ok 1.0.6` lines.

Check no engine references to aria2 remain: `git grep -n -i aria2 -- src-tauri/src src` (in `app/`)
Expected: no output. (Docs, plans and the old SDD ledger may still mention aria2; that is fine.)

- [ ] **Step 2: Build the installer and report**

Run in `app/`: `npx tauri build`
Expected: `Finished 1 bundle at: …\Spool_1.0.6_x64-setup.exe`; exit 0. Do not install, commit or publish without the user's go-ahead.

- [ ] **Step 3: Record the manual checks handover**

The executor cannot click the GUI. Record a ruling in the ledger that the design's manual checks were not run, and list them for the user:
1. Ubuntu `.torrent` via paste/drag/picker/Explorer (closed and running in tray): >10 peers and >10 MiB/s within 30 s, completes; list/panel numbers and peer rows look right.
2. Magnet with `dn`: name shown; "Fetching metadata" while resolving; Pause/Cancel during resolution take effect promptly; Resume/Retry works.
3. Duplicate torrents: add the same magnet/`.torrent`/Explorer file twice → existing job focused, no second job; a `.torrent` URL duplicate shows "This torrent is already in the list."
4. `.torrent` URL downloads and starts.
5. Pause/Resume, Cancel (files remain, Retry resumes), Remove (job gone, files stay, seeding stops).
6. Seeding: finished job shows "Seeding" and upload stats; Settings switch on → "Saved" and no uploads; turning it on during seeding stops current seeds; restart while seeding resumes only while the switch is off.
7. Multi-file torrent: files under `<dir>/<name>/…`, panel files, Open/Show in folder; stored paths real.
8. Quit mid-download → restart shows Paused → Resume continues; old aria2-era unfinished torrent jobs resume through librqbit.
9. Proxy: socks5 applies at next start; http/https proxy note and web downloads unaffected.
10. No aria2c needed: remove `%LOCALAPPDATA%\com.streampulse.app\tools\aria2c.exe`, torrents still work; Setup UI no longer mentions aria2c.

- [ ] **Step 4: Commit (only after the user's go-ahead)**

No source files to add for this task; the previous tasks' commits cover the work. (Ledger records the verification.)

---

## Self-check notes for the executor

- The design's `TorrentRun.stop_seeding` field is dropped (see Task 3 Interfaces ruling); everything else follows the design.
- The old `engine_torrent.rs` tests for aria2 (`apply_status`, `add_options`, `details_from` etc.) and `aria2.rs` tests are deleted with the old engine; the new coverage is `torrent_map` tests + `local_torrent_hash`.
- `git grep aria2 -- src-tauri/src src` must be clean. The old `app\docs\superpowers\specs\2026-12-15-torrents-design.md` and `app\.superpowers\` ledgers still mention aria2 and stay untouched.
- Manual checks are handed over to the user; do not claim them as run.
