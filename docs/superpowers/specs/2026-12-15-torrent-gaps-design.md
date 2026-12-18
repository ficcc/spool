# Torrent engine gaps: Spool-side fixes and workarounds — design

**Date:** 2026-12-15
**Status:** Draft for approval
**Scope:** Closes groups A, B and D of the 2026-12-15 librqbit limitation review: the gaps Spool can fix itself (A), workarounds for the engine APIs librqbit does not have (B), and the mitigations for keeping librqbit as a dependency (D). Group C — the protocol-level gaps inside librqbit (sequential/rarest-first/first-and-last piece order, MSE/PE encryption, BitTorrent v2, web seeds/super-seeding, per-peer progress/relevance/files/seeder data, per-file priority levels, HTTP proxy for peer connections, DHT/UDP through SOCKS) — is **out of scope**: the user chose to keep librqbit 9.1.0 unforked and leave C as documented engine limits. The engine-swap design (`2026-12-15-torrent-engine-librqbit-design.md`) and the four-part qBittorrent-parity order (engine → menus + categories/tags → add-torrent dialog → peers/info table) stay as they are.

## Intent and why

The engine swap (librqbit 9.1.0, uncommitted on `feature/download-engine`) shipped multi-peer speed, seeding, per-peer rows and the seeding switch. The final review of that work and the later limitation review left a list of gaps. Most are Spool-side: librqbit's API exposes more than the engine-swap plan used (file selection, session rate limits, blocklist/allowlist URLs, UPnP forwarding, session persistence + fastresume), while a few things Spool deliberately left out are now worth having. This design closes those without touching the proto­col layer and without changing engines.

Nothing here fixes C. A user who needs private-tracker encryption, v2-only torrents, web seeds or a full table of per-peer progress would need libtorrent (held in reserve); this design says so in a new `docs/torrent-engine.md` and documents what C leaves out.

## Goals

**A — Spool can fix these itself, no engine change**

- **A1 Seeding limits + per-torrent seeding control.** Two new global settings: seed ratio limit and seed time limit (0 = off). The seeding poller stops a torrent when its ratio (cumulative uploads, carried across restarts) or seed time reaches the limit, exactly like the switch does today (delete from session, keep files, `seeding=false`, `seed_override=false`, live upload numbers zeroed — upload speed, speed, peers, seeders — while the cumulative `uploaded`/`ratio` stay for the ratio history, phase "Saved"). A torrent's seed time accumulates in the job (`torrent.seed_time_ms`, persisted) while it is seeding. The Torrents panel gets **Stop seeding** (when seeding) and **Start seeding** (finished, not seeding); a manual start works even when a limit has already been reached (`torrent.seed_override`) so the poller does not immediately stop it again.
- **A2 Force start / queue.** "Start now" on a download waiting its turn actually starts it past the global concurrency cap (today `start_now` calls `start`, which re-queues it when the cap is full).
- **A3 Fastresume.** No full recheck after a restart for torrents librqbit knows: enable librqbit's JSON session persistence + fastresume under `data_dir()/torrents/session`, and reconcile the restored torrents against `jobs.json` at session creation. Paused torrents stay paused (their handle stays registered, so Resume unpauses), finished seeding torrents keep seeding, everything else is removed from the session. `jobs.json` stays the source of truth.
- **A4 Country codes in the peers list.** Bundle an offline GeoIP database (DB-IP Lite Country, CC BY 4.0), look the peer IP up locally and show its ISO country code in the peers rows (with the full name on hover).
- **A5 Per-file selection.** File checkboxes in the Torrents panel; the selection is saved on the job (`torrent.selected_files`) and pushed to the engine with `Session::update_only_files`, so only the chosen files are fetched.
- **A6 Proxy change without restarting Spool.** Changing the proxy (and the other session options below) rebuilds the torrent session in place, briefly pausing running downloads and resuming them through the new proxy.
- **A7 UPnP port forwarding.** A Settings switch; off by default.
- **A8 IP blocklist.** A Settings URL for a peer blocklist (allowlist stays unexposed). A blocklist that fails to load does not break torrents; the engine falls back to no blocklist and the Settings panel shows why.
- **A9 Torrent speed limits.** Global download and upload limits for torrents (KB/s, 0 = unlimited), applied live without a restart.
- **A10 Own fixes** (the deferred minors from the engine-swap review): trackers shown while paused; per-torrent stop/start seeding UI (A1); malformed SOCKS URL rejected before saving; "Fetching metadata" cleared when Pause/Cancel ends resolution; case-insensitive URL schemes (`MAGNET:`, `HTTPS://`); the stop-seeding call not repeated on every settings save; panel proxy placeholder corrected.

**B — workarounds for engine APIs librqbit lacks**

- **B1 Force recheck.** Remove the torrent from the session (keep files) and re-add it from the cached `.torrent`; librqbit rechecks the files on add. Phase shows "Checking…" until the recheck ends.
- **B2 Force reannounce.** Available while a torrent is seeding: pause and immediately unpause the handle; librqbit starts a fresh peer stream and announces to the trackers again (no reload, no recheck). Paused or stopped torrents must be started first.
- **B3 Edit trackers.** A small editor in the Trackers section (one URL per line). Saving rewrites only the top-level `announce` / `announce-list` bencode keys of the cached `.torrent` (the `info` dictionary is kept byte-for-byte, so the info hash never changes), updates the job and, when a handle exists, reloads the torrent from the new bytes.

**D — dependency and CI mitigations**

- **D1** Pin librqbit to exactly 9.1.0, drop the unused `http-api-client` feature, keep all librqbit code behind the engine boundary, add a short `docs/torrent-engine.md` (why librqbit, the C limits, the GeoIP source/attribution, an upgrade checklist) and pure tests for every new helper.
- **D2** Add the bundled GeoIP database (attribution + refresh script), keep the existing three-OS CI (Windows, macOS, Ubuntu 22.04) passing; CI on all three platforms is the remaining confirmation after the user pushes.

## Non-goals

- **C, all eight items**, listed above. No librqbit fork, no libtorrent swap, no qBittorrent sidecar.
- Per-torrent overrides of the seed limits or speed limits; per-file priority levels (High/Low); file-selection UI in an add-torrent dialog (the panel checkboxes are this design's UI; the later dialog reuses the command).
- Context menus and the right-click actions (they arrive in part 2 and will call the same commands as the panel buttons).
- The add-torrent dialog, categories/tags, the full peers/info table, preview/streaming.
- Exposing the allowlist, a fixed listen-port setting, or per-torrent speed limits.
- Any change to the HTTP/yt-dlp engines beyond the force-start flag and the shared scheme helper; any app version change (stays 1.0.6); any release, install or commit.

## Constraints

- Tauri 2 + Rust (edition 2021, local Rust 1.95) + React/TypeScript; Windows is the main target, CI checks macOS and Ubuntu 22.04 (`.github/workflows/check.yml`).
- librqbit stays 9.1.0 (Apache-2.0). New dependencies only `maxminddb = "0.34"` (ISC); no new bencode crate and no new async runtime.
- `job.torrent` rides the 300 ms jobs broadcast: the new fields are tiny (one bool, one count, one optional index list). Peer rows and files stay on-demand through `torrent_details`.
- `settings.json` and `jobs.json` from 1.0.6 and earlier must keep loading; new fields default (`serde(default)`, camelCase).
- No secrets in the repo, logs or handoff; the GeoIP DB is bundled with its attribution.
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead; this design and its plan are uncommitted.
- No visual redesign: new controls use existing `setrow`, `input`, `btn`, `Switch`, `tsec`, `tpeer` styles and Spool's copy voice.

## Approaches considered

**Engine route.** Keeping librqbit unforked (chosen) vs forking librqbit to build C (large protocol work, a fork to maintain — rejected by the user's "skip C") vs switching to libtorrent through `lt-rs` (0.1.x bindings, Boost + b2 + C++; verified only for Linux docs, no peer-info bindings — held in reserve, not now) vs driving qBittorrent over its Web API (no official headless Windows build, second daemon, GPL binary — rejected earlier).

**Fastresume.** (a) Keep re-adding from cache (today's behaviour): simple, but every restart rechecks everything — A3 exists to fix that. (b) Enable librqbit's session persistence + fastresume and let librqbit restore its own session: Spool's `jobs.json` has to be reconciled immediately after the session is created; the session restores paused/active state from librqbit's own store, which Spool updates whenever it pauses/unpauses/deletes. Chosen. (c) Spool-side fastresume: impossible without engine support. Trade-off of (b): librqbit auto-adds persisted torrents inside `Session::new_with_opts` before Spool can reconcile; interrupted downloads may exchange pieces for the moment the session is being created, and then the restore plan pauses them. No data is lost, the proxy is the new session's, and the window is one session creation.

**Blocklist failure.** Fail the session (librqbit's default; a bad URL breaks all torrents) vs retry without the blocklist and show a warning. Chosen: retry + warning.

**GeoIP source.** MaxMind GeoLite2 needs an account and EULA and cannot be freely redistributed; DB-IP Lite Country is a free monthly MMDB under CC BY 4.0 with attribution, 4.17 MB gzipped in December 2026. Chosen: DB-IP Lite bundled at `src-tauri/resources/geoip/dbip-country-lite.mmdb`, read with `maxminddb`.

**Seeding limit enforcement.** librqbit has no limit/stop-condition API; the existing 1 s seeding poller is the place. Seed time lives in the job (persisted) rather than in memory so a limit survives a restart.

**Tracker rewrite.** Adding a bencode crate with raw-slice preservation is not needed: the top-level rewrite only needs a small scanner (skip values, copy everything except `announce`/`announce-list`, keep the `info` value's bytes verbatim). Hand-written, tested against librqbit's own parser.

## Decisions made with the user

- Keep librqbit 9.1.0; do not fork, do not switch engines.
- Skip group C; implement groups A, B and D.
- The earlier user decisions hold: seeding is on by default; the Settings switch stops seeding; no add-torrent dialog in this part; torrents still start straight away; the single Proxy setting remains; no commits without the go-ahead.

## Calls I am making (check these; override any)

1. **Scope is exactly A/B/D.** Nothing in C gets a workaround beyond what A/B already do (no fake per-peer columns, no "sequential" toggle).
2. **Six new Settings fields** (camelCase, serde default): `seed_ratio_limit: f64` (default 0.0; 0 = off; clamp 0..1000), `seed_time_limit_minutes: u32` (0 = off; clamp 0..1_000_000), `torrent_download_limit_kbps: u32` and `torrent_upload_limit_kbps: u32` (0 = unlimited; clamp 0..1_000_000), `torrent_upnp: bool` (default false), `torrent_blocklist_url: String` (default ""; trimmed; http/https only). A new "Torrents" panel in SettingsView after "Downloading" holds these, and the existing "Stop seeding after download" switch moves into it. Text fields (proxy, blocklist URL) and number fields keep a draft and save on Enter/blur, not per keystroke.
3. **Seed limits are global** and apply to every seeding torrent. Reaching one stops seeding the same way the switch does (delete from session, keep files; `seeding=false`, `seed_override=false`, live upload numbers zeroed — upload speed, speed, peers, seeders — with the cumulative `uploaded`/`ratio` kept as the ratio history, phase "Saved"). Seed time is counted by the seeding poller while the stats state is live and stored in `torrent.seed_time_ms` (reset to 0 when a download finishes and starts seeding). **Ratio is cumulative across restarts and reloads**: librqbit's uploaded counter starts at 0 for every new handle, so the job keeps `torrent.uploaded_base`; `torrent.uploaded` becomes the job's total upload (base + the handle's live bytes) and `ratio = uploaded / progress_bytes`; when a handle is registered (add, restore, reload, Start seeding) the base is set to `old_total − the new handle's bytes already uploaded`. `torrent.seed_override` (persisted) is set by a manual **Start seeding** so the automatic limits do not immediately stop a torrent the person deliberately restarted; it clears whenever seeding stops or the download restarts, and the restore plan keeps an override job seeding even when a limit is already reached (the Stop-seeding switch still wins at startup). Starting seeding re-adds from the cache, so librqbit checks the files first ("Checking…" then "Seeding"); stopping seeding deletes the session entry, so that check is the cost of restarting a seed.
4. **Per-torrent seeding buttons in the panel:** "Stop seeding" when a Done job is seeding; "Start seeding" when a Done job is not seeding (and metadata is available). Start seeding re-adds from the cache, sets `seeding`/`seed_override`, phase "Checking…" until the files are checked and the poller sees it live ("Seeding"); it works while the Settings switch is on, but the switch is applied again at the next app start (existing semantics). Stop seeding deletes from the session, keeps cache and files, phase "Saved". These buttons move into the context menu in part 2; the panel keeps them until then.
5. **Fastresume (A3):** `SessionOptions.persistence = Some(SessionPersistenceConfig::Json { folder: Some(data_dir()/torrents/session) })` and `fastresume: true`. A new pure `restore_plan(jobs, restored_hashes, settings)` decides for each restored handle: keep seeding (Done+seeding, switch off, and either under the limits or `seed_override`), pause (register the paused handle for Resume), stop seeding (switch on, or a limit already reached without override; delete + clear flags), or delete (no job, Done-not-seeding, Cancelled, Error, queued/waiting). The engine applies the plan immediately after session creation; `KeepSeeding` un-pauses its handle via `ensure_running` because `Session::stop` pauses every torrent before a rebuild stops the old session (librqbit then restores it paused). If the persistence store is absent/corrupt, the old add-from-cache path stays as the fallback (recheck). The engine is created at startup whenever any torrent job exists (even if none is seeding), so restoring happens once at launch. Known trade-off: librqbit auto-adds persisted torrents during session creation; interrupted downloads can move a few pieces until the plan pauses them in the same startup. Fastresume trusts librqbit's stored bitfield after its random-sample validation (standard fastresume behaviour).
6. **Reconfiguration (A6/A7/A8):** session-affecting settings are the effective SOCKS proxy, `torrent_upnp` and `torrent_blocklist_url`. `lib.rs::set_settings` compares before/after with a pure `torrent_sync_needed(old, new)` (proxy, UPnP, blocklist, the two rate limits) and spawns `engine_torrent::sync_settings()`; it also spawns `engine_torrent::stop_all_seeding()` only when `stopSeedingAfterDownload` changed false→true (fixes the per-save stop). `sync_settings` takes a process-wide `LIFECYCLE` async lock, applies the rate limits live, and if the session options differ from the engine's recorded options: sets a `RECONFIGURING` flag, signals PAUSE to runs of torrent download jobs and waits for them to leave running, stops the old session (`Session::stop`), drops the engine, creates a new session with the current settings (persistence restores the paused/seeding torrents), applies the restore plan, registers handles, then `core::resume` the jobs it paused and clears the flag. Paused jobs stay paused; seeding pollers look up the current engine each tick and skip while `RECONFIGURING`; a download starting mid-rebuild waits for the flag to clear; recheck/reannounce/tracker actions refuse while it is set. Creating a session while another rebuild is waiting is prevented by the same lock; consecutive settings changes coalesce (each sync re-reads the current settings and no-ops when the engine already matches).
7. **UPnP (A7)** is the switch alone: `ListenerOptions.enable_upnp_port_forwarding = settings.torrent_upnp`, listener on an OS-chosen port; librqbit announces the bound port and starts UPnP itself (verified in 9.1.0). No fixed-port setting.
8. **Blocklist (A8):** pass `torrent_blocklist_url` (http/https) as `SessionOptions.blocklist_url`; allowlist is not exposed. If session creation with the blocklist fails, retry once without it, store the error in the engine (`blocklist_error`), and return it through a new `torrent_engine_status()` command (`{ blocklistError: string }`, camelCase), shown as a small note under the blocklist field in Settings. A URL that is not http(s) is rejected in the UI (not saved) and trimmed in `Settings::set`.
9. **Torrent speed limits (A9):** both settings become a `LimitsConfig` at session creation (kbps × 1024 bytes/s; 0 → `None`) and are applied live with `session.ratelimits.set_download_bps` / `set_upload_bps` when an engine exists. No per-torrent limits.
10. **GeoIP (A4):** `maxminddb = "0.34"`; DB-IP Lite country MMDB bundled at `src-tauri/resources/geoip/dbip-country-lite.mmdb` via `bundle.resources` (`resources/geoip/` → `geoip/`); `scripts/fetch-geoip.mjs` downloads the current month's gz from `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz`, gunzips it to that path; `src-tauri/resources/geoip/README.md` carries the attribution ("IP Geolocation by DB-IP — https://db-ip.com", CC BY 4.0). A new `geoip.rs` lazily loads the file from a path set once in `lib.rs setup`; `TorrentPeer` gains `country: String` (ISO alpha-2 upper-case or ""), filled in `engine_torrent::details`. The panel shows the code after the connection kind (`· US`) with the country name from `Intl.DisplayNames` as the tooltip. Missing or corrupt DB → empty codes, no errors. A small attribution line sits at the bottom of the Torrents Settings panel.
11. **Per-file selection (A5):** `TorrentFile` gains `index: usize` (librqbit's real file index) and `selected` becomes truthful; `TorrentInfo` gains `selected_files: Option<Vec<usize>>` (None = all files). Hidden padding files (existing behaviour) keep their real indices. The engine passes `only_files` when adding (download, attach, resume-seeding, reloads) and new command `set_torrent_files(id, onlyFiles)` calls `Session::update_only_files` when a handle exists (otherwise the job field alone applies at the next add); "all selected" sends `null`; selection is persisted on the job and mirrored by librqbit's persistence `update_only_files`. UI: checkboxes in the Files section, disabled when the job is Done or fetching metadata; at least one file must stay selected.
12. **Recheck and tracker edits** use one engine helper: bytes = cached `.torrent` (fallback `handle.with_metadata(|m| m.torrent_bytes)`); delete from session keeping files, remove the registry entry, add from bytes with `overwrite: true`, the job's folder and selection, and `paused` as decided; register the handle. They are disabled while the job is running or fetching metadata (the panel says "Pause first."). Because deleting removes librqbit's fastresume bitfield, a reload always does a full file check.
    - **Recheck (B1):** Paused or Done jobs. Add paused unless the job is Done+seeding (then add running so it seeds after the check); set phase "Checking…"; a small watcher polls the handle until the state is no longer initializing and sets the final phase (Paused / Saved / Seeding) or "Failed" on error (core's error handling stays for download errors). Files are rechecked by librqbit's normal initialization.
    - **Reannounce (B2):** only Done+seeding jobs with a registered handle. Pause, then unpause the same handle (`session.pause` → `session.unpause`): librqbit builds a fresh peer stream with `announce = true`, so trackers are re-announced without a reload or recheck. Phase stays "Seeding"; an error is returned to the panel.
    - **Edit trackers:** a Trackers-section editor (textarea, one URL per line; each line a valid http/https/udp URL; trimmed, deduped, order kept; empty allowed). `set_torrent_trackers(id, trackers)` rewrites the cached bytes with `with_trackers` (only top-level `announce` = first tracker and `announce-list` = one-element lists; every other top-level value, including the whole `info` dict, copied byte-for-byte → info hash unchanged), writes the cache atomically, updates `job.torrent.trackers`, and reloads when a handle exists (running only if Done+seeding; otherwise paused; a job with no handle just takes the new bytes at the next add/Retry). Details and job trackers come from the metadata announce list, so they show while paused and after an edit.
13. **Queue/force start (A2):** `Job.force_start: bool` (default false, not mirrored to TS). `start_now(id)` sets it and calls `start`; `start` skips the `max_concurrent` check when it is set and clears it when the job enters Starting. `pump` still counts running jobs, so other waiting jobs keep waiting.
14. **Own fixes (A10):** clear `fetching_metadata` before returning from a Pause/Cancel during metadata resolution; trackers from metadata while paused; a shared `has_scheme(url, "magnet:"/"http://"/"https://")` case-insensitive helper used by torrent detection, duplicate lookup, local-file branch, URL validation and `resolve_metadata`; SOCKS URL validation (scheme + host + port) in the Settings UI before saving and a clear engine error for a bad value saved by hand; stop-seeding only on a false→true switch change; panel placeholder `socks5://127.0.0.1:1080`.
15. **D:** `librqbit = { version = "=9.1.0", default-features = false, features = ["default-tls"] }` in Cargo.toml; new `docs/torrent-engine.md` (why librqbit, the C limits as a reference table, GeoIP source/attribution/refresh, the upgrade checklist); new pure tests listed below; CI stays the existing workflow (the plan will include running the same checks locally; the three-OS run after a push is the user's confirmation). `engine_torrent.rs` + `torrent_map.rs` (+ new `geoip.rs`) remain the only files that know librqbit.
16. **No app-version change** (1.0.6); `node scripts/check-version.mjs` must keep showing four `ok`.

## How it works

### 1. Settings, jobs and types

`src-tauri/src/settings.rs` — new fields (call 2), defaults, clamping and trimming in `Settings::set`:
- `seed_ratio_limit`: non-finite/negative → 0; clamp 0..1000.
- `seed_time_limit_minutes`: clamp 0..1_000_000.
- `torrent_download_limit_kbps`, `torrent_upload_limit_kbps`: clamp 0..1_000_000.
- `torrent_blocklist_url`: trim; stored as given (empty or http/https; validation UI-side).
- `torrent_upnp`: bool.

`src-tauri/src/jobs.rs`:
- `TorrentInfo` gains `selected_files: Option<Vec<usize>>`, `seed_time_ms: u64`, `seed_override: bool`, `uploaded_base: u64` (camelCase `selectedFiles`, `seedTimeMs`, `seedOverride`, `uploadedBase`; `uploaded` is the cumulative total shown in the UI and `ratio` is computed from it).
- `Job` gains `force_start: bool` (camelCase `forceStart`).
- `TorrentInfo` serde test extended for the three new fields.

`src-tauri/src/torrent_map.rs`:
- `TorrentFile { index, name, length, done, selected }`; `details_from(stats, files: &[(usize, String, u64)], peers_snapshot, trackers, only_files: Option<&[usize]>)` — `index` is the librqbit file index, `selected = only_files.map_or(true, |s| s.contains(&index))`.
- `apply_stats` and `apply_seed_stats` set `uploaded = uploaded_base + the handle's uploaded_bytes` and `ratio = uploaded / progress_bytes` (0 when progress is 0); completion/`resolved_from`/`metadata_files` switch to the `(index, name, len)` shape (padding files still skipped; original indices kept).
- New pure helpers: `seed_limit_reached(ratio, seed_time_ms, settings) -> bool`; `restore_plan(jobs, restored_hashes, settings) -> Vec<RestoreAction>` (`KeepSeeding(id)`, `Pause(id)`, `StopSeeding(id)`, `Delete`); `has_scheme`; `torrent_sync_needed(old, new)`; `torrent_proxy(proxy) -> Result<Option<String>, String>`; `with_trackers(bytes, trackers) -> anyhow::Result<Vec<u8>>` (bencode rewrite; scanner keeps raw `info` bytes).
- `TorrentPeer` gains `country: String` (filled by the engine; torrent_map leaves "").

`src/desktop/api.ts`: mirrors the new fields (`TorrentInfo`, `TorrentPeer.country`, `TorrentFile.index`, `Settings` additions) and the new commands (`setTorrentFiles`, `torrentRecheck`, `torrentReannounce`, `setTorrentTrackers`, `torrentStopSeeding`, `torrentStartSeeding`, `torrentEngineStatus`).

### 2. Engine session lifecycle

`engine_torrent.rs` keeps one process-wide `Engine { session, torrents, options, blocklist_error }` behind `OnceLock<Mutex<Option<Arc<Engine>>>>`. New module-level pieces:

- `SESSION_CONFIG` derived from `Settings`: `(effective_socks, upnp, blocklist_url, download_kbps, upload_kbps)`; compared with the engine's recorded `options` to decide whether a rebuild is needed (rate limits are not part of the rebuild key).
- `LIFECYCLE: tokio::sync::Mutex<()>` — held by `ensure_engine` creation and `sync_settings`; `RECONFIGURING: AtomicBool`.
- `POLLERS: Mutex<HashSet<String>>` — one seeding poller per job id; a re-spawn is a no-op while the id is present; the poller removes its id on exit.

`ensure_engine(default_dir)` builds the session with:
- `dht: Some(DhtSessionConfig::default())`, listener `TcpAndUtp`, `(IPv6Addr::UNSPECIFIED, 0)`, UPnP = `torrent_upnp`,
- SOCKS proxy from `torrent_proxy(settings.proxy)` (error surfaced to the caller),
- `ratelimits` from the two torrent limit settings,
- `persistence: Some(SessionPersistenceConfig::Json { folder: Some(data_dir().join("torrents").join("session")) })`, `fastresume: true`,
- `blocklist_url` when set (fallback + warning on failure, call 8).

After creation, `restore_plan` runs against `jobs.snapshot()` and the hashes restored in `session.with_torrents(...)`; the engine applies KeepSeeding / Pause / StopSeeding / Delete (registering handles, spawning pollers, clearing flags and phases as decided), and records the blocklist warning. `ensure_engine` is also the place that fails on a malformed SOCKS URL with a clear message.

`download()` / `attach_or_add`:
- same metadata resolution, duplicate claim, pending-stop wait, cache write and add path as today, with the job's `selected_files` passed to `AddTorrentOptions.only_files` and the folder rule unchanged;
- when a registry handle is initializing, wait for initialization before unpausing it (restored paused handles can be initializing), then unpause if stats are paused;
- at the top, wait while `RECONFIGURING` is set; abort "Paused" / "Cancelled" clearing `fetching_metadata` first.

`sync_settings()` (spawned from `set_settings`, call 6): lock `LIFECYCLE`; read current settings; apply rate limits live; if session options changed: set `RECONFIGURING`, snapshot torrent jobs, signal PAUSE to every running torrent job, wait (100 ms poll, bounded wait) until none is running, stop and drop the old engine, create the new one (with `ensure_engine` — persistence restores, the plan applies), resume the paused-by-us job ids through `core::resume`, clear `RECONFIGURING`. Rebuilds when no session exists simply update the stored desired options (the next `ensure_engine` uses them).

`startup(jobs, settings)` (replaces `resume_seeding`, called once in `lib.rs setup` after core init): if any torrent job exists, `ensure_engine` with the first torrent job's dir (this creates the session and runs the restore plan). Then the existing seeding-restore loop runs: for Done+seeding jobs not already kept/registered, add from cache and spawn a poller (unless the stop-seeding switch is on or a limit is already reached without `seed_override` — those clear `seeding` to "Saved"); Done+seeding jobs already kept are left running. The seeding poller: every 1 s, skip while `RECONFIGURING`; fetch the current engine and handle; existing `seed_tick` transitions; accumulate `seed_time_ms` while live; check `seed_limit_reached` when `!seed_override` → stop seeding (delete from session keep files, clear fields/phase); on missing handle/paused/error clear seeding/phase. On a "wait" tick the poller keeps "Checking…" if the job is still showing it, otherwise sets "Seeding"; when the state becomes live it sets "Seeding". Rebasing `uploaded_base` happens whenever a handle is registered (restore, attach, reload, Start seeding).

### 3. Seeding controls

- `stop_seeding_job(engine, hash, job_id, jobs)`: delete from session (keep files), clear `seeding`/`seed_override` and the live upload numbers (upload speed, speed, peers, seeders), keep the cumulative `uploaded`/`ratio`, phase "Saved" if the job is Done. Used by: switch-on stop, seed-limit stop, manual Stop seeding, completion-with-switch-on.
- `start_seeding(job_id)` (engine command, async): cache bytes → parse → compute folder/selection → add running with `overwrite: true` → register → job `seeding = true`, `seed_override = true`, phase "Checking…" → spawn poller if absent; the poller keeps "Checking…" while the handle is initializing and sets "Seeding" once it is live. Errors become the returned `Err(String)` shown in the panel. The re-add has no fastresume data, so the files are checked first; stopping seeding deletes the session entry, which is what discards the bitfield.
- `stop_seeding(job_id)`: gid from the job; stop_seeding_job; Result.
- Limits are read live from settings in the poller, so changing a limit applies on the next tick without a sync.

### 4. Queue / force start

`core::start_now(id)`: if the job is Queued, set `force_start = true` and call `start(id)`. `core::start`: if `job.force_start` is true, skip the max-concurrent check; when the job moves to Starting, clear `force_start`. `pump` unchanged (it counts running jobs, so the forced one occupies a slot). Download window/list "Start now" keep their calls.

### 5. Per-file selection

- `set_torrent_files(id, only_files: Option<Vec<usize>>)` (lib command): validate the job is a torrent and the indices are in range and non-empty (None = all); persist sorted indices on the job; if the registry/session has a handle, call `session.update_only_files(&handle, &HashSet)` and return an error string if it fails. Details poll then shows the new `selected` flags immediately (the panel can also optimistically update from the command's result).
- Add/reload/resume pass `job.torrent.selected_files` as `only_files`.
- Panel: each file row gets a checkbox (`checked = f.selected`), disabled when `status === 'done'` or `fetchingMetadata`; clicking toggles; if all become checked → send `null`; unchecking the last selected is prevented with a small note.

### 6. Reload actions and tracker rewrite

- `reload(job_id, bytes, paused)` (internal): delete the session torrent (keep files), drop the registry entry, compute folder/selection from the job, add from bytes with `overwrite: true` and the selection, register, and if a poller exists it picks the new handle up on the next tick.
- `recheck(job_id)` (command): require status Paused or Done and not running/fetching; bytes = cache (fallback metadata bytes); reload paused = !(Done && seeding); set phase "Checking…"; spawn a watcher (500 ms) that sets the final phase once stats state != initializing (Paused / Saved / Seeding; "Failed" on error state) and stops when the job disappears.
- `reannounce(job_id)` (command): require Done && seeding and a registered handle; `session.pause(&handle).await` then `session.unpause(&handle).await`; no reload, no recheck; phase stays "Seeding". An error is returned to the panel.
- `set_trackers(job_id, trackers)` (command): validate URLs; bytes = cache; `with_trackers(&bytes, &trackers)::?`; write cache atomically; update job.torrent.trackers; if a handle exists (not running/fetching), reload with the new bytes (paused unless Done+seeding) and set an appropriate phase; if the job is running/fetching, return the "Pause first." error; if no handle, just save (next add uses it).
- `with_trackers` (torrent_map, pure): parse the top-level bencode dictionary; copy every entry except `announce` and `announce-list` verbatim (including the `info` value's exact bytes); insert `announce` = trackers[0] when non-empty and `announce-list` = [[t] for t in trackers] when non-empty, in sorted key order; return the rebuilt bytes. Tests parse the result with `librqbit::torrent_from_bytes` (in engine tests) and assert the info hash is unchanged and the announce list equals the input.
- UI: Trackers section gets an Edit button; while editing it shows a textarea (one URL per line), Save and Cancel, and an inline error for bad lines; otherwise the existing list. Panel actions row gains Stop/Start seeding, Recheck, Reannounce; all disabled by the running/fetching rules.

### 7. GeoIP

`src-tauri/src/geoip.rs` (new):
- `init(path: PathBuf)` stores the resource path (called once in `lib.rs setup` with `app.path().resource_dir()?.join("geoip/dbip-country-lite.mmdb")`; tests call it or pass a path directly).
- `country_of(ip: &str) -> String`: parse `IpAddr`; lazily open the reader (`OnceLock<Option<Reader<Vec<u8>>>>`); lookup `country.iso_code`; return upper-case 2-letter code or ""; any error → "".
- `engine_torrent::details` fills `peer.country = geoip::country_of(&peer.ip)` after `details_from`.
- UI: peer row appends `· {p.country}` when non-empty; title uses `new Intl.DisplayNames(['en'], { type: 'region' }).of(p.country)` (guarded with try/catch).
- `src/desktop` tests? none; pure Rust tests use the bundled DB for 8.8.8.8 ("US") and a loopback address ("").
- Resource: `resources/geoip/dbip-country-lite.mmdb` + `resources/geoip/README.md`; `scripts/fetch-geoip.mjs` (Node 22: https + zlib.gunzipSync + writeFile) computes the month in UTC, downloads the gz, writes the mmdb; `tauri.conf.json` resources adds `"resources/geoip/": "geoip/"`.

### 8. Own fixes (A10) — exact spots

- `engine_torrent::download`: on Err from `resolve_metadata`, clear `fetching_metadata` before returning; check `RECONFIGURING`.
- `trackers_of`: parse announce list from metadata bytes (`handle.with_metadata(|m| m.torrent_bytes)` + `librqbit::torrent_from_bytes(...).iter_announce()`), flatten/dedupe; fall back to live trackers if metadata is unavailable. `details` and `download` use it, so paused/initializing torrents show trackers.
- New `has_scheme(url, scheme)` in torrent_map (case-insensitive; scheme includes `://` or `magnet:`), used by `is_torrent_link`, `requested_torrent_hash`, the magnet/http branch of `resolve_metadata`, `request`'s local-file branch and `update_job_url`'s validation; `magnet_param`/`magnet_hash` strip `urn:btih:` case-insensitively.
- `torrent_proxy` validates host/port and returns `Err("The SOCKS proxy URL is not valid — use socks5://host:port.")` for a bad socks URL; SettingsView validates the proxy draft before saving (URL parse, allowed protocols; HTTP(S) is allowed for web downloads and only noted for torrents).
- `set_settings`: compare `before`/`after`; stop current seeds only on a false→true `stopSeedingAfterDownload` change; spawn `sync_settings` only when `torrent_sync_needed`.
- Torrents panel placeholder → `socks5://127.0.0.1:1080`; proxy note wording updated for live changes; Settings proxy description updated.
- `SettingsView` inputs for the new fields and proxy keep drafts and save on blur/Enter.

### 9. Tests, docs, dependency pin (D)

- Cargo.toml: `librqbit = { version = "=9.1.0", default-features = false, features = ["default-tls"] }`, `maxminddb = "0.34"`; `Cargo.lock` updated accordingly.
- `app/docs/torrent-engine.md`: why librqbit 9.1.0; how the engine boundary is laid out (`engine_torrent.rs`, `torrent_map.rs`, `geoip.rs`); the C limits table with the "use libtorrent if you need these" note; GeoIP source, license, attribution and refresh; upgrade checklist (bump exact version → `cargo update -p librqbit --precise`/Cargo.toml → `cargo check --locked --all-targets`, `cargo test --locked`, `npm run build`, `npx tauri build`, manual smoke of a magnet + a seeded restart; check the persistence folder/API changes).
- CI: no workflow edit expected; the three-OS `check.yml` already runs build + check + test; the installer build stays local.

## Tests and verification

### Unit tests (TDD; pure functions and data)

- Settings: the six new fields' defaults, camelCase in JSON, old `settings.json` loads with defaults, clamping/trimming in `set`.
- `seed_limit_reached`: ratio over/under/0, time over/under/0, both set, `seed_override` handled by the caller test (`seed_limit_reached` ignores override; the poller stop decision uses it).
- `restore_plan`: keep-seeding (Done+seeding, switch off, under limits, or `seed_override` true); stop seeding (switch on; ratio or time limit already reached without override; Done not seeding); pause (Paused job); delete (no job; Cancelled; Error; queued/starting; old aria2 gid not in the restored list); matched by `gid` case-insensitively; returns only hashes that are restored.
- `apply_stats`/`apply_seed_stats` with `uploaded_base`: uploaded total and ratio use base + live bytes; a new handle after restart/reload does not reset the share ratio; old jobs with no base load as 0.
- `torrent_sync_needed`: each relevant field (proxy, UPnP, blocklist URL, download/upload kbps) true when changed; unrelated fields (seed limits, seeding switch, max concurrent, download dir…) false.
- `has_scheme`: `magnet:`, `MAGNET:`, `https://`, `HTTPS://`, non-matches.
- `torrent_proxy`: socks5/socks5h valid with host:port, with user:pass; malformed socks → Err; http/https/garbage/empty → Ok(None); whitespace trimmed.
- `with_trackers`: valid fixture with announce-list → parse with librqbit parser: same `info_hash`, announce list equals input (order, dedupe); no announce-list → creates it; empty list → fields removed; edited top-level keys keep everything else (parse and compare info bytes); duplicate/invalid input lines handled by the command validation (test the validation helper separately); invalid bencode → Err.
- Torrent file mapping: `(index, name, len)` keeps original indices with padding skipped; `details_from` marks `selected` from `only_files` (None = all; Some([0,2]) selects indices 0 and 2); `apply_stats`/seed tests keep passing with the new shapes.
- TorrentInfo/Job serde: new fields camelCase and defaults; old jobs.json loads.
- GeoIP: bundled DB lookup for `8.8.8.8` → 2-letter code (US), loopback/private → "", missing file → "", bad IP → "".
- Queue: a pure `cap_allows(running, max, force)` or `start` decision helper test (max 0 = unlimited; cap full + force = allowed; cap full + no force = queued).
- Tracker URL validation helper: http/https/udp accepted; junk rejected; trimming/dedupe/order.
- Existing 36 tests keep passing (adjust `details_from`/`apply_stats` call sites).

### Manual checks (fresh copy with `STREAMPULSE_PIPE`; the agent cannot click the GUI)

1. Seeding limits: set ratio 0.05 on a seeding torrent → stops at ~limit, phase Saved, uploads zero; Start seeding → checks the files then seeds past the limit; Stop seeding → stops; seed-time limit works; both limits survive a restart (and a manual Start seeding is kept on restart); the Stop-seeding switch still wins at startup.
2. Stop/Start seeding buttons; Settings switch on stops current seeds; manual Start works while the switch is on; restart with the switch on stops it.
3. Fastresume: quit at ~20% of a large torrent → restart shows Paused → Resume continues without a full recheck; a seeding torrent resumes seeding after restart without rechecking; switch-on and limits are honoured at startup; paused jobs stay paused; no duplicate session entries.
4. Proxy: change from empty to a valid socks5:// URL while a torrent runs → it pauses/resumes through the new proxy without restarting Spool (and a seeding torrent keeps seeding after the rebuild); HTTP proxy → torrents direct, note says so; invalid socks URL rejected in the UI.
5. UPnP: switch on → routers/UPnP log or forwarded port appears; off → stops after the rebuild.
6. Blocklist: valid URL applies after rebuild; unreachable URL leaves torrents working and shows the warning note; allowlist not shown.
7. Torrent speed limits: low limit caps speed live; 0 removes the cap.
8. Force start: with max concurrent 1 and two downloads, Start now on the waiting one runs it.
9. Per-file selection: uncheck a file in a multi-file torrent → it stops progressing; check it again → resumes; selection survives pause/resume/restart; checkboxes disabled when Done.
10. GeoIP: peers show country codes offline; removing the mmdb only empties the codes; attribution shown.
11. Recheck: corrupt a piece of a paused torrent → Recheck → Checking → Paused; Resume repairs it. Done+seeding → Checking → Seeding.
12. Reannounce: Done+seeding → peers refresh and trackers are re-announced without a recheck; phase stays Seeding.
13. Edit trackers: edit on a paused/stopped torrent → save; info hash unchanged; trackers list updates; Retry/no-handle path uses the new list; invalid URLs show the inline error; running torrents say "Pause first."
14. Own fixes: paused torrent shows trackers; Pause/Cancel during magnet resolution clears "Fetching metadata"; `HTTPS://` .torrent links work; bad proxy URL rejected; stop-seeding not called on every keystroke; placeholder socks5.
15. Regression: pause/resume/cancel/remove, duplicate focus, seeds restore, multi-file folders, hooks/checksum/MotW as before.

### Build checks

- `cargo test --locked`, `cargo check --locked --all-targets` (no warnings), `npm run build`, `node scripts/check-version.mjs` (four `ok 1.0.6`), `npx tauri build` → `Spool_1.0.6_x64-setup.exe` (size will grow from 11.36 MiB with the GeoIP DB). No install/commit without the user's go-ahead.
- CI: existing `check.yml` (Windows, macOS, Ubuntu 22.04) must pass once pushed; the GeoIP resource file must be committed with the rest.

## Build order (suggested plan split)

This is one feature set but three shippable chunks, each ending green and installable. Plans will be written per chunk (in this order) unless the user prefers one large plan:

1. **Engine session and network** — the four session/rate settings fields (`torrent_download_limit_kbps`, `torrent_upload_limit_kbps`, `torrent_upnp`, `torrent_blocklist_url`) + the Torrents Settings panel, `torrent_proxy`/`has_scheme`/session-plan/`torrent_sync_needed` helpers, fastresume + `restore_plan` (seeding/paused/switch arms) + `startup`, reconfigure/proxy/UPnP/blocklist, rate limits, the A10 engine fixes (fetching flag, paused trackers), the exact librqbit pin + docs/tests. Produces live-applied network settings and no-recheck restarts. The seed-limit settings rows and the restore plan's limit/override arms come with Plan 2, so no visible setting is inert.
2. **Seeding and queue controls** — seed ratio/time settings fields + their Torrents panel rows, `seed_limit_reached` + the limit/override arms of `restore_plan`, `seed_time_ms`/`seed_override` fields, cumulative `uploaded_base`, Stop/Start seeding buttons, stopping/starting helpers, force start, seeding switch transition. Produces A1/A2/A5-adjacent UI.
3. **Torrent panel tools** — GeoIP DB + `geoip.rs` + country codes (plus the GeoIP section in `docs/torrent-engine.md` and the attribution line in Settings), per-file selection (types, command, checkboxes), reload helper + Recheck/Reannounce, tracker rewrite + editor, placeholder. Produces A4/A5/B1–B3.

## What is left to the builder

- Exact bencode scanner shape and key ordering in `with_trackers`; confirm `librqbit::torrent_from_bytes` parses the rebuilt torrent on the test fixture.
- Exact watcher timing and phase strings for reloads ("Checking…"), and button labels; whether the Torrents row says anything after a limit stop.
- Wording of the Settings Torrents panel copy, proxy note and blocklist warning; where the DB-IP attribution line sits.
- Whether the restore plan deletes or pauses a Done-not-seeding stale handle (the design says delete), and how long the sync waits for paused downloads before proceeding.
- How `stop_seeding`/`start_seeding` surface errors (panel note vs ignored) and whether the recheck/reannounce buttons stay visible on Error/Cancelled jobs.
- GeoIP refresh cadence (manual script vs a reminder) and the DB file's size impact on the installer.
- Split/order of the plans if the user prefers one plan.
