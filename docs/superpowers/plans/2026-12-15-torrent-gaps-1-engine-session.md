# Torrent gaps 1: engine session and network — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the torrent engine's session settings (SOCKS proxy, UPnP, blocklist, speed limits) apply without restarting Spool, keep paused/seeding torrents from rechecking after a restart (fastresume), fix the engine-session minors, and pin librqbit — the Plan 1 chunk of the approved A/B/D design.

**Architecture:** One process-wide librqbit `Session` built from a pure `SessionPlan` derived from `Settings`; a pure `restore_plan` reconciles librqbit's JSON session persistence (fastresume) against `jobs.json` right after session creation; `set_settings` spawns `engine_torrent::sync_settings()`, which takes a process-wide async lock, applies rate limits live and rebuilds the session when the session options changed. The engine stays behind `engine_torrent.rs` + `torrent_map.rs`.

**Tech Stack:** Tauri 2, Rust (edition 2021), librqbit 9.1.0 (JSON persistence + fastresume, `Session::stop`, `session.ratelimits`, `SessionOptions.blocklist_url`), React + TypeScript for the Settings panel.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-gaps-design.md`. This plan implements Plan 1 of its three-chunk build order. **Plan split note:** the two seed-limit settings (`seedRatioLimit`, `seedTimeLimitMinutes`), their Settings rows, the `seed_time_ms`/`seed_override` job fields and the limit/override arms of `restore_plan` move to Plan 2 (seeding controls) so that no visible setting is inert; GeoIP data/attribution and the B workarounds are Plan 3 (panel tools).

## Global Constraints

- Keep librqbit 9.1.0, unforked; no group-C features; no libtorrent. No new crates in this plan (the only new crate, `maxminddb`, is Plan 3).
- `rust-version = "1.85"` (already set), Rust 1.95 locally; Windows is the main target, CI checks Windows, macOS and Ubuntu 22.04 (`.github/workflows/check.yml`).
- `settings.json`/`jobs.json` from 1.0.6 and earlier must keep loading: new fields use `#[serde(default)]` (struct-level `#[serde(rename_all = "camelCase", default)]`) and default values.
- The 300 ms jobs broadcast stays small: `Job.torrent` carries only small fields; files/peers stay on `torrent_details`.
- No secrets or keys in the repo, logs or handoff; no telemetry.
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Every commit step below is deferred; completion is recorded in the SDD ledger with test evidence (the engine-swap plan did the same).
- App version stays **1.0.6**; `node scripts/check-version.mjs` must keep printing four `ok 1.0.6` lines.
- No visual redesign: use the existing `setrow`, `input`, `Switch`, `btn`, `head` styles and Spool's copy voice.
- All paths below are relative to the `app/` repo (`G:\idman\app`); run Rust commands in `src-tauri/`, frontend commands in `app/`.

## Review Focus

1. A restart with paused, seeding and interrupted-at-close torrents (librqbit persistence store present, `jobs.json` as the truth): every job ends in the state `jobs.json` says (paused stays paused, a seeding job keeps seeding unless the switch is on, nothing else stays in the session), and a paused/seeding torrent's Resume/seed does not do a full recheck. Pinned by Task 3's `restore_plan_*` tests and Task 4's `reconcile_restored` wiring plus manual check 1.
2. Changing proxy, UPnP or blocklist while a torrent downloads and a torrent seeds: the download pauses and resumes through the new session, the seed keeps seeding, no duplicate session entries and no half-paused job. Pinned by Task 3's `session_option_comparison_ignores_rate_limits` and Task 5's `running_torrent_jobs_are_the_ones_a_rebuild_pauses`, plus manual check 2 (the async flow has no session-free seam).
3. A malformed `socks5://` URL and an unreachable blocklist URL: a bad SOCKS URL is rejected before saving (UI) and never silently turns into a direct connection; a blocklist that cannot load leaves torrents working and shows the reason in Settings. Pinned by Task 2's `torrent_proxy_takes_only_a_well_formed_socks5_url`, Task 3's `session_plan_rejects_a_broken_socks_proxy` and manual check 4.
4. Typing in the Proxy/blocklist/limit fields before committing: no session rebuild or seed stop happens per keystroke; only a valid committed value applies, and numbers clamp. Pinned by Task 1's `torrent_sync_needed_covers_session_and_rate_settings` and `torrent_session_settings_clamp_and_trim`, Task 5's `sync_settings`/`set_settings` spawn, and manual check 5.
5. An old aria2-era paused torrent or a torrent whose persistance store is missing/corrupt: Resume still works from cache (with a recheck) and unknown restored hashes are deleted without touching a job. Pinned by Task 3's `restore_plan_deletes_unknown_and_unwanted_handles` and manual check 1/8.

---

### Task 1: Settings fields for the torrent session

**Files:**
- Modify: `src-tauri/src/settings.rs`

**Interfaces:**
- Consumes: nothing.
- Produces: `Settings` fields `torrent_download_limit_kbps: u32`, `torrent_upload_limit_kbps: u32`, `torrent_upnp: bool`, `torrent_blocklist_url: String` (JSON: `torrentDownloadLimitKbps`, `torrentUploadLimitKbps`, `torrentUpnp`, `torrentBlocklistUrl`; defaults 0, 0, false, ""); `pub(crate) fn torrent_sync_needed(old: &Settings, new: &Settings) -> bool`; private `Settings::sanitize_torrent_fields(self) -> Settings` called from `SettingsStore::set`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/settings.rs`, change the test module import to `use super::{torrent_sync_needed, Settings};` and add these tests at the end of `mod tests`:

```rust
    #[test]
    fn torrent_session_settings_default_and_load() {
        let d = Settings::default();
        assert_eq!((d.torrent_download_limit_kbps, d.torrent_upload_limit_kbps), (0, 0));
        assert!(!d.torrent_upnp);
        assert_eq!(d.torrent_blocklist_url, "");
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!(old.torrent_download_limit_kbps, 0);
        assert!(!old.torrent_upnp);
        assert_eq!(old.torrent_blocklist_url, "");
        let on: Settings = serde_json::from_str(
            r#"{"torrentUpnp":true,"torrentBlocklistUrl":"https://b.test/list.gz","torrentDownloadLimitKbps":512}"#,
        )
        .unwrap();
        assert!(on.torrent_upnp);
        assert_eq!(on.torrent_blocklist_url, "https://b.test/list.gz");
        assert_eq!(on.torrent_download_limit_kbps, 512);
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["torrentDownloadLimitKbps"], 0);
        assert_eq!(v["torrentUploadLimitKbps"], 0);
        assert_eq!(v["torrentUpnp"], false);
        assert_eq!(v["torrentBlocklistUrl"], "");
    }

    #[test]
    fn torrent_session_settings_clamp_and_trim() {
        let s = Settings {
            torrent_download_limit_kbps: 5_000_000,
            torrent_upload_limit_kbps: 2_000_000,
            torrent_blocklist_url: "  https://b.test/list.gz  ".into(),
            ..Default::default()
        }
        .sanitize_torrent_fields();
        assert_eq!(s.torrent_download_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_upload_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_blocklist_url, "https://b.test/list.gz");
    }

    #[test]
    fn torrent_sync_needed_covers_session_and_rate_settings() {
        let base = Settings::default();
        let mut s = base.clone();
        s.proxy = "socks5://127.0.0.1:9050".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upnp = true;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_blocklist_url = "https://b.test/list.gz".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_download_limit_kbps = 300;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upload_limit_kbps = 100;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.stop_seeding_after_download = true;
        s.max_concurrent = 2;
        s.download_dir = "C:/dl".into();
        assert!(!torrent_sync_needed(&base, &s));
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked settings`
Expected: FAIL to compile — `no field torrent_download_limit_kbps`, `no method sanitize_torrent_fields`, `cannot find function torrent_sync_needed`.

- [ ] **Step 3: Implement the fields, clamping and sync predicate**

In `src-tauri/src/settings.rs`, add after `stop_seeding_after_download`:

```rust
    /// Torrent download limit in KB/s (0 = unlimited).
    pub torrent_download_limit_kbps: u32,
    /// Torrent upload limit in KB/s (0 = unlimited).
    pub torrent_upload_limit_kbps: u32,
    /// Forward the torrent listen port with UPnP (applies to new sessions).
    pub torrent_upnp: bool,
    /// HTTP(S) URL of an IP blocklist for torrent peers (empty = none).
    pub torrent_blocklist_url: String,
```

In `Settings::default()` add `torrent_download_limit_kbps: 0, torrent_upload_limit_kbps: 0, torrent_upnp: false, torrent_blocklist_url: String::new(),` after `stop_seeding_after_download: false,`.

Add an `impl Settings` block above `SettingsStore`:

```rust
impl Settings {
    /// Trim and clamp the torrent session fields; called by `SettingsStore::set`.
    fn sanitize_torrent_fields(mut self) -> Settings {
        self.torrent_download_limit_kbps = self.torrent_download_limit_kbps.min(1_000_000);
        self.torrent_upload_limit_kbps = self.torrent_upload_limit_kbps.min(1_000_000);
        self.torrent_blocklist_url = self.torrent_blocklist_url.trim().to_string();
        self
    }
}
```

At the top of `SettingsStore::set(&self, mut next: Settings)` insert `let mut next = next.sanitize_torrent_fields();` (replacing the `mut` in the parameter list with the binding).

Add before `#[cfg(test)] mod tests`:

```rust
/// True when a settings change needs the torrent engine to re-read something (session options
/// or live speed limits). Other settings are read where they are used.
pub(crate) fn torrent_sync_needed(old: &Settings, new: &Settings) -> bool {
    old.proxy != new.proxy
        || old.torrent_upnp != new.torrent_upnp
        || old.torrent_blocklist_url != new.torrent_blocklist_url
        || old.torrent_download_limit_kbps != new.torrent_download_limit_kbps
        || old.torrent_upload_limit_kbps != new.torrent_upload_limit_kbps
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked`
Expected: all tests pass (0 failed).

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/settings.rs
git commit -m "feat: add torrent session settings for UPnP, blocklist and rate limits"
```

---

### Task 2: URL schemes and SOCKS proxy validation

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`, `src-tauri/src/core.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/engine_torrent.rs`

**Interfaces:**
- Consumes: nothing.
- Produces: `pub(crate) fn torrent_map::has_scheme(url: &str, scheme: &str) -> bool` (ASCII case-insensitive prefix check; `scheme` includes its `:`/`://`); `pub(crate) fn torrent_map::torrent_proxy(proxy: &str) -> Result<Option<String>, String>` (returns `Err("The SOCKS proxy URL is not valid — use socks5://host:port.")` for a malformed socks URL).

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/torrent_map.rs`, replace the existing `torrent_proxy_accepts_only_socks` test with:

```rust
    #[test]
    fn torrent_proxy_takes_only_a_well_formed_socks5_url() {
        assert_eq!(torrent_proxy("socks5://127.0.0.1:1080"), Ok(Some("socks5://127.0.0.1:1080".into())));
        assert_eq!(torrent_proxy("  SOCKS5H://proxy:9050 "), Ok(Some("SOCKS5H://proxy:9050".into())));
        assert_eq!(torrent_proxy("socks5://user:pass@127.0.0.1:9050"), Ok(Some("socks5://user:pass@127.0.0.1:9050".into())));
        assert_eq!(torrent_proxy(""), Ok(None));
        assert_eq!(torrent_proxy("http://127.0.0.1:8080"), Ok(None));
        assert_eq!(torrent_proxy("https://proxy:3128"), Ok(None));
        assert_eq!(torrent_proxy("127.0.0.1:1080"), Ok(None));
        assert!(torrent_proxy("socks5://127.0.0.1").is_err());
        assert!(torrent_proxy("socks5://:9050").is_err());
        assert!(torrent_proxy("socks5://127.0.0.1:notaport").is_err());
        assert!(torrent_proxy("socks5h://host:0").is_err());
    }

    #[test]
    fn schemes_are_matched_without_case() {
        assert!(has_scheme("magnet:?xt=urn:btih:abc", "magnet:"));
        assert!(has_scheme("MAGNET:?xt=urn:btih:abc", "magnet:"));
        assert!(has_scheme("HTTPS://example.com/a.torrent", "https://"));
        assert!(has_scheme("http://example.com", "http://"));
        assert!(!has_scheme("https://example.com", "http://"));
        assert!(!has_scheme("", "magnet:"));
        assert!(!has_scheme("mag", "magnet:"));
    }
```

In `src-tauri/src/core.rs`, change the test import line to include `is_torrent_link`:

```rust
    use super::{is_torrent_link, is_youtube_video, magnet_hash, magnet_name, requested_torrent_hash, route_to, stored_paths};
```

and add:

```rust
    #[test]
    fn uppercase_schemes_still_work() {
        assert!(is_torrent_link("MAGNET:?xt=urn:btih:abc"));
        assert!(is_torrent_link("HTTPS://example.com/A.TORRENT"));
        assert_eq!(magnet_hash("MAGNET:?xt=urn:BTIH:ABC").as_deref(), Some("abc"));
        assert_eq!(requested_torrent_hash("HTTPS://example.com/a.torrent"), None);
        assert_eq!(requested_torrent_hash("HTTP://example.com/a.torrent"), None);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked torrent_map`
Expected: FAIL to compile — `cannot find function has_scheme`; the old `torrent_proxy` returns `Option`, so the new assertions do not type-check.

- [ ] **Step 3: Implement the helpers and fix the call sites**

In `src-tauri/src/torrent_map.rs`, replace `torrent_proxy` with:

```rust
/// SOCKS URL for librqbit, or None when torrents connect directly. HTTP(S) proxies are for web
/// downloads; a malformed socks URL is an error so torrents never silently go direct.
pub(crate) fn torrent_proxy(proxy: &str) -> Result<Option<String>, String> {
    let p = proxy.trim();
    if p.is_empty() {
        return Ok(None);
    }
    let lower = p.to_ascii_lowercase();
    if lower.starts_with("socks5://") || lower.starts_with("socks5h://") {
        let rest = p.split_once("://").map(|(_, r)| r).unwrap_or("");
        let host_port = rest.split('/').next().unwrap_or("");
        let host_port = host_port.rsplit('@').next().unwrap_or(host_port);
        let Some((host, port)) = host_port.rsplit_once(':') else { return Err(bad_socks()) };
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let Ok(port) = port.parse::<u16>() else { return Err(bad_socks()) };
        if host.is_empty() || host.chars().any(char::is_whitespace) || port == 0 {
            return Err(bad_socks());
        }
        return Ok(Some(p.to_string()));
    }
    Ok(None)
}

fn bad_socks() -> String {
    "The SOCKS proxy URL is not valid — use socks5://host:port.".to_string()
}

/// True when the URL starts with `scheme` (which includes its `:` or `://`), ignoring ASCII case.
pub(crate) fn has_scheme(url: &str, scheme: &str) -> bool {
    url.as_bytes().get(..scheme.len()).map(|p| p.eq_ignore_ascii_case(scheme.as_bytes())).unwrap_or(false)
}
```

In `src-tauri/src/core.rs`:
- `is_torrent_link`: replace the `url.starts_with("magnet:")` test with `crate::torrent_map::has_scheme(url, "magnet:")`.
- `magnet_hash`: extract the hash case-insensitively:

```rust
fn magnet_hash(url: &str) -> Option<String> {
    magnet_param(url, "xt").and_then(|v| {
        let v = v.trim();
        if crate::torrent_map::has_scheme(v, "urn:btih:") { Some(v[9..].to_lowercase()) } else { None }
    })
}
```

- `requested_torrent_hash`: replace the `url.starts_with("http://") || url.starts_with("https://") || url.starts_with("magnet:")` check with `has_scheme(url, "http://") || has_scheme(url, "https://") || has_scheme(url, "magnet:")`.
- `request`: replace the early non-torrent check with `if !is_torrent && !crate::torrent_map::has_scheme(&req.url, "http://") && !crate::torrent_map::has_scheme(&req.url, "https://") { return Err("That is not a web address.".into()); }`.

In `src-tauri/src/lib.rs` (`update_job_url`): replace `!url.starts_with("http://") && !url.starts_with("https://")` with `!crate::torrent_map::has_scheme(&url, "http://") && !crate::torrent_map::has_scheme(&url, "https://")`.

In `src-tauri/src/engine_torrent.rs`:
- `resolve_metadata`: replace the three `starts_with` tests with `torrent_map::has_scheme(&run.url, "magnet:") || torrent_map::has_scheme(&run.url, "http://") || torrent_map::has_scheme(&run.url, "https://")`.
- `ensure_engine` (still the old body until Task 4): change the proxy lines to

```rust
    let proxy = crate::core::core().settings.get().proxy;
    let proxy = torrent_map::torrent_proxy(&proxy).map_err(anyhow::Error::msg)?;
    ...
        connect: proxy.map(|url| ConnectionOptions { proxy_url: Some(url), ..Default::default() }),
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed); check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/core.rs src-tauri/src/lib.rs src-tauri/src/engine_torrent.rs
git commit -m "fix: match URL schemes without case and validate the SOCKS proxy"
```

---

### Task 3: Session plan and restore plan (pure helpers)

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`

**Interfaces:**
- Consumes: `Settings` fields (Task 1), `torrent_proxy` (Task 2).
- Produces: `pub(crate) struct SessionPlan { proxy: Option<String>, upnp: bool, blocklist_url: Option<String>, download_bps: Option<u32>, upload_bps: Option<u32> }` (`Clone, Debug, PartialEq`); `pub(crate) fn torrent_session_plan(settings: &Settings) -> Result<SessionPlan, String>`; `pub(crate) fn same_session_options(a: &SessionPlan, b: &SessionPlan) -> bool`; `pub(crate) enum RestoreAction { KeepSeeding(String), Pause(String), StopSeeding(String), Delete }` (`Clone, Debug, PartialEq`); `pub(crate) fn restore_plan(jobs: &[Job], restored_hashes: &[String], settings: &Settings) -> Vec<(String, RestoreAction)>`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/torrent_map.rs`, add `use crate::settings::Settings;` to the module imports, and add these tests to `mod tests`:

```rust
    fn torrent_job(id: &str, hash: &str, status: Status, seeding: bool) -> Job {
        let mut job = Job::default();
        job.id = id.into();
        job.engine = "torrent".into();
        job.status = status;
        job.torrent.gid = hash.into();
        job.torrent.info_hash = hash.into();
        job.torrent.seeding = seeding;
        job
    }

    #[test]
    fn session_plan_reads_the_torrent_settings() {
        let settings = Settings {
            proxy: " socks5h://127.0.0.1:9050 ".into(),
            torrent_upnp: true,
            torrent_blocklist_url: " https://b.test/block.gz ".into(),
            torrent_download_limit_kbps: 300,
            torrent_upload_limit_kbps: 0,
            ..Default::default()
        };
        let plan = torrent_session_plan(&settings).unwrap();
        assert_eq!(plan.proxy.as_deref(), Some("socks5h://127.0.0.1:9050"));
        assert!(plan.upnp);
        assert_eq!(plan.blocklist_url.as_deref(), Some("https://b.test/block.gz"));
        assert_eq!(plan.download_bps, Some(300 * 1024));
        assert_eq!(plan.upload_bps, None);
        let empty = torrent_session_plan(&Settings::default()).unwrap();
        assert_eq!(empty.proxy, None);
        assert!(!empty.upnp);
        assert_eq!(empty.blocklist_url, None);
    }

    #[test]
    fn session_plan_rejects_a_broken_socks_proxy() {
        let settings = Settings { proxy: "socks5://127.0.0.1".into(), ..Default::default() };
        assert!(torrent_session_plan(&settings).is_err());
    }

    #[test]
    fn session_option_comparison_ignores_rate_limits() {
        let a = SessionPlan { proxy: Some("socks5://p:1".into()), upnp: false, blocklist_url: None, download_bps: None, upload_bps: None };
        let mut b = a.clone();
        b.download_bps = Some(1024);
        assert!(same_session_options(&a, &b));
        b.upnp = true;
        assert!(!same_session_options(&a, &b));
        let mut c = a.clone();
        c.proxy = None;
        assert!(!same_session_options(&a, &c));
        let mut d = a.clone();
        d.blocklist_url = Some("https://b.test/l".into());
        assert!(!same_session_options(&a, &d));
    }

    #[test]
    fn restore_plan_keeps_seeding_and_pauses_paused_jobs() {
        let settings = Settings::default();
        let jobs = vec![
            torrent_job("seed", "aa11", Status::Done, true),
            torrent_job("paused", "bb22", Status::Paused, false),
        ];
        let expected = vec![
            ("aa11".to_string(), RestoreAction::KeepSeeding("seed".into())),
            ("bb22".to_string(), RestoreAction::Pause("paused".into())),
        ];
        assert_eq!(restore_plan(&jobs, &["AA11".into(), "bb22".into()], &settings), expected);
    }

    #[test]
    fn restore_plan_stops_seeds_when_the_switch_is_on() {
        let settings = Settings { stop_seeding_after_download: true, ..Default::default() };
        let jobs = vec![torrent_job("seed", "aa11", Status::Done, true)];
        assert_eq!(restore_plan(&jobs, &["aa11".into()], &settings), vec![
            ("aa11".to_string(), RestoreAction::StopSeeding("seed".into())),
        ]);
    }

    #[test]
    fn restore_plan_deletes_unknown_and_unwanted_handles() {
        let settings = Settings::default();
        let jobs = vec![
            torrent_job("saved", "cc33", Status::Done, false),
            torrent_job("failed", "dd44", Status::Error, false),
            torrent_job("cancelled", "ee55", Status::Cancelled, false),
        ];
        let restored = ["cc33", "dd44", "ee55", "ff66", "cc33"];
        let restored: Vec<String> = restored.iter().map(|s| s.to_string()).collect();
        let expected = vec![
            ("cc33".to_string(), RestoreAction::Delete),
            ("dd44".to_string(), RestoreAction::Delete),
            ("ee55".to_string(), RestoreAction::Delete),
            ("ff66".to_string(), RestoreAction::Delete),
        ];
        assert_eq!(restore_plan(&jobs, &restored, &settings), expected);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked torrent_map`
Expected: FAIL to compile — `cannot find struct SessionPlan`, `cannot find function torrent_session_plan`, `cannot find function restore_plan`, etc.

- [ ] **Step 3: Implement the planning types and functions**

Add to `src-tauri/src/torrent_map.rs` (above `#[cfg(test)] mod tests`):

```rust
/// Everything the librqbit `SessionOptions` get from `Settings` (no librqbit types here).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SessionPlan {
    pub proxy: Option<String>,
    pub upnp: bool,
    pub blocklist_url: Option<String>,
    pub download_bps: Option<u32>,
    pub upload_bps: Option<u32>,
}

pub(crate) fn torrent_session_plan(settings: &Settings) -> Result<SessionPlan, String> {
    let proxy = torrent_proxy(&settings.proxy)?;
    let blocklist = settings.torrent_blocklist_url.trim();
    Ok(SessionPlan {
        proxy,
        upnp: settings.torrent_upnp,
        blocklist_url: if blocklist.is_empty() { None } else { Some(blocklist.to_string()) },
        download_bps: kbps_to_bps(settings.torrent_download_limit_kbps),
        upload_bps: kbps_to_bps(settings.torrent_upload_limit_kbps),
    })
}

fn kbps_to_bps(kbps: u32) -> Option<u32> {
    if kbps == 0 { None } else { Some(kbps.saturating_mul(1024)) }
}

/// Session options that require rebuilding the session (rate limits are applied live).
pub(crate) fn same_session_options(a: &SessionPlan, b: &SessionPlan) -> bool {
    a.proxy == b.proxy && a.upnp == b.upnp && a.blocklist_url == b.blocklist_url
}

/// What to do with a handle restored by librqbit's persistent session.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum RestoreAction {
    KeepSeeding(String),
    Pause(String),
    StopSeeding(String),
    Delete,
}

/// Decide per restored info hash against `jobs.json` (the source of truth). Returns lower-case
/// hash → action, in restored order, duplicates dropped. Unknown/removed/cancelled/error/waiting
/// handles are deleted; finished seeds stay seeding unless the switch is on; paused jobs get a
/// paused handle that Resume reuses. (Plan 2 adds the seed-limit and override arms.)
pub(crate) fn restore_plan(jobs: &[Job], restored_hashes: &[String], settings: &Settings) -> Vec<(String, RestoreAction)> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in restored_hashes {
        let hash = raw.trim().to_ascii_lowercase();
        if hash.is_empty() || !seen.insert(hash.clone()) {
            continue;
        }
        let job = jobs.iter().find(|j| {
            j.engine == "torrent" && !j.torrent.gid.is_empty() && j.torrent.gid.eq_ignore_ascii_case(&hash) && j.status != Status::Cancelled
        });
        let action = match job {
            None => RestoreAction::Delete,
            Some(j) => match j.status {
                Status::Done if j.torrent.seeding && !settings.stop_seeding_after_download => RestoreAction::KeepSeeding(j.id.clone()),
                Status::Done if j.torrent.seeding => RestoreAction::StopSeeding(j.id.clone()),
                Status::Done => RestoreAction::Delete,
                Status::Paused => RestoreAction::Pause(j.id.clone()),
                _ => RestoreAction::Delete,
            },
        };
        out.push((hash, action));
    }
    out
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked`
Expected: all tests pass (0 failed).

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs
git commit -m "feat: plan torrent session options and restored-session reconciliation"
```

---

### Task 4: Fastresume session, startup restore, paused trackers and metadata fixes

**Files:**
- Modify: `src-tauri/src/engine_torrent.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: Tasks 1–3 (`torrent_session_plan`, `SessionPlan`, `restore_plan`, `RestoreAction`, `same_session_options`, `torrent_proxy`, `has_scheme`).
- Produces: `pub async fn startup(jobs: Arc<JobManager>, settings: &Settings)` (replaces `resume_seeding`; lib.rs setup calls it); `pub struct EngineStatus { pub blocklist_error: String }` (`Serialize`, camelCase) + `pub async fn engine_status() -> EngineStatus`; lib.rs command `torrent_engine_status`; internal `session_options(&SessionPlan, Option<&str>, &Path) -> SessionOptions`, `reconcile_restored(&Arc<Engine>, &Settings).await`, `trackers_from_bytes`, `ensure_running`.

- [ ] **Step 1: Write the failing tracker test**

In `src-tauri/src/engine_torrent.rs`, add to `mod tests`:

```rust
    #[test]
    fn trackers_come_from_the_metadata_announce_list() {
        let list: &[u8] = b"d8:announce15:http://a.test/A13:announce-listll15:http://a.test/Ael14:udp://b.test/Bee4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        assert_eq!(trackers_from_bytes(list), vec!["http://a.test/A".to_string(), "udp://b.test/B".to_string()]);
        let single: &[u8] = b"d8:announce15:http://a.test/A4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        assert_eq!(trackers_from_bytes(single), vec!["http://a.test/A".to_string()]);
        assert!(trackers_from_bytes(b"not bencode").is_empty());
    }
```

- [ ] **Step 2: Run it to verify it fails**

Run in `src-tauri/`: `cargo test --locked trackers_come`
Expected: FAIL to compile — `cannot find function trackers_from_bytes`.

- [ ] **Step 3: Implement metadata trackers and use them for details and the job**

Add to `src-tauri/src/engine_torrent.rs`:

```rust
/// Flattened, de-duplicated tracker list from the `.torrent` metadata (announce-list wins over
/// announce, exactly as librqbit's iterator does). Empty on bad bytes.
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
```

Replace `trackers_of` so metadata is the primary source (works while paused/initializing) with the live set only as a fallback:

```rust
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run in `src-tauri/`: `cargo test --locked trackers_come`
Expected: PASS.

- [ ] **Step 5: Build the session from the plan, enable persistence/fastresume, and reconcile**

In `src-tauri/src/engine_torrent.rs`:

1. Imports: add `SessionPersistenceConfig` to the `librqbit` import list; add `use librqbit::limits::LimitsConfig;`; add `use std::num::NonZeroU32;`; add `use crate::util::data_dir;`; add `BTreeSet` to the `std::collections` import (for the poller set).
2. Extend `Engine`:

```rust
struct Engine {
    session: Arc<Session>,
    torrents: StdMutex<HashMap<String, Arc<ManagedTorrent>>>,
    plan: torrent_map::SessionPlan,
    blocklist_error: Option<String>,
}
```

Add statics next to `ENGINE`/`CLAIM`/`PENDING_STOPS`:

```rust
/// Job ids with a live seeding poller (one per job).
static POLLERS: StdMutex<BTreeSet<String>> = StdMutex::new(BTreeSet::new());
```

3. Add `EngineStatus` and `engine_status`:

```rust
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// Why the IP blocklist was not applied in the current session, or "".
    pub blocklist_error: String,
}

pub async fn engine_status() -> EngineStatus {
    match existing_engine().await {
        Some(engine) => EngineStatus { blocklist_error: engine.blocklist_error.clone().unwrap_or_default() },
        None => EngineStatus::default(),
    }
}
```

4. Add `session_options`:

```rust
fn session_options(plan: &torrent_map::SessionPlan, blocklist: Option<&str>, persistence_dir: &Path) -> SessionOptions {
    SessionOptions {
        dht: Some(DhtSessionConfig::default()),
        listen: Some(ListenerOptions {
            mode: ListenerMode::TcpAndUtp,
            listen_addr: (Ipv6Addr::UNSPECIFIED, 0).into(),
            enable_upnp_port_forwarding: plan.upnp,
            ..Default::default()
        }),
        connect: plan.proxy.as_ref().map(|url| ConnectionOptions { proxy_url: Some(url.clone()), ..Default::default() }),
        ratelimits: LimitsConfig {
            download_bps: plan.download_bps.and_then(NonZeroU32::new),
            upload_bps: plan.upload_bps.and_then(NonZeroU32::new),
        },
        persistence: Some(SessionPersistenceConfig::Json { folder: Some(persistence_dir.to_path_buf()) }),
        fastresume: true,
        blocklist_url: blocklist.map(|s| s.to_string()),
        ..Default::default()
    }
}
```

5. Rewrite `ensure_engine(default_dir)`: under the slot guard, read `settings = crate::core::core().settings.get()`, `plan = torrent_map::torrent_session_plan(&settings).map_err(anyhow::Error::msg)?`, `persist = data_dir().join("torrents").join("session")`; build the options with `session_options(&plan, plan.blocklist_url.as_deref(), &persist)`; call `Session::new_with_opts(default_dir.to_path_buf(), opts).await`; if that fails **and** `plan.blocklist_url.is_some()`, retry once with `session_options(&plan, None, &persist)` and remember the first error in `blocklist_error`; otherwise return `.context("could not start the torrent engine")`. Construct the `Engine` with the plan/blocklist error, call `reconcile_restored(&engine, &settings).await` (engine as `Arc`), store it in the slot and return it.
6. Add `reconcile_restored(engine: &Arc<Engine>, settings: &Settings)`:
   - `let jobs = crate::core::core().jobs.clone();`
   - `let restored: Vec<String> = engine.session.with_torrents(|it| it.map(|(_, h)| h.info_hash().as_string().to_ascii_lowercase()).collect());`
   - Look the handle up with `librqbit::api::TorrentIdOrHash::parse(&hash).ok().and_then(|id| engine.session.get(id))` for each plan entry (`torrent_map::restore_plan(&jobs.snapshot(), &restored, settings)`):
     - `KeepSeeding(job_id)`: `ensure_running(engine, &handle).await` (a handle librqbit restored paused — e.g. after a rebuild, because `Session::stop` pauses every torrent — must be started again), then insert the handle into `engine.torrents`; `jobs.update(&job_id, |j| { j.torrent.seeding = true; if j.status == Status::Done { j.phase = "Seeding".into(); } })`; `spawn_seeding_poller(engine.clone(), hash.clone(), job_id, jobs.clone())`.
     - `Pause(job_id)`: if the handle's state is `"live"`, `let _ = engine.session.pause(&handle).await;`; insert the handle into `engine.torrents` (the job is already Paused with its phase).
     - `StopSeeding(job_id)`: `delete_from_session(engine, &hash).await;` then `clear_seeding(&jobs, &job_id);`.
     - `Delete`: `delete_from_session(engine, &hash).await;`.
7. Dedupe the seeding poller: in `spawn_seeding_poller(engine, hash, job_id, jobs)` insert `job_id` into `POLLERS` at the top and return early if it was already present; remove it from `POLLERS` when the spawned loop ends.
8. Fix the paused/initializing handle flow in `attach_or_add`: add

```rust
async fn ensure_running(engine: &Engine, handle: &Arc<ManagedTorrent>) -> Result<()> {
    let mut state = state_of(handle);
    if state == "initializing" {
        let _ = handle.wait_until_initialized().await;
        state = state_of(handle);
    }
    if state == "paused" {
        engine.session.unpause(handle).await.context("could not resume the torrent")?;
    }
    Ok(())
}
```

   Use it in `attach_or_add` instead of the current `if state == "live" … if state == "paused" || state == "initializing" { unpause }` branches: if the registry handle is `"live"` return it; if it is `"paused"` or `"initializing"` call `ensure_running(engine, &handle).await?` and return it; otherwise drop it and add. After `add_with`, replace the trailing `if state == "paused" || state == "initializing" { unpause }` with `ensure_running(engine, &handle).await?;` (the error-state delete/re-add logic stays).
9. Replace `resume_seeding` with `startup`:

```rust
pub async fn startup(jobs: Arc<JobManager>, settings: &Settings) {
    // ... body described below ...
}
```

   Behaviour: snapshot the jobs; if no torrent job exists, return. `ensure_engine(Path::new(&first_torrent_job.dir))`; if it fails, `clear_seeding` every Done+seeding torrent job (no false "Seeding" display) and return. Then loop over `jobs.snapshot()` torrent jobs with `status == Done && torrent.seeding`: if `settings.stop_seeding_after_download` → `clear_seeding` and continue; if the hash is already in `engine.torrents` → the restore plan already registered and started its poller → continue; otherwise keep the existing cache-restore body (read `torrent_cache_path(&job.torrent.gid)`, `parse_bytes(&engine.session, &run.dir, bytes)`, folder/`torrent_files_present` check, `attach_or_add(&engine, &run, &resolved)`, update the job with gid/info_hash/name/seeding/trackers/phase "Seeding", spawn the poller with the gid/hash), with the same `clear_seeding`+continue on each failure.
10. In `download`, clear the metadata flag on a resolution failure:

```rust
    let resolved = match resolve_metadata(&engine, run, &gid, &stop).await {
        Ok(r) => r,
        Err(e) => {
            jobs.update(job_id, |j| j.torrent.fetching_metadata = false);
            return Err(e);
        }
    };
```

11. In `src-tauri/src/lib.rs`: change the startup spawn from `engine_torrent::resume_seeding(jobs, &settings).await;` to `engine_torrent::startup(jobs, &settings).await;`; add the command

```rust
#[tauri::command]
async fn torrent_engine_status() -> engine_torrent::EngineStatus {
    engine_torrent::engine_status().await
}
```

   and add `torrent_engine_status` next to `torrent_details` in the `generate_handler!` list.

- [ ] **Step 6: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed); check exit 0 with no warnings. If an import path differs in librqbit (`librqbit::limits::LimitsConfig`), fix it from the compiler error; record a ruling only if an interface changes.

- [ ] **Step 7: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/engine_torrent.rs src-tauri/src/lib.rs
git commit -m "feat: fastresume torrent sessions and reconcile restored torrents with jobs"
```

---

### Task 5: Live reconfiguration and settings sync

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`, `src-tauri/src/engine_torrent.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `torrent_sync_needed` (Task 1), `SessionPlan`/`same_session_options`/`torrent_session_plan` (Task 3), `startup`/`ensure_engine`/poller (Task 4).
- Produces: `pub(crate) fn torrent_map::running_torrent_ids(jobs: &[Job]) -> Vec<String>`; `pub(crate) async fn engine_torrent::sync_settings()`.

- [ ] **Step 1: Write the failing test**

In `src-tauri/src/torrent_map.rs` `mod tests`, add:

```rust
    #[test]
    fn running_torrent_jobs_are_the_ones_a_rebuild_pauses() {
        let mut http = Job::default();
        http.id = "http".into();
        http.engine = "http".into();
        http.status = Status::Downloading;
        let running = torrent_job("t1", "aa11", Status::Downloading, false);
        let paused = torrent_job("t2", "bb22", Status::Paused, false);
        let seeding = torrent_job("t3", "cc33", Status::Done, true);
        assert_eq!(running_torrent_ids(&[running, paused, seeding, http]), vec!["t1".to_string()]);
    }
```

- [ ] **Step 2: Run it to verify it fails**

Run in `src-tauri/`: `cargo test --locked running_torrent_jobs`
Expected: FAIL to compile — `cannot find function running_torrent_ids`.

- [ ] **Step 3: Implement the helper and the sync flow**

In `src-tauri/src/torrent_map.rs`:

```rust
/// The torrent jobs currently running (the ones an engine rebuild pauses first).
pub(crate) fn running_torrent_ids(jobs: &[Job]) -> Vec<String> {
    jobs.iter().filter(|j| j.engine == "torrent" && j.is_running()).map(|j| j.id.clone()).collect()
}
```

Run `cargo test --locked running_torrent_jobs` → PASS.

In `src-tauri/src/engine_torrent.rs`:

1. Add statics: `static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());` and `static RECONFIGURING: AtomicBool = AtomicBool::new(false);` (import `std::sync::atomic::AtomicBool`; `Ordering` is already imported). **Careful:** `LIFECYCLE` is a `tokio::sync::Mutex`, distinct from the existing `ENGINE` slot lock — take `LIFECYCLE` before touching the slot in `sync_settings`, and split `ensure_engine` into:

```rust
async fn ensure_engine(default_dir: &Path) -> Result<Arc<Engine>> {
    let _lifecycle = LIFECYCLE.lock().await;
    ensure_engine_locked(default_dir).await
}

async fn ensure_engine_locked(default_dir: &Path) -> Result<Arc<Engine>> {
    // the Task 4 ensure_engine body, taking the engine slot lock here
}
```

2. Add `sync_settings`, spawned from `set_settings`; it must:
   - take `LIFECYCLE`;
   - read `settings = crate::core::core().settings.get()` and `plan = torrent_session_plan(&settings)`; on error (bad SOCKS URL) return, leaving the current engine untouched (the UI prevents saving one; a hand-edited file surfaces the error on the next engine creation);
   - if no engine exists, return (the next `ensure_engine` reads the settings);
   - apply the two rate limits live (`engine.session.ratelimits.set_download_bps(plan.download_bps.and_then(NonZeroU32::new))`, same for upload);
   - if `same_session_options(&engine.plan, &plan)`, return;
   - otherwise rebuild: `RECONFIGURING.store(true, Ordering::SeqCst)`; collect `running_torrent_ids(&jobs.snapshot())`, signal `PAUSE` to each (`jobs.signal(&id, PAUSE)`), poll every 100 ms (up to 15 s) until none of those jobs `is_running()`, keep the ids whose job is now `Status::Paused`; `if let Some(old) = existing_engine().await { old.session.stop().await; }`; `*engine_slot().lock().await = None`; `let dir = first torrent job's dir or crate::core::download_dir(crate::core::core())`; `let _ = ensure_engine_locked(&dir).await;` (its restore plan un-pauses `KeepSeeding` handles that `Session::stop` paused); `RECONFIGURING.store(false, Ordering::SeqCst)`; for each kept id `crate::core::resume(&id)`.
3. Make a starting `download` wait out a rebuild: at the top of `download` and again just before `attach_or_add`, while `RECONFIGURING.load(Ordering::SeqCst)` sleep 50 ms; after the second wait, check the stop flag and `bail!("Paused")`/`bail!("Cancelled")` without attaching.
4. Change the seeding poller to look the engine up each tick instead of holding one: `spawn_seeding_poller(hash: String, job_id: String, jobs: Arc<JobManager>)`; after the 1 s sleep, `if RECONFIGURING.load(Ordering::SeqCst) { continue; }`; `let Some(engine) = existing_engine().await else { continue };`; then the existing handle lookup/update/clear logic; keep the `POLLERS` dedupe and removal at the end. Update every call site (download completion, `reconcile_restored`, `startup`).

In `src-tauri/src/lib.rs`, replace the body of `set_settings` with:

```rust
#[tauri::command]
async fn set_settings(settings: Settings) -> Settings {
    let c = core();
    let before = c.settings.get();
    let saved = c.settings.set(settings);
    core::broadcast_settings(c);
    let seeds_turned_off = !before.stop_seeding_after_download && saved.stop_seeding_after_download;
    let needs_sync = crate::settings::torrent_sync_needed(&before, &saved);
    if seeds_turned_off || needs_sync {
        let jobs = c.jobs.clone();
        tauri::async_runtime::spawn(async move {
            if seeds_turned_off {
                engine_torrent::stop_all_seeding(&jobs).await;
            }
            if needs_sync {
                engine_torrent::sync_settings().await;
            }
        });
    }
    saved
}
```

(`stop_all_seeding` now runs only on the off→on switch transition, never per keystroke.)

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed); check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs src-tauri/src/lib.rs
git commit -m "feat: apply torrent session settings live by rebuilding the engine session"
```

---

### Task 6: Settings Torrents panel, types and proxy validation

**Files:**
- Modify: `src/desktop/api.ts`, `src/desktop/SettingsView.tsx`, `src/desktop/TorrentsView.tsx`

**Interfaces:**
- Consumes: Task 1's four Settings fields; Task 4's `torrent_engine_status` command.
- Produces: TS `Settings` fields `torrentDownloadLimitKbps`, `torrentUploadLimitKbps`, `torrentUpnp`, `torrentBlocklistUrl`; `interface TorrentEngineStatus { blocklistError: string }`; `api.torrentEngineStatus()`; exported `proxyProblem(value: string): string` and `blocklistProblem(value: string): string`.

- [ ] **Step 1: Add the types, API call and validators to `src/desktop/api.ts`**

In `Settings` after `stopSeedingAfterDownload` add:

```ts
  /** torrent download limit in KB/s (0 = unlimited) */
  torrentDownloadLimitKbps: number;
  /** torrent upload limit in KB/s (0 = unlimited) */
  torrentUploadLimitKbps: number;
  /** forward the torrent listen port with UPnP (applies to new sessions) */
  torrentUpnp: boolean;
  /** http(s) URL of an IP blocklist for torrent peers, or '' for none */
  torrentBlocklistUrl: string;
```

Add after `TorrentDetails`:

```ts
export interface TorrentEngineStatus {
  /** why the blocklist was not applied in the current session, or '' */
  blocklistError: string;
}
```

Add to the `api` object next to `torrentDetails`:

```ts
  torrentEngineStatus: () => call<TorrentEngineStatus>('torrent_engine_status'),
```

Add above `export function on`:

```ts
/** '' when the proxy can be saved, else a short message for the person. */
export function proxyProblem(value: string): string {
  const v = value.trim();
  if (!v) return '';
  const lower = v.toLowerCase();
  if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) {
    const rest = v.slice(v.indexOf('://') + 3).split('/')[0];
    const hostPort = rest.split('@').pop() ?? '';
    const m = hostPort.match(/^(\[[0-9a-f:.]+\]|[^:\s]+):(\d+)$/i);
    const port = m ? Number(m[2]) : 0;
    if (!m || port < 1 || port > 65535) return 'Use socks5://host:port (for example socks5://127.0.0.1:1080).';
    return '';
  }
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return 'Use an http://, https:// or socks5:// proxy address.';
  try {
    return new URL(v).hostname ? '' : 'That proxy address has no host.';
  } catch {
    return 'That proxy address is not valid.';
  }
}

/** '' when the blocklist URL can be saved, else a short message. */
export function blocklistProblem(value: string): string {
  const v = value.trim();
  if (!v) return '';
  const lower = v.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return 'Use an http:// or https:// address for the blocklist.';
  try {
    return new URL(v).hostname ? '' : 'That blocklist address has no host.';
  } catch {
    return 'That blocklist address is not valid.';
  }
}
```

- [ ] **Step 2: Update `src/desktop/SettingsView.tsx`**

Import `blocklistProblem` and `proxyProblem` from `./api`. Add state (after `const [ruleDir, setRuleDir] = useState('');`):

```tsx
  const [proxyDraft, setProxyDraft] = useState(settings.proxy);
  const [proxyError, setProxyError] = useState('');
  const [downLimit, setDownLimit] = useState(String(settings.torrentDownloadLimitKbps));
  const [upLimit, setUpLimit] = useState(String(settings.torrentUploadLimitKbps));
  const [blocklistDraft, setBlocklistDraft] = useState(settings.torrentBlocklistUrl);
  const [blocklistError, setBlocklistError] = useState('');
  const [blocklistLoadError, setBlocklistLoadError] = useState('');
  useEffect(() => {
    setProxyDraft(settings.proxy);
  }, [settings.proxy]);
  useEffect(() => {
    setDownLimit(String(settings.torrentDownloadLimitKbps));
  }, [settings.torrentDownloadLimitKbps]);
  useEffect(() => {
    setUpLimit(String(settings.torrentUploadLimitKbps));
  }, [settings.torrentUploadLimitKbps]);
  useEffect(() => {
    setBlocklistDraft(settings.torrentBlocklistUrl);
  }, [settings.torrentBlocklistUrl]);
  useEffect(() => {
    let dead = false;
    void api
      .torrentEngineStatus()
      .then((s) => {
        if (!dead) setBlocklistLoadError(s.blocklistError);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [settings.torrentBlocklistUrl]);
```

Add commit helpers after `const save = ...`:

```tsx
  const commitProxy = () => {
    const problem = proxyProblem(proxyDraft);
    setProxyError(problem);
    if (!problem) save({ proxy: proxyDraft.trim() });
  };
  const commitDownLimit = () =>
    save({ torrentDownloadLimitKbps: Math.max(0, Math.min(1_000_000, Math.floor(Number(downLimit) || 0))) });
  const commitUpLimit = () =>
    save({ torrentUploadLimitKbps: Math.max(0, Math.min(1_000_000, Math.floor(Number(upLimit) || 0))) });
  const commitBlocklist = () => {
    const problem = blocklistProblem(blocklistDraft);
    setBlocklistError(problem);
    if (!problem) save({ torrentBlocklistUrl: blocklistDraft.trim() });
  };
```

Replace the current Proxy row with a draft input (no save per keystroke):

```tsx
        <div className="setrow">
          <div className="l">
            <b>Proxy</b>
            <span>Route web downloads through an http://, https:// or socks5:// proxy; torrents use socks5:// proxies. A change applies straight away. Empty means a direct connection.</span>
            {proxyError && (
              <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                {proxyError}
              </span>
            )}
          </div>
          <div className="input" style={{ maxWidth: 280 }}>
            <input
              aria-label="Proxy"
              placeholder="socks5://127.0.0.1:1080"
              spellCheck={false}
              value={proxyDraft}
              onChange={(e) => setProxyDraft(e.target.value)}
              onBlur={commitProxy}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
```

Move the "Stop seeding after download" row out of the Downloading section into a new section placed right after the Downloading section's closing `</section>`:

```tsx
      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="head">
          <h2>Torrents</h2>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Stop seeding after download</b>
            <span>Finished torrents keep sharing in the background, like qBittorrent. Turn this on to stop as soon as the download completes.</span>
          </div>
          <Switch on={settings.stopSeedingAfterDownload} label="Stop seeding after download" onChange={(v) => save({ stopSeedingAfterDownload: v })} />
        </div>
        <div className="setrow">
          <div className="l">
            <b>Torrent download limit</b>
            <span>Top download speed for all torrents, in KB/s. 0 means no limit. Applies straight away.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Torrent download limit"
              inputMode="numeric"
              value={downLimit}
              onChange={(e) => setDownLimit(e.target.value)}
              onBlur={commitDownLimit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Torrent upload limit</b>
            <span>Top upload speed for all seeding torrents, in KB/s. 0 means no limit. Applies straight away.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Torrent upload limit"
              inputMode="numeric"
              value={upLimit}
              onChange={(e) => setUpLimit(e.target.value)}
              onBlur={commitUpLimit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Forward the torrent port with UPnP</b>
            <span>Asks your router to open the torrent port, so more peers can connect. Applies straight away.</span>
          </div>
          <Switch on={settings.torrentUpnp} label="Forward the torrent port with UPnP" onChange={(v) => save({ torrentUpnp: v })} />
        </div>
        <div className="setrow" style={{ display: 'block' }}>
          <div className="l">
            <b>Peer blocklist</b>
            <span>An http:// or https:// address for a peer blocklist (a plain or gzipped CIDR list). Empty means no blocklist.</span>
          </div>
          <div className="input" style={{ marginTop: 8 }}>
            <input
              aria-label="Peer blocklist URL"
              placeholder="https://example.com/blocklist.gz"
              spellCheck={false}
              value={blocklistDraft}
              onChange={(e) => setBlocklistDraft(e.target.value)}
              onBlur={commitBlocklist}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
          {blocklistError && (
            <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
              {blocklistError}
            </span>
          )}
          {blocklistLoadError && (
            <span className="num" style={{ fontSize: 12, marginTop: 4 }}>
              The blocklist could not be loaded: {blocklistLoadError}
            </span>
          )}
        </div>
      </section>
```

- [ ] **Step 3: Update `src/desktop/TorrentsView.tsx`**

Import `proxyProblem` from `./api`; update the proxy note and placeholder, and validate before saving:

```tsx
function proxyNote(proxy: string): string {
  if (!proxy) return 'Torrents use no proxy.';
  const lower = proxy.toLowerCase();
  if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) return 'Torrents use this SOCKS5 proxy. Changes apply to running torrents straight away.';
  if (lower.startsWith('http://') || lower.startsWith('https://')) return 'HTTP proxies apply to web downloads only — torrents need a socks5:// proxy.';
  return 'Torrents need a socks5:// proxy URL (or leave it empty).';
}
```

In `TorrentPanel`, add `const [proxyError, setProxyError] = useState('');`, change `saveProxy` to:

```tsx
  const saveProxy = () => {
    if (!settings) return;
    const problem = proxyProblem(proxy);
    setProxyError(problem);
    if (problem) return;
    void api.setSettings({ ...settings, proxy }).then(onSettings);
  };
```

Replace the placeholder with `socks5://127.0.0.1:1080` and the note line with `<div className="tnote">{proxyError || proxyNote(proxy)}</div>`.

- [ ] **Step 4: Type-check and build**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: exit 0 for both.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src/desktop/api.ts src/desktop/SettingsView.tsx src/desktop/TorrentsView.tsx
git commit -m "feat: torrents settings panel with live proxy, UPnP, blocklist and limits"
```

---

### Task 7: Pin librqbit, document the engine, verify and build

**Files:**
- Modify: `src-tauri/Cargo.toml` (and `src-tauri/Cargo.lock` if the feature trim changes it)
- Create: `docs/torrent-engine.md`

**Interfaces:**
- Consumes: every task above; consumes nothing at runtime.
- Produces: exact `librqbit` pin; `docs/torrent-engine.md`; verification evidence (cargo tests/check, frontend build, version check, installer).

- [ ] **Step 1: Pin librqbit and drop the unused HTTP-API-client feature**

In `src-tauri/Cargo.toml`, replace `librqbit = "9.1"` with:

```toml
librqbit = { version = "=9.1.0", default-features = false, features = ["default-tls"] }
```

Run in `src-tauri/`: `cargo check --locked --all-targets`
Expected: exit 0, no warnings. If Cargo reports the lockfile needs updating because of the feature change, run `cargo check --all-targets` once (refreshes `Cargo.lock`), then `cargo check --locked --all-targets` again and expect exit 0.

- [ ] **Step 2: Write `docs/torrent-engine.md`**

Create `G:\idman\app\docs\torrent-engine.md` (repo-relative `docs/torrent-engine.md`) with these sections (short prose, no code):

- **Engine and boundary** — librqbit 9.1.0 (Apache-2.0, pinned exactly; only the `default-tls` feature); the only files that know librqbit are `src-tauri/src/engine_torrent.rs` and `src-tauri/src/torrent_map.rs`; everything else talks to those two.
- **How torrents live in Spool** — `jobs.json` is the source of truth for which torrent jobs exist and their state; the `.torrent` bytes are cached at `data_dir()/torrents/<info-hash>.torrent`; librqbit's JSON session persistence + fastresume lives at `data_dir()/torrents/session` and is reconciled against `jobs.json` right after the session is created (the `restore_plan` rules); the 40-char lower-case info hash is `Job.torrent.gid`; SOCKS5/SOCKS5h is the only proxy for torrents (captured by the session, applied live by a rebuild); UPnP and the blocklist URL are session options; torrent speed limits are session rate limits; tracked by group A/B of `docs/superpowers/specs/2026-12-15-torrent-gaps-design.md`.
- **Known engine limits (group C, not fixed)** — a short table with these eight rows and what each means for a person:
  1. Sequential-only piece order (no rarest-first, no first-and-last pieces) — librqbit's picker is sequential; streaming-style previews work, but "download rarest first" is unavailable.
  2. No MSE/PE protocol encryption — peers/trackers requiring encrypted connections cannot connect; public torrents work.
  3. No BitTorrent v2 (BEP 52) — v1 and hybrid torrents work; v2-only torrents/magnets do not.
  4. No web seeds (BEP 19/17) or super-seeding — a torrent that relies on web seeds will find no data.
  5. No per-peer progress/relevance/files/seeder data — the peers table shows IP, client, connection, state, bytes, derived speeds, and country codes (later task); aggregate seeders/peers exist on the job.
  6. No per-file priority levels — files can be selected/deselected, not set to High/Low.
  7. No HTTP/HTTPS proxy for torrent peer connections — SOCKS5 only; HTTP proxies stay for web downloads.
  8. DHT and UDP trackers are not proxied through the SOCKS proxy — a SOCKS proxy with torrents still sends those datagrams directly (Spool does not claim anonymity).
  Footer line: "If any of these becomes a hard requirement (private trackers needing encryption, v2-only sources, true priorities, anonymous proxying), the fallback is libtorrent via its Rust bindings, behind the same `engine_torrent.rs` boundary — not a librqbit fork."
- **Upgrade checklist** — bump the exact version in `Cargo.toml`; `cargo update -p librqbit --precise <version>` (or the Cargo.toml edit) and commit `Cargo.lock`; `cargo check --locked --all-targets`; `cargo test --locked`; `npm run build`; `npx tauri build`; a manual smoke of a magnet, a paused-at-close restart, a seeding restart and a live proxy change; re-read the `SessionOptions`/`AddTorrentOptions`/`TorrentStats`/persistence API changes, because the engine boundary depends on them. (The GeoIP data source/attribution/refresh section is added by the panel-tools plan when the database is bundled.)

- [ ] **Step 3: Run the full checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: tests 0 failed; check exit 0 with no warnings.

Run in `app/`: `npm run build`, then `node scripts/check-version.mjs`
Expected: build exit 0; four `ok 1.0.6` lines.

Run in `app/`: `git grep -n -i aria2 -- src-tauri/src src` (or a case-insensitive search over those folders)
Expected: no output.

Run in `app/`: `npx tauri build`
Expected: exit 0; `Finished 1 bundle at: …\Spool_1.0.6_x64-setup.exe` (size around the current 11.36 MiB; no GeoIP database yet). Do not install, commit or publish without the user's go-ahead.

- [ ] **Step 4: Record the manual-check handover**

The executor cannot click the GUI. Hand over these checks (they cover this plan; manual checks for Plans 2–3 come with those plans):
1. Fastresume: quit Spool at ~20% of a large torrent → relaunch → the row is Paused → Resume continues without a full recheck; a Done+seeding torrent is seeding again after relaunch without a full recheck; a job paused before quitting is still paused; the `jobs.json` state always wins; old aria2-era paused jobs still Resume (with a recheck).
2. Live proxy change: start a torrent direct, change Proxy to a valid `socks5://…` URL and leave the field → running download briefly pauses and resumes; a seeding torrent keeps seeding after the rebuild; HTTP proxy → torrents go direct with the note; invalid socks URL is refused inline.
3. UPnP: switch on → the router/UPnP log shows the mapping after the rebuild; off → removed.
4. Blocklist: valid URL applies after the rebuild; unreachable/invalid URL leaves torrents working and shows "The blocklist could not be loaded: …" in Settings.
5. Speed limits: set a low torrent download/upload limit → speeds cap live without a restart; 0 → unlimited.
6. Paused torrents show their trackers; Pause/Cancel during magnet resolution clears "Fetching metadata"; `MAGNET:` / `HTTPS://` links and uppercase `URN:BTIH:` magnets work; a hand-edited malformed SOCKS URL surfaces a clear error and never silently connects directly; toggling "Stop seeding after download" stops seeds only when switched on (not on every keystroke).
7. Regressions: pause/resume/cancel/remove, duplicate focus, multi-file folders, post hook/checksum/MotW, seeding switch.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock docs/torrent-engine.md
git commit -m "chore: pin librqbit 9.1.0 and document the torrent engine"
```

---

## Plan self-review notes

- Spec coverage for Plan 1: A3 fastresume (Tasks 3–4), A6/A7/A8/A9 (Tasks 1, 3–5), A10 engine fixes (Tasks 2, 4, 5, 6), D pin/docs/tests (Tasks 1–5, 7). The Settings UI rows for the two seed limits, seed limits enforcement, `uploaded_base`, Stop/Start seeding, force start, GeoIP, per-file selection and B1–B3 are Plan 2/3 by the split note.
- Interface names used across tasks: `Settings.{torrent_download_limit_kbps, torrent_upload_limit_kbps, torrent_upnp, torrent_blocklist_url}`; `torrent_sync_needed`; `has_scheme`; `torrent_proxy -> Result<Option<String>, String>`; `SessionPlan`, `torrent_session_plan`, `same_session_options`, `RestoreAction`, `restore_plan`, `running_torrent_ids`; `EngineStatus`, `engine_status`, `startup`, `sync_settings`, `torrent_engine_status`; TS `proxyProblem`, `blocklistProblem`, `torrentEngineStatus`. All references match.
- Review Focus lines 1–5 each name the owning task's test except the async flows (2), which are pinned by the pure helper test plus the manual checks in Task 7; the plan records that limitation.
