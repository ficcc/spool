# Torrent engine swap: librqbit — design

**Date:** 2026-12-15
**Status:** Draft for approval
**Scope:** Part 1 of the qBittorrent-parity work. Parts 2–4 (context menus + categories/tags for all downloads, the add-torrent dialog, the peers/info table) get their own designs after this one is built.

## Intent and why

Spool 1.0.6 downloads torrents through an aria2c daemon it starts and talks to over JSON-RPC. That engine does not find or keep peers on the target machine: the same Ubuntu 26.04.1 torrent held **1 peer**, downloaded under 0.8 MB in 90 s, then dropped to 0 peers at 0 KB/s — even after enabling DHT entry points, LPD and a 200-peer cap, and even with a dozen extra public trackers. qBittorrent on the same machine lists 20+ peers for that torrent.

A throwaway spike of **librqbit 9.1.0** (release build, default settings, embedded in-process, 120 s, same torrent) produced:

| time | live peers | speed | downloaded |
|---|---|---|---|
| 10 s | 25 | 27 MiB/s | 166 MB |
| 30 s | 62 | 51 MiB/s | 1.03 GB |
| 60 s | 94 | 59 MiB/s | 2.77 GB |
| 90 s | 107 | 51 MiB/s | 4.46 GB |
| 120 s | 117 | 36 MiB/s | 5.96 GB of 6.48 GB |

It also exposes per-peer stats (client name decoded from the peer ID, tcp/utp/socks, state, downloaded/uploaded bytes, piece/chunk counters) and aggregate live/seeder counts, which aria2 does not. That data is what the later peers table and progress views will be built on.

The goal is a qBittorrent-like torrent experience in Spool: fast multi-peer downloads, a proper add-torrent dialog, a rich peers/info table, and right-click options for torrents and normal downloads. The engine is the foundation; everything else depends on what it can report. The user is open to changing the engine if it is "a lot better"; the spike settles that. **Decision: replace aria2 with librqbit, embedded in the Spool process.** This design covers that replacement only.

## Goals

- All torrent and magnet downloads run on librqbit 9.1.x embedded in the Spool process. No aria2c binary, daemon, RPC, tool download or exit hook remains.
- Existing torrent flows keep working:
  - magnet links, local `.torrent` paths, `.torrent` URLs;
  - `.torrent` opened from Explorer (app closed or running in the tray), drag-and-drop, the Add `.torrent` picker, and the paste box;
  - auto-start (no confirm window in this part), the Torrents section with list and detail panel, routing rules for the save folder, global concurrency cap, pause/resume/retry/cancel/remove;
  - checksum, Mark-of-the-Web, post-download hook, "Show in folder"/"Open" on finished torrents.
- Downloads reach multi-peer speeds like the spike on the Ubuntu torrent (manual check: >10 peers and >10 MiB/s within 30 s of starting on the tester's machine).
- Per-peer data reaches the window: IP, port, client name, connection kind, state, cumulative downloaded/uploaded bytes, with the panel deriving per-peer speeds from byte deltas between polls.
- `Job.torrent` reports live numbers from librqbit: seeders (`live_seeders`), peers (`live`), uploaded bytes, upload speed, ratio, name, info hash, trackers, metadata state.
- Seeding: finished torrents keep seeding by default, like qBittorrent. A new Settings switch **Stop seeding after download** (default off) makes downloads stop seeding at completion. A seeding torrent shows phase "Seeding", and its upload numbers keep updating. Finished seeding torrents resume seeding after Spool restarts while the switch is off.
- Removing a seeding torrent from the list stops it (files stay). Pausing/cancelling/retrying a running torrent keeps the existing Spool semantics.
- Old `jobs.json` and `settings.json` keep loading. Previously unfinished torrent jobs come back paused as today and resume through librqbit on Resume, reusing files already on disk where possible.
- `cargo test --locked`, `cargo check --locked --all-targets`, `npm run build` and `node scripts/check-version.mjs` (four `ok 1.0.6`) pass; `npx tauri build` produces the installer.

## Non-goals (later parts or never)

- The add-torrent dialog (save-at, file checkboxes, start options, stop conditions, torrent info).
- Context menus and actions (start/force start, remove with file deletion, set location, rename, edit trackers, category/tags, preview, sequential/first-and-last toggles, force recheck, force reannounce, open destination, copy, export `.torrent`) for torrents and normal files.
- The full qBittorrent peers table (flags, relevance, files, country via a bundled GeoIP database).
- File selection/priority UI (`only_files` is supported by librqbit and by the engine's add path, but nothing in the UI changes files yet).
- Per-torrent speed limits, ratio/time stop conditions per torrent, UPnP port forwarding, and a per-torrent stop-seeding control. (The engine does support stopping seeding; only the global Settings switch and Remove are exposed.)
- Any change to the HTTP/yt-dlp engines, the app version (stays 1.0.6) or a release/install.

## Constraints

- Tauri 2 + Rust (edition 2021 app, Rust 1.95 local, stable in CI) + React/TypeScript; Windows is the main target, CI also builds macOS and Ubuntu 22.04 (`.github/workflows/check.yml`).
- `librqbit` is Apache-2.0 and pure Rust, but it brings ~360 crates including aws-lc-rs (C build). It requires Rust ≥ 1.85 (edition 2024), so the app's declared `rust-version` goes from 1.80 to 1.85. Spool keeps its own reqwest 0.12 for the HTTP engine; librqbit brings its own reqwest 0.13.
- The 300 ms jobs broadcast must stay small: `Job.torrent` carries live numbers only; files and per-peer rows are fetched on demand through `torrent_details`.
- No secrets, no telemetry; torrent traffic stays direct (or via the user's SOCKS proxy).
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. This design document is therefore uncommitted.
- No UI redesign in this part beyond what seeding and the new engine data need. Spool's visual language stays.

## Approaches considered

- **A. librqbit 9.1 embedded — chosen.** Pure Rust, in-process, no daemon. DHT, PEX, LSD, uTP, HTTP/UDP trackers, SOCKS proxy, UPnP forwarding, pause/start, delete with or without files, file selection, magnet metadata resolution, `.torrent` export, streaming and per-peer stats are present. Spike: 25–117 peers, 27–59 MiB/s. Limits: sequential download is the only download order (no rarest-first or first-and-last-pieces); SOCKS only (no HTTP proxy for torrents); no force-recheck/reannounce or edit-trackers API (only add-time trackers / remove-and-re-add); per-peer progress, relevance, files and seeder flag are not exposed (aggregate seeder/live counts are).
- **B. lt-rs (libtorrent bindings) — held in reserve.** qBittorrent's own engine; closest to full parity (peer flags/progress/totals, recheck, reannounce, trackers, uTP, encryption). Rejected for now: 0.1.x bindings and a Boost + b2 + C++ libtorrent build on every dev and CI machine. If librqbit proves insufficient in the build, this is the fallback.
- **C. Keep aria2 — rejected.** Tested; 1 peer and stalls on the target machine; cannot fill the peers table or most of the later menu.
- **D. Drive an external qBittorrent/qbittorrent-nox over its Web API — rejected.** Adds an external dependency users do not have, a second UI to keep in sync, and process management; not a Spool-native experience.

## Decisions made with the user

- Change the engine from aria2 to librqbit, conditional on it being "a lot better"; the spike settles it.
- Keep seeding after a download by default, like qBittorrent; provide a Settings option to stop seeding after download.
- The add-torrent dialog (a later part) covers magnets as well as `.torrent` files.
- Order of the four parts: engine → context menus + categories/tags → add-torrent dialog → peers/info table.

## Calls I am making (check these; override any)

1. **Full replacement, no aria2 fallback.** aria2.rs, its RPC client, the aria2c tool download and all aria2 references go away. The aria2c.exe already downloaded into Spool's tools folder is left on disk, unused.
2. **Torrents still start straight away in this part.** The add-torrent dialog is part 3; this part only swaps the engine under the existing flow.
3. **Sequential-only download.** librqbit always downloads sequentially. The later "Download in sequential order" option will be always-on/disabled and "first and last pieces" will be unavailable; this is a known parity gap, accepted for now.
4. **SOCKS5 proxy for torrents, captured when the torrent session starts.** Spool's single Proxy setting stays for web downloads; for torrents it is passed to librqbit only when it is `socks5://` or `socks5h://`. HTTP(S) proxies apply to web downloads only, and torrents ignore them. Changing the proxy while Spool is running takes effect at the next app start (librqbit builds its connector once per session). The Torrents panel and Settings say so. This replaces the old "aria2c can't use SOCKS" note — qBittorrent-parity improves here.
5. **Listener: TCP + uTP on an OS-chosen port; UPnP port forwarding off in this part.** The spike reached 117 peers without UPnP; enabling UPnP would change the user's router configuration and is better as an explicit later setting.
6. **DHT on with librqbit defaults (persistent); librqbit session persistence and fastresume stay off.** Spool's `jobs.json` remains the single source of truth for which torrents exist and what state they are in. librqbit's `fastresume` only works together with its own session persistence, which would re-add torrents on startup by itself and bypass Spool's rules (paused on close, the stop-seeding switch, seeding restore only for `seeding == true`). Resume and restart re-add from cached bytes with `overwrite: true`, which rechecks existing files and continues.
7. **Seeding switch semantics.** "Stop seeding after download" is checked when a download completes (so toggling it during a download is honoured) and at app start for resumed seeding. Turning it on also stops torrents that are seeding right now (keeps files, phase "Saved"). Turning it off does not restart previously stopped torrents. Without the switch, completions keep seeding; Remove from list stops seeding. There is no per-torrent stop-seeding button in this part.
8. **`.torrent` metadata is cached** at `data_dir()/torrents/<info-hash>.torrent` for every resolved torrent (from local files, URLs or magnet metadata). It is used to restart seeding and to resume downloads without re-fetching. It is kept through every Cancel (the job keeps its info-hash `gid` so Retry finds it) and deleted only when the job is removed from the list. This is also the foundation for the later export/preview/dialog work.
9. **Folder layout matches qBittorrent/aria2 "Original":** a single-file torrent writes into `<job.dir>/<name>`; a multi-file torrent writes into `<job.dir>/<clean name>/<relative paths>`. With a per-job `output_folder`, librqbit writes relative paths straight into that folder and skips its own root-name validation, so Spool computes the folder itself: `<job.dir>` for a single-file torrent, `<job.dir>/clean_name(name)` for a multi-file one. `util::clean_name` replaces path separators and illegal characters, trims dots/spaces, caps the length and falls back to `download`; this keeps every write inside `job.dir` and cannot produce `.` or `..` or an absolute path. The displayed torrent name stays the raw metadata name, so the folder can differ. Single-file on-disk names are validated by librqbit's own metadata file handling.
10. **Metadata is resolved before adding, even on auto-start** (librqbit `list_only`), so the folder-name rule above is known before the download is added and so job.torrent shows the real name/size/trackers while the engine is still starting. Magnet metadata resolution happens in that call and can be stopped by Pause/Cancel (the add future is dropped).
11. **`Job.torrent.gid` becomes the 40-char lower-case info-hash hex** (librqbit's handle identity), keeping the field name so the UI and stored jobs keep working. `TorrentInfo` gains `seeding: bool` (default false).
12. **Per-peer seeder flag is dropped** (librqbit does not expose it per peer). Aggregate seeders/peers stay on `Job.torrent`. Per-peer speeds are derived in the window from cumulative byte deltas between `torrent_details` polls; per-peer downloaded/uploaded bytes are shown from the engine.
13. **Details panel in this part** keeps its current layout; only the peer rows change (IP:port, client, tcp/utp, derived down/up rates, downloaded/uploaded bytes) and the proxy note is updated. Trackers and files keep their places. The full qBittorrent table is part 4.
14. **The engine's `download` no longer needs `Tools`;** its signature loses the tools parameter. The library is in-process.
15. **Design document stays uncommitted** (project rule); commit when the user gives the go-ahead.
16. **One job per torrent.** A second add for a torrent that is already in the list (same info hash) does not create a second job. `core::request` can compute the hash without network for magnets (`magnet_hash`) and local `.torrent` files (parse the bytes); if a torrent job with that hash already exists and is not Cancelled, bring that existing job forward (main window, Torrents section, selected) and return its id. For sources whose hash is only known after resolution (`.torrent` URLs), the engine checks the jobs snapshot after metadata resolution and fails the duplicate job with "This torrent is already in the list." (the later add-torrent dialog will do this check before creating a job). Basing duplicates on Spool jobs rather than librqbit handles avoids two jobs sharing one handle/cache with conflicting folders, pause/remove/seed ownership.
17. **Cancel keeps the cache and the hash; Remove deletes them.** `core::cancel` of a paused/queued/failed torrent calls an engine `stop(gid)` (delete the session torrent, keep files, keep the `.torrent` cache, keep `gid`/hash); the running-cancel path already keeps them. `core::remove` calls `forget(gid)` (same session cleanup plus delete the cache). Retry therefore reuses the cached metadata and existing files for every Cancel path, while Remove leaves nothing behind.

## How it works

### 1. Crate and removals

- `src-tauri/Cargo.toml`: add `librqbit = "9.1"` (default features; Cargo.lock pins 9.1.0). Raise `rust-version` to `1.85`. `Cargo.lock` is updated and committed later with the rest.
- `src-tauri/src/aria2.rs`: delete.
- `src-tauri/src/lib.rs`: remove `mod aria2;`; remove `aria2::kill_daemon()` from the `RunEvent::Exit` handler (nothing to kill; librqbit lives in-process); drop the `engine_torrent::apply_proxy` call from `set_settings` (see Proxy); add the seeding restore call at setup (see Seeding) and the stop-seeding call when the setting is switched on.
- `src-tauri/src/tools.rs`: remove `ARIA2`, both `ARIA2_SIZE` variants, `aria2c()`, `ensure_aria2c()` and the aria2c entries in `missing`, setup/update and source-text lists. `lib.rs` still keeps the `.torrent` association/argv handling.
- `src-tauri/src/engine_torrent.rs`: rewritten around librqbit (public interface below). Old aria2 helpers/tests go.

### 2. Module: `engine_torrent.rs`

Public items kept for the rest of the app:

```rust
pub struct TorrentRun { pub url: String, pub dir: PathBuf, pub stop_seeding: bool }
pub async fn download(run: &TorrentRun, job_id: &str, jobs: Arc<JobManager>, stop: Stop) -> anyhow::Result<Vec<PathBuf>>;
pub async fn details(gid: &str) -> TorrentDetails;
pub fn stop(gid: &str);                    // delete from session (keep files), keep cache + hash — Cancel; sync wrapper spawning async work
pub fn forget(gid: &str);                  // delete from session (keep files), drop the cache — Remove from list; sync wrapper
pub async fn resume_seeding(jobs: Arc<JobManager>, settings: &Settings); // startup restore
pub async fn stop_all_seeding(jobs: &JobManager);                         // when the setting is switched on
```

`TorrentRun` loses `proxy` (the session holds the SOCKS config) and gains `stop_seeding` (copied from settings at start; the completion path re-reads the live setting, see Seeding).

Internals:

- A process-wide lazily created engine:
  - `session: Arc<librqbit::Session>`, created with `Session::new_with_opts(...)`, and
  - `torrents: Mutex<HashMap<String, ManagedTorrentHandle>>` keyed by 40-char info-hash hex.
- `ensure_session(default_dir)` reads `crate::core::core().settings.get().proxy` for SOCKS and builds:

```rust
let listen = ListenerOptions {
    mode: ListenerMode::TcpAndUtp,
    listen_addr: (std::net::Ipv6Addr::UNSPECIFIED, 0).into(),
    enable_upnp_port_forwarding: false,
    ..Default::default()
};
let connect = socks_proxy(&settings.proxy).map(|url| ConnectionOptions { proxy_url: Some(url), ..Default::default() });
SessionOptions {
    dht: Some(DhtSessionConfig::default()),
    listen: Some(listen),
    connect,
    ..Default::default()   // no librqbit session persistence, no fastresume (see Calls)
}
```

`default_dir` is the first torrent job's `.dir`; every add passes an explicit `output_folder`, so the session default is only a fallback. The session is in-process; dropping the app ends it.

### 3. Adding / resolving a torrent

`download` does, in order:

1. `ensure_session(&run.dir)`.
2. **Resolve the metadata** (`resolve_metadata`), under a stop-aware `tokio::select!` so Pause/Cancel work even while a magnet resolves:
   - If `data_dir()/torrents/<job.torrent.gid>.torrent` exists, read those bytes.
   - Else use `job.url`: `magnet:`/`http(s)://` → `AddTorrent::from_url`; otherwise a local `.torrent` path (missing file → the existing message `The .torrent file is no longer there: {url}`; bytes read from disk).
   - Call `session.add_torrent(source, Some(AddTorrentOptions { list_only: true, overwrite: true, ..Default::default() }))`. This parses local bytes, downloads a `.torrent` URL with librqbit's HTTP client, or resolves a magnet over its DHT/tracker/peer stream (librqbit's `add_torrent` awaits metadata for magnets). It returns `AddTorrentResponse::ListOnly(ListOnlyResponse { info_hash, info, torrent_bytes, .. })`.
   - While waiting, update the job: `status = Downloading`, `phase = "Fetching metadata"`, `detail = ""`, `torrent.fetching_metadata = true` (if metadata was not already cached).
   - Persist `torrent_bytes` to the cache path keyed by the new info hash; set `job.torrent.gid`/`info_hash` to the lower-case hex, `name` from `info.name()`, `fetching_metadata = false`; set `job.file_name = clean_name(name)` when it is empty or `"torrent"`; fill trackers from the torrent's announce list.
   - Check for a duplicate: if `jobs.snapshot()` has a torrent job with this info hash that is neither this job nor Cancelled, `bail!("This torrent is already in the list.")` (Calls 16).
3. **Attach or add** (`add`):
   - If the registry already has a handle for this info hash:
     - `Live` and running → reuse it.
     - `Paused`/`Initializing` → `session.unpause(&handle)`, reuse.
     - `Error` → `session.delete(hash.into(), false)`, drop the registry entry, and add from the cached bytes.
   - Otherwise compute `output_folder` = `run.dir` for a single-file torrent, `run.dir.join(clean_name(name))` for a multi-file one (Calls 9). Call `session.add_torrent(AddTorrent::from_bytes(bytes), Some(AddTorrentOptions { output_folder: Some(...), overwrite: true, paused: false, ..Default::default() }))`; accept `Added` or `AlreadyManaged`; register the handle. A decode error becomes the job error ("The .torrent file is corrupt."-style message; exact wording free).
4. **Poll** every ~500 ms while the download is not finished:
   - `match stop.load(Ordering::Relaxed)`: `PAUSE` → `session.pause(&handle).await`, drop registry entry, `bail!("Paused")`; `CANCEL` → `session.delete(hash.into(), false)`, drop registry entry, `bail!("Cancelled")`.
   - Read `handle.stats()` and serialize it (`serde_json::to_value`) plus metadata facts into `apply_stats(&mut job, &stats_json, &meta)` (pure, tested; see Mapping). Keep the job at `Status::Downloading`; phase "Fetching metadata" only while metadata is unresolved (for a `.torrent` file/URL that window is tiny; for magnets it is the resolution wait), otherwise "Downloading".
   - `stats.error` (or `state = Error`) → clear the registry entry, return the error (`Err(anyhow!(msg))`) so core shows "Failed"; Retry re-adds from cache and resumes.
   - If metadata was not known at the start (cache-less magnet added before resolution, or any source where step 2 did not run), resolve/save it as soon as `with_metadata` succeeds (name, bytes, trackers).
   - Stop flag can also pause/cancel between polls; check at the top of each loop iteration.
5. On `finished`:
   - Build the completed paths from the torrent's output folder (`handle.output_folder()`) plus each metadata file's relative name (`file_infos[i].relative_filename`), keeping only real files. For a single-file torrent that is `<dir>/<name>`; for a multi-file torrent `<dir>/<name>/...`. (Files that are padding entries are skipped/not present.)
   - Seeding decision (below). Then return the paths.

Pause/Cancel/Retry, and adding a job from another source while a download is already in the session (duplicate), follow from the above:
- Pause leaves the torrent paused in the session's registry-less state; Resume (core calls `download` again) re-resolves from cache, finds the handle? — note: the registry entry is dropped on Pause, so Resume looks in the session by info hash first and takes the existing paused handle, then unpauses; if the session does not know it (app restart), it adds from cache with `overwrite: true`, which verifies existing files and continues.
- Because the registry is only an optimization, a small helper `find_handle(hash)` should also try the session (e.g., re-adding the same bytes is idempotent and returns `AlreadyManaged`; use that as the source of truth). Concretely: after resolving metadata, first try adding from bytes when a handle is not in the registry; `Added` and `AlreadyManaged` are both fine, then inspect `stats.state` to decide `unpause` / `delete`+re-add on Error.
- Cancel while running keeps the cached `.torrent` and the files, so Retry can resume (rqbit verifies the pieces when it starts with `overwrite: true`).
- Retry after an engine error: the session may still hold the errored torrent; the attach path deletes it (keep files) and re-adds from cache with `overwrite: true`.

### 4. Mapping librqbit → Job (pure, tested functions)

`TorrentStats` (and the per-peer snapshot) are serialized to JSON once per poll; the mapping functions take `&serde_json::Value` so tests can use realistic fixtures without constructing librqbit's internal types. Verified serialized shapes from the spike:

- `stats` = `{ "state": "live"|"paused"|"initializing"|"error" (flattened, initializing also has "initializing_paused"), "progress_bytes": u64, "uploaded_bytes": u64, "total_bytes": u64, "finished": bool, "error": null|string, "file_progress": [u64], "live": { "download_speed": {"mbps": f64}, "upload_speed": {"mbps": f64}, "snapshot": { "peer_stats": { "live": u32, "live_tcp": u32, "live_utp": u32, "live_socks": u32, "live_seeders": u32, "queued": u32, "connecting": u32, "seen": u32, "dead": u32, ... }, ... } } | null }`.
- peer snapshot = `{ "peers": { "ip:port": { "state": "live"|..., "conn_kind": "tcp"|"utp"|"socks"|null, "client_name": string|null, "counters": { "fetched_bytes": u64, "uploaded_bytes": u64, "downloaded_and_checked_pieces": u32, "fetched_chunks": u32, "connection_attempts": u32, "incoming_connections": u32, "errors": u32, ... } } } }` (exact sample recorded in the spike output).

`apply_stats(job, stats, meta)` sets:

- `downloaded = progress_bytes`, `size = total_bytes`, `speed = download_speed.mbps * 1024*1024` (0 when `live` is null), `ratio = uploaded_bytes / progress_bytes` (0 when progress is 0);
- `torrent.uploaded = uploaded_bytes`, `torrent.upload_speed = upload_speed.mbps * 1024*1024`;
- `torrent.seeders = live.snapshot.peer_stats.live_seeders`, `torrent.peers = live.snapshot.peer_stats.live` (0 without live);
- metadata fields (name, info hash, trackers, fetching flag) from the metadata values already set in step 2/3;
- phase: "Fetching metadata" while metadata is unknown; "Downloading" otherwise. `status = Downloading` during the loop.
- `finished`/state handled by the loop, not the mapper.

`apply_peers(snapshot_json) -> Vec<TorrentPeer>`:
- key → `ip`/`port` (split the address; bracket IPv6 is fine as-is), `client` = `client_name` or "", `connection` = `conn_kind` or "", `state` = `state`, `downloaded` = `counters.fetched_bytes`, `uploaded` = `counters.uploaded_bytes`.
- `TorrentPeer { ip, port, client, connection, state, downloaded, uploaded }`; no `seeder` field (unavailable); no per-peer speeds in the Rust DTO (the window derives them).

`TorrentFile` mapping: `name` from `file_infos[i].relative_filename` (single-file torrents show the file name; multi-file shows the relative path), `length = file_infos[i].len`, `done = stats.file_progress[i]` clamped, `selected = true`.

`TorrentDetails.trackers`: flatten/dedupe the announce list from metadata and/or the live torrent's tracker set; when no handle exists, return default (`files: []`, `peers: []`, `trackers: []`).

### 5. Completion, seeding, setting

`Settings.stop_seeding_after_download: bool` (serde camelCase `stopSeedingAfterDownload`, default false). `core::start` passes it in `TorrentRun.stop_seeding`, but at completion the engine reads the live value from `crate::core::core().settings.get()` so toggling during a download counts.

- **Seeding off** (setting true): after the download completes, `session.delete(hash, false)` (keep files), drop registry entry and cache? — keep the cache for a later Resume? A completed torrent has no Resume in core; keep or delete is fine. Decision: keep the cache until the job is removed (same as seeding off after stop); set `job.torrent.seeding = false`, phase will be set by core to "Saved", return paths.
- **Seeding on** (setting false): leave the torrent live in the session; set `job.torrent.seeding = true`; spawn a **seeding poller** task with `(info_hash, job_id, jobs, meta)`. Core's Ok branch sets `Status::Done` and uses `phase = if j.torrent.seeding { "Seeding" } else { "Saved" }` (new line in core.rs), then runs checksum/MotW/post-hook as today. The poller, every ~1 s while the job is Done and the handle is still in the session/session live: reads `handle.stats()` JSON, updates `torrent.uploaded`, `torrent.upload_speed`, `ratio`, `seeders`, `peers`, keeps `speed = 0`, `phase = "Seeding"`. If the session no longer has the torrent (Remove) or the stats state is Error/Paused, it stops; on Error/Paused it sets `seeding = false`, `phase = "Saved"` (if the job is still there).
- `Remove from list` on a done job calls `engine_torrent::forget(gid)` (already in core::remove for torrents): delete from session (keep files), remove registry entry, delete the cached `.torrent`, so seeding stops.
- `Cancel` during download goes through the stop signal → engine deletes from session (keep files) and returns "Cancelled"; cache, hash and files stay for Retry. A non-running Cancel (paused, failed, queued) calls `engine_torrent::stop(gid)` from `core::cancel`; `core::cancel` no longer clears `job.torrent.gid` for torrents (Calls 17).
- Settings UI: a new row in SettingsView under "Downloading" after "Ask before every download": **Stop seeding after download** — "Finished torrents keep sharing in the background, like qBittorrent. Turn this on to stop as soon as the download completes." A `Switch` saves `{ stopSeedingAfterDownload: v }`.
- `lib.rs` `set_settings`: after saving/broadcast, if `saved.stop_seeding_after_download` is true, await `engine_torrent::stop_all_seeding(&core().jobs)` (deletes all seeding torrents from the session keeping files; sets `seeding = false`, phase "Saved" for those jobs). Turning the switch off does not restart stopped torrents.
- No seeding while Spool is closed; quitting Spool ends seeding.

### 6. Seeding across restarts

`JobManager::load` already turns running/queued non-done jobs into Paused. Done torrents stay Done; those with `torrent.seeding == true` are restored by `engine_torrent::resume_seeding(jobs, settings)` called once from the async startup task in `lib.rs` (after core init):

- For each job with `engine == "torrent"`, `status == Done`, `torrent.seeding`, and `!settings.stop_seeding_after_download`:
  - read `data_dir()/torrents/<gid>.torrent`; if missing, clear `seeding` (phase "Saved") and skip;
  - `ensure_session(job.dir)`, compute the output folder as in section 3, `session.add_torrent(AddTorrent::from_bytes(bytes), Some(AddTorrentOptions { output_folder, overwrite: true, paused: false, ..Default }))` (librqbit rechecks/seeds existing files), register the handle, spawn the seeding poller.
- If the setting is now true, clear `torrent.seeding`, set phase "Saved" (no session add).
- `seeding` is persisted in jobs.json with the rest of the job.

### 7. Old jobs migration

- Old torrent jobs store aria2 gids (16 hex chars) and `torrent.seeding` defaults to false. They load unchanged.
- Previously interrupted (now Paused) torrent jobs resume through `download`: no cache for old jobs, so the source is `job.url` (magnet, `.torrent` URL, or local `.torrent` path). The old aria2 gid is ignored/replaced by the new info hash. `overwrite: true` lets librqbit reuse any piece data already on disk; old `.aria2` control files are left alone.
- Completed old torrents stay Done and do not seed. Old jobs whose source is a since-deleted local `.torrent` fail with the existing message on Resume.
- Old settings.json loads; the new setting defaults to false (keep seeding).

### 8. Details command and UI changes

- `lib.rs`: `torrent_details(id)` unchanged in shape: reads the job's `gid`; empty → default details; otherwise `engine_torrent::details(&gid).await`.
- `jobs.rs`: `TorrentInfo` gains `seeding: bool` (serde camelCase). Comment updated: `gid` is now the info-hash hex.
- `api.ts`: `TorrentInfo.seeding`; `TorrentPeer` = `{ ip, port, client, connection, state, downloaded, uploaded }` (no `seeder`/`downloadSpeed`/`uploadSpeed`); `Settings.stopSeedingAfterDownload` (camelCase of the new field); `TorrentDetails`/`TorrentFile` unchanged.
- `TorrentsView.tsx`:
  - `useTorrentDetails` keeps the last peer byte counts and timestamp in a ref and produces each peer's `downSpeed`/`upSpeed` by delta ÷ elapsed seconds (first poll → 0; reset when the selected job changes); derived rates live in the hook's view state only.
  - The Peers section rows show `ip:port`, client (when known), connection kind, `↓ derived ↓` / `↑ derived ↑`, and downloaded/uploaded bytes (bounded `.tscroll` as now).
  - The proxy note changes: `socks5://`/`socks5h://` → "Torrents use this SOCKS5 proxy. A change applies when Spool starts."; `http://`/`https://` → "HTTP proxies apply to web downloads only — torrents need a socks5:// proxy."; empty → "Torrents use no proxy."; anything else → "Torrents need a socks5:// proxy URL (or leave it empty)."
  - Everything else (kv rows, trackers, files, actions, list columns) stays; `Seeders`/`Peers` keep working from the aggregate numbers.
- `SettingsView.tsx`: the new switch row; the Proxy description becomes "Route web downloads through an http://, https:// or socks5:// proxy; torrents use socks5:// proxies (applied when Spool starts). Empty means a direct connection."
- `api.ts` `TorrentPeer` type change is mirrored in `TorrentsView.tsx`; no other window reads peer rows.

### 9. Proxy

- `socks_proxy(proxy: &str) -> Option<String>`: trim; if the lower-cased string starts with `socks5://` or `socks5h://`, return the trimmed URL; otherwise `None`. `http://`, `https://`, empty or garbage → `None` for torrents.
- The session is created with `ConnectionOptions { proxy_url: Some(url), ..Default::default() }` when usable. librqbit applies it to all outgoing connections (peer TCP through SOCKS, and its HTTP client via reqwest's SOCKS support); DHT/UDP is not proxied by librqbit.
- `set_settings` no longer calls `apply_proxy`; a running session keeps the proxy it was created with. `lib.rs` `set_settings` stays async for the stop-seeding hook.
- The HTTP engine's proxy behavior is unchanged; the single `Settings.proxy` field remains the only proxy input.

### 10. Tools and `.torrent` integration

- `tools.rs` no longer checks for/downloads aria2c; `ToolsStatus.missing` and the setup/update UI simply stop mentioning it. The YouTube tools (yt-dlp/ffmpeg) are untouched.
- `core::request`'s torrent path is unchanged except that `start` builds a `TorrentRun` without proxy and with `stop_seeding`. `want_view("torrents")`/`show-view`, `.torrent` association, argv handling, drag/drop and the picker keep working because they only produce a job with `engine == "torrent"`.

## Tests and verification

### Unit tests (TDD; pure functions)

- `socks_proxy`: socks5/socks5h accepted, http/https/empty/garbage/whitespace/uppercase rejected or accepted as specified.
- `apply_stats`: live stats JSON fixture (with `live` and peer_stats) fills downloaded/size/speed/seeders/peers/uploaded/upload_speed/ratio; paused/initializing/error states; missing `live` → zero speeds; metadata fetching phase; file_progress preserved.
- `apply_peers`: the real spike-shaped snapshot JSON → rows (ip, port, client, connection, state, downloaded, uploaded); empty snapshot; IPv6/malformed addresses tolerated.
- `TorrentFile` mapping: single-file and multi-file metadata + file_progress (done clamped; names relative).
- Output-folder rule: single file → `dir`, multi-file → `dir/<name>`; empty/missing name falls back to `dir`.
- Seeding helpers: `phase_after_finish(seeding)`, setting default false, old settings JSON loads with the new field default.
- Completion paths: `output_folder` + metadata relative names → existing paths (temp-dir test).
- Cache path: info-hash hex + `.torrent` file name; no path traversal.
- Safe folder helper: `clean_name` on names containing `/`, `\`, `..`, empty, control characters and Windows reserved words yields one normal component inside `job.dir`.
- Duplicate finder: chooses a non-Cancelled torrent job with the same info hash, ignoring the current job and Cancelled jobs.
- Existing tests (27) keep passing except those tied to aria2/old engine helpers, which are removed/replaced. Aim for ≥ 25 tests.

### Manual checks (fresh test copy with `STREAMPULSE_PIPE=spooltest-torrents`, per WORKFLOW.md)

1. Ubuntu `.torrent` path via paste/drag/picker/Explorer (app closed and running in tray): starts, shows Torrents, reaches >10 peers and >10 MiB/s within 30 s, completes; Torrents list and panel show seeders/peers/speeds; panel peers show client names and derive speeds; files/trackers appear.
2. Magnet with `dn`: row shows the `dn` name, "Fetching metadata" while resolving, then name/size and peers; Pause/Cancel during metadata resolution works; Resume continues.
3. `.torrent` URL: downloads and starts.
4. Pause → Resume (same job, files continue; no restart of the data), Cancel (session entry gone, files remain), Retry (resumes from files), Remove (job gone, files stay).
5. Seeding default: after completion phase is "Seeding", upload speed/ratio update; Remove stops it; Settings switch **Stop seeding after download** on → completion phase "Saved", no uploads; toggling it on while a torrent seeds stops it; restart while seeding resumes seeding when the switch is off, and does not when it is on.
6. Quit Spool mid-download → restart shows Paused → Resume continues (files rechecked, no data loss). Quit/restart while seeding → seeding resumes.
7. Multi-file torrent: files land under `<dir>/<name>/...`, panel lists files, Open/Show in folder work; stored Job.files stays capped (one path).
8. Proxy: set a `socks5://` proxy, restart, torrent traffic uses it (or at least starts); set an `http://` proxy → Torrents panel note says HTTP proxies apply to web downloads only, torrent still downloads directly; HTTP engine still uses the proxy.
9. No aria2c anywhere: rename/remove `%LOCALAPPDATA%\com.streampulse.app\tools\aria2c.exe`, confirm torrents work and the Setup UI no longer mentions aria2c; `git grep -il aria2` finds no engine references.
10. Tools/setup, updates, `.torrent` association, single-instance, `.torrent` open while running, `open folder`, checksum option, post hook and MotW for a torrented executable still behave as before.
11. A corrupt `.torrent` file and a deleted `.torrent` path show clear errors; Retry after killing network/engine failures recovers.

### Build checks

- `cargo test --locked` (after Cargo.lock update), `cargo check --locked --all-targets`, `npm run build`, `node scripts/check-version.mjs` → four `ok 1.0.6`.
- `npx tauri build` → `Spool_1.0.6_x64-setup.exe`. Do not install without the user's go-ahead.
- CI risk to watch: `.github/workflows/check.yml` builds on Windows, macOS and Ubuntu 22.04 with stable Rust; librqbit's ~360 crates (aws-lc-sys C build) must compile on all three. Local Windows MSVC 14.44 + Rust 1.95 compiled it in the spike.

## What is left to the builder

- Exact librqbit accessors for trackers (metadata announce list vs `TorrentStateLive::torrent().trackers`), `file_infos` relative names, and `file_progress` ordering; verify with a single-file (Ubuntu) and a multi-file torrent and adjust the pure mappers.
- Exact error text for corrupt `.torrent`, missing file, metadata failures; keep the existing messages where a user already knows them.
- Polling cadence (500 ms stats, 1 s seeding, 1.2 s details) and how much per-poll JSON work is acceptable on large torrents; measure briefly with a multi-file torrent.
- Where the DHT state lands on each OS (librqbit defaults) and whether it collides with an installed rqbit; acceptable if it stays in the user profile.
- Dropdown/label copy for the setting; exact proxy-note wording (above is a draft).
- Any code needed to keep `cargo check --locked --all-targets` green on the three CI platforms.
