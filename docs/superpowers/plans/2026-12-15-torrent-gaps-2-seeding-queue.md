# Torrent gaps 2: seeding and queue controls — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Seeding limits (ratio and time, cumulative across restarts), manual Stop/Start seeding, a real "Start now" past the concurrency cap, and the seed-limit Settings rows — the Plan 2 chunk of the approved A/B/D design, built on Plan 1.

**Architecture:** Seeding jobs gain `seed_time_ms`, `seed_override` and `uploaded_base`; the existing 1 s seeding poller adds elapsed live time, computes a cumulative ratio (`uploaded_base` + the handle's bytes), and stops seeding through the same helper the switch uses (`seed_limit_reached`, `seed_stop_due`); `restore_plan` gains the limit/override arms; two engine commands add Stop/Start seeding; `Job.force_start` lets `start_now` bypass the global cap.

**Tech Stack:** Tauri 2, Rust (edition 2021), librqbit 9.1.0, React + TypeScript for the panel buttons and Settings rows.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-gaps-design.md` (Plan 2 of three). Plan 1 (`2026-12-15-torrent-gaps-1-engine-session.md`) must be complete first; Plan 3 covers GeoIP, per-file selection and the B workarounds.

## Global Constraints

- librqbit 9.1.0 stays, unforked; no group-C features. No new crates in this plan.
- `settings.json`/`jobs.json` from earlier builds keep loading: new fields are camelCase with serde defaults; defaults are 0 (limits off), false (override), 0 (base), false (force).
- The 300 ms jobs broadcast stays small: the new job fields are one u64, three bools/u64s in `torrent` and one bool on `Job`.
- No secrets; app version stays **1.0.6**; no visual redesign (existing styles and copy voice).
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with test evidence.
- Paths are relative to the `app/` repo (`G:\idman\app`); Rust commands run in `src-tauri/`, frontend commands in `app/`.

## Review Focus

1. A seeding torrent's ratio/time limits across restarts, reloads and Stop→Start: the ratio counts uploads from before a restart (cumulative via `uploaded_base`), seed time persists, a reached limit stops seeding like the switch, and a manual Start seeding past a limit keeps seeding after a restart (override) unless the Stop-seeding switch is on. Pinned by Task 1's `seed_limit_settings_default_and_clamp`, Task 2's `seed_limits_check_ratio_and_time` / `restore_plan_stops_seeds_at_limits_unless_overridden` / `seed_stop_due_ignores_override`, Task 3's `upload_totals_and_ratio_carry_across_handles` and manual check 1.
2. Start/Stop seeding: Start re-adds from cache and shows "Checking…" until the check ends, Stop keeps files and cache, upload numbers are cleared, errors are shown and a job that is not Done cannot Stop seeding. Pinned by manual check 2 (engine commands have no session-free seam) and Task 3's poller-phase wiring.
3. "Start now" on a download waiting on the global cap starts it while other queued jobs keep waiting, and the forced flag never leaks into a later run. Pinned by Task 5's `force_start_bypasses_the_global_cap` and manual check 3.
4. The seeding switch with manual seeding: off→on stops current seeds; Start seeding works while the switch is on and keeps seeding until the next restart (the switch wins at startup); on→off does not restart seeds. Pinned by Task 2's `restore_plan_stops_seeds_at_limits_unless_overridden` and manual check 2.
5. Seed-limit fields in the UI and files: typing a ratio/time never saves per keystroke, bad/empty numbers become 0, limits clamp (ratio 0..1000, minutes 0..1 000 000), 0 means off, and old files load. Pinned by Task 1's tests and Task 6's draft inputs.

---

### Task 1: Seed limit settings fields

**Files:**
- Modify: `src-tauri/src/settings.rs`

**Interfaces:**
- Consumes: `Settings::sanitize_torrent_fields` (Plan 1 Task 1).
- Produces: `Settings.seed_ratio_limit: f64` (0 = off; JSON `seedRatioLimit`), `seed_time_limit_minutes: u32` (0 = off; JSON `seedTimeLimitMinutes`).

- [ ] **Step 1: Write the failing tests**

Append to `src-tauri/src/settings.rs` `mod tests`:

```rust
    #[test]
    fn seed_limit_settings_default_and_clamp() {
        let d = Settings::default();
        assert_eq!(d.seed_ratio_limit, 0.0);
        assert_eq!(d.seed_time_limit_minutes, 0);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!((old.seed_ratio_limit, old.seed_time_limit_minutes), (0.0, 0));
        let on: Settings = serde_json::from_str(r#"{"seedRatioLimit":1.5,"seedTimeLimitMinutes":30}"#).unwrap();
        assert_eq!((on.seed_ratio_limit, on.seed_time_limit_minutes), (1.5, 30));
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["seedRatioLimit"], 0.0);
        assert_eq!(v["seedTimeLimitMinutes"], 0);
        let s = Settings { seed_ratio_limit: f64::NAN, seed_time_limit_minutes: u32::MAX, ..Default::default() }
            .sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 0.0);
        assert_eq!(s.seed_time_limit_minutes, 1_000_000);
        let s = Settings { seed_ratio_limit: 5000.0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 1000.0);
        let s = Settings { seed_ratio_limit: -2.0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(s.seed_ratio_limit, 0.0);
    }

    #[test]
    fn seed_limit_changes_do_not_trigger_a_session_sync() {
        let base = Settings::default();
        let mut s = base.clone();
        s.seed_ratio_limit = 2.0;
        assert!(!torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.seed_time_limit_minutes = 30;
        assert!(!torrent_sync_needed(&base, &s));
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked seed_limit`
Expected: FAIL to compile — `no field seed_ratio_limit`, `no field seed_time_limit_minutes`.

- [ ] **Step 3: Implement the fields and clamping**

In `src-tauri/src/settings.rs`, add after `stop_seeding_after_download`:

```rust
    /// Stop seeding when uploaded/downloaded reaches this ratio (0 = no limit).
    pub seed_ratio_limit: f64,
    /// Stop seeding after this many minutes of sharing (0 = no limit).
    pub seed_time_limit_minutes: u32,
```

Add to `Settings::default()` after `stop_seeding_after_download: false,`: `seed_ratio_limit: 0.0, seed_time_limit_minutes: 0,`.

In `sanitize_torrent_fields` add before `self`:

```rust
        if !self.seed_ratio_limit.is_finite() || self.seed_ratio_limit < 0.0 {
            self.seed_ratio_limit = 0.0;
        }
        self.seed_ratio_limit = self.seed_ratio_limit.min(1000.0);
        self.seed_time_limit_minutes = self.seed_time_limit_minutes.min(1_000_000);
```

(`torrent_sync_needed` is unchanged — the poller reads these limits live.)

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked`
Expected: all tests pass (0 failed).

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/settings.rs
git commit -m "feat: add seed ratio and time limit settings"
```

---

### Task 2: Seeding state fields, limit helpers and restore-plan arms

**Files:**
- Modify: `src-tauri/src/jobs.rs`, `src-tauri/src/torrent_map.rs`

**Interfaces:**
- Consumes: `Settings.seed_ratio_limit`/`seed_time_limit_minutes` (Task 1), `restore_plan` (Plan 1 Task 3).
- Produces: `TorrentInfo.seed_time_ms: u64`, `TorrentInfo.seed_override: bool`, `TorrentInfo.uploaded_base: u64` (JSON `seedTimeMs`, `seedOverride`, `uploadedBase`); `pub(crate) fn seed_limit_reached(ratio: f64, seed_time_ms: u64, settings: &Settings) -> bool`; `pub(crate) fn seed_stop_due(job: &Job, settings: &Settings) -> bool`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/jobs.rs`, extend the existing `torrent_info_uses_camel_case_and_defaults` test: add `seed_time_ms: 0, seed_override: false, uploaded_base: 0,` to the `TorrentInfo { … }` literal, add

```rust
        assert_eq!(v["seedTimeMs"], 0);
        assert_eq!(v["seedOverride"], false);
        assert_eq!(v["uploadedBase"], 0);
```

after the existing asserts, and add

```rust
        let seeded = crate::jobs::TorrentInfo { seed_time_ms: 90_000, seed_override: true, uploaded_base: 250, ..Default::default() };
        let sv = serde_json::to_value(&seeded).unwrap();
        assert_eq!(sv["seedTimeMs"], 90_000);
        assert_eq!(sv["seedOverride"], true);
        assert_eq!(sv["uploadedBase"], 250);
```

In `src-tauri/src/torrent_map.rs` `mod tests`, add:

```rust
    #[test]
    fn seed_limits_check_ratio_and_time() {
        let both = Settings { seed_ratio_limit: 2.0, seed_time_limit_minutes: 10, ..Default::default() };
        assert!(!seed_limit_reached(1.99, 0, &both));
        assert!(seed_limit_reached(2.0, 0, &both));
        assert!(seed_limit_reached(0.1, 600_000, &both));
        assert!(!seed_limit_reached(0.1, 599_999, &both));
        let off = Settings::default();
        assert!(!seed_limit_reached(99.0, 1_000_000_000, &off));
        let time_only = Settings { seed_time_limit_minutes: 1, ..Default::default() };
        assert!(seed_limit_reached(0.0, 60_000, &time_only));
        let ratio_only = Settings { seed_ratio_limit: 1.0, ..Default::default() };
        assert!(seed_limit_reached(1.0, 0, &ratio_only));
    }

    #[test]
    fn seed_stop_due_ignores_override() {
        let settings = Settings { seed_ratio_limit: 1.0, ..Default::default() };
        let mut job = torrent_job("over", "aa11", Status::Done, true);
        job.torrent.ratio = 1.5;
        assert!(seed_stop_due(&job, &settings));
        job.torrent.seed_override = true;
        assert!(!seed_stop_due(&job, &settings));
    }

    #[test]
    fn restore_plan_stops_seeds_at_limits_unless_overridden() {
        let limits = Settings { seed_ratio_limit: 1.0, seed_time_limit_minutes: 5, ..Default::default() };
        let mut over = torrent_job("over", "aa11", Status::Done, true);
        over.torrent.ratio = 1.5;
        let mut overridden = torrent_job("override", "bb22", Status::Done, true);
        overridden.torrent.ratio = 1.5;
        overridden.torrent.seed_override = true;
        let mut timed = torrent_job("timed", "cc33", Status::Done, true);
        timed.torrent.seed_time_ms = 300_000;
        let plan = restore_plan(&[over, overridden, timed], &["aa11".into(), "bb22".into(), "cc33".into()], &limits);
        assert_eq!(plan, vec![
            ("aa11".to_string(), RestoreAction::StopSeeding("over".into())),
            ("bb22".to_string(), RestoreAction::KeepSeeding("override".into())),
            ("cc33".to_string(), RestoreAction::StopSeeding("timed".into())),
        ]);
        let switch = Settings { stop_seeding_after_download: true, ..Default::default() };
        let mut overridden = torrent_job("override", "bb22", Status::Done, true);
        overridden.torrent.seed_override = true;
        assert_eq!(restore_plan(&[overridden], &["bb22".into()], &switch), vec![
            ("bb22".to_string(), RestoreAction::StopSeeding("override".into())),
        ]);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked seed_`
Expected: FAIL — compile errors for the missing `TorrentInfo` fields and the missing `seed_limit_reached`/`seed_stop_due` functions.

- [ ] **Step 3: Implement the fields and helpers**

In `src-tauri/src/jobs.rs`, add to `TorrentInfo` after `seeding: bool`:

```rust
    /// Seconds counted while this job has been seeding (persisted).
    pub seed_time_ms: u64,
    /// A manual Start seeding; automatic ratio/time limits do not stop this seeding stretch.
    pub seed_override: bool,
    /// Uploaded bytes from handles before the current one (the ratio is cumulative).
    pub uploaded_base: u64,
```

In `src-tauri/src/torrent_map.rs` add above `restore_plan`:

```rust
/// True when the seeding job has reached the global ratio or time limit (limits of 0 are off).
pub(crate) fn seed_limit_reached(ratio: f64, seed_time_ms: u64, settings: &Settings) -> bool {
    let by_ratio = settings.seed_ratio_limit > 0.0 && ratio >= settings.seed_ratio_limit;
    let limit_ms = settings.seed_time_limit_minutes as u64 * 60_000;
    let by_time = settings.seed_time_limit_minutes > 0 && seed_time_ms >= limit_ms;
    by_ratio || by_time
}

/// True when a seeding job should stop now: not overridden, and a ratio/time limit is reached.
pub(crate) fn seed_stop_due(job: &Job, settings: &Settings) -> bool {
    !job.torrent.seed_override && seed_limit_reached(job.torrent.ratio, job.torrent.seed_time_ms, settings)
}
```

Change `restore_plan`'s `Done` arms (replace the two existing `Status::Done if j.torrent.seeding …` arms) with:

```rust
                Status::Done if j.torrent.seeding => {
                    if settings.stop_seeding_after_download || seed_stop_due(j, settings) {
                        RestoreAction::StopSeeding(j.id.clone())
                    } else {
                        RestoreAction::KeepSeeding(j.id.clone())
                    }
                }
                Status::Done => RestoreAction::Delete,
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked`
Expected: all tests pass (0 failed).

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/jobs.rs src-tauri/src/torrent_map.rs
git commit -m "feat: seed time, override and cumulative ratio state with restore-plan limits"
```

---

### Task 3: Cumulative uploads, poller enforcement and seed-time counting

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`, `src-tauri/src/engine_torrent.rs`

**Interfaces:**
- Consumes: Task 2 fields/helpers.
- Produces: `pub(crate) fn rebase_uploaded(job: &mut Job, live_uploaded: u64)`; `uploaded`/`ratio` in `apply_stats`/`apply_seed_stats` become cumulative (`uploaded_base` + the handle's bytes).

- [ ] **Step 1: Write the failing tests**

Add to `src-tauri/src/torrent_map.rs` `mod tests`:

```rust
    #[test]
    fn upload_totals_and_ratio_carry_across_handles() {
        let mut job = torrent_job("seed", "aa11", Status::Done, true);
        job.torrent.uploaded = 500;
        rebase_uploaded(&mut job, 0);
        let stats = serde_json::json!({
            "state": "live", "progress_bytes": 1000, "uploaded_bytes": 100, "total_bytes": 1000, "finished": true
        });
        apply_seed_stats(&mut job, &stats);
        assert_eq!(job.torrent.uploaded_base, 500);
        assert_eq!(job.torrent.uploaded, 600);
        assert_eq!(job.torrent.ratio, 0.6);
        rebase_uploaded(&mut job, 0);
        let stats2 = serde_json::json!({
            "state": "live", "progress_bytes": 1000, "uploaded_bytes": 200, "total_bytes": 1000, "finished": true
        });
        apply_seed_stats(&mut job, &stats2);
        assert_eq!(job.torrent.uploaded, 800);
        assert_eq!(job.torrent.ratio, 0.8);
    }

    #[test]
    fn rebasing_subtracts_bytes_the_new_handle_already_uploaded() {
        let mut job = Job::default();
        job.torrent.uploaded = 1000;
        rebase_uploaded(&mut job, 50);
        assert_eq!(job.torrent.uploaded_base, 950);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked upload_totals`
Expected: FAIL to compile — `cannot find function rebase_uploaded`.

- [ ] **Step 3: Implement rebasing and cumulative stats**

In `src-tauri/src/torrent_map.rs`:

1. Add:

```rust
/// Set the upload base so `uploaded` (the job's cumulative total) continues from the previous
/// handle. `live_uploaded` is how many bytes the new handle has already counted.
pub(crate) fn rebase_uploaded(job: &mut Job, live_uploaded: u64) {
    job.torrent.uploaded_base = job.torrent.uploaded.saturating_sub(live_uploaded);
}
```

2. In `apply_stats`, replace the `up`/`job.torrent.uploaded`/`ratio` lines with:

```rust
    let live_up = stats.get("uploaded_bytes").and_then(Value::as_u64).unwrap_or(0);
    let total_up = job.torrent.uploaded_base.saturating_add(live_up);
```

and set `job.torrent.uploaded = total_up;` and `job.torrent.ratio = if done > 0 { total_up as f64 / done as f64 } else { 0.0 };`.

3. In `apply_seed_stats`, same change: `live_up`/`total_up`, `job.torrent.uploaded = total_up;`, ratio from `total_up` and `done`.

Run `cargo test --locked torrent_map` → PASS.

Then wire the engine (`src-tauri/src/engine_torrent.rs`):

1. Add a helper:

```rust
fn live_uploaded(handle: &Arc<ManagedTorrent>) -> u64 {
    json_stats(handle).get("uploaded_bytes").and_then(Value::as_u64).unwrap_or(0)
}

fn rebase_job_uploaded(jobs: &JobManager, job_id: &str, handle: &Arc<ManagedTorrent>) {
    let live = live_uploaded(handle);
    jobs.update(job_id, |j| torrent_map::rebase_uploaded(j, live));
}
```

2. Call `rebase_job_uploaded(&jobs, job_id, &handle)` right after `attach_or_add` in `download`, and `rebase_job_uploaded(&jobs, &job.id, &handle)` right after `attach_or_add` in `startup`'s cache-restore loop.
3. In `reconcile_restored`: for `KeepSeeding(job_id)` and `Pause(job_id)` (using the plan's job id), before `jobs.update` for the seeding/phase fields, call `rebase_job_uploaded(&jobs, &job_id, &handle)`.
4. In `spawn_seeding_poller`: add `let mut last_tick = std::time::Instant::now();` before the loop (import `std::time::Instant`); after the sleep and the `RECONFIGURING` guard, compute `let now = Instant::now(); let elapsed = now.saturating_duration_since(last_tick).as_millis() as u64; last_tick = now;` (also reset `last_tick` before each `continue` on `RECONFIGURING`). In the `SeedTick::Update` arm, inside the `jobs.update` closure add

```rust
                    j.torrent.seed_time_ms = j.torrent.seed_time_ms.saturating_add(elapsed);
```

after `apply_seed_stats`, and compute `let settings = crate::core::core().settings.get();` before the closure, then inside the closure after updating the job fields:

```rust
                    if torrent_map::seed_stop_due(j, &settings) {
                        stop = true;
                    }
```

with `let mut stop = false;` outside. After the `jobs.update(...)` call, if `stop`: `drop(guard); delete_from_session(&engine, &hash).await; clear_seeding(&jobs, &job_id); break;` (the registry lock guard is already held there — drop it before the await).

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed); check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs
git commit -m "feat: count seed time and stop seeding at the ratio/time limits"
```

---

### Task 4: Stop/Start seeding commands and panel buttons

**Files:**
- Modify: `src-tauri/src/engine_torrent.rs`, `src-tauri/src/lib.rs`, `src/desktop/api.ts`, `src/desktop/TorrentsView.tsx`

**Interfaces:**
- Consumes: Task 2/3 fields/helpers, Plan 1's `ensure_engine`, `attach_or_add`, `parse_bytes`, `spawn_seeding_poller`, `rebase_job_uploaded`.
- Produces: `pub async fn engine_torrent::stop_seeding(job_id: &str) -> Result<(), String>`; `pub async fn engine_torrent::start_seeding(job_id: &str) -> Result<(), String>`; lib commands `torrent_stop_seeding`/`torrent_start_seeding`; TS `api.stopSeeding`/`api.startSeeding`.

- [ ] **Step 1: Write the engine functions**

In `src-tauri/src/engine_torrent.rs` add:

```rust
/// Stops seeding a finished torrent (keeps files and the cached .torrent).
pub async fn stop_seeding(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" || job.status != Status::Done {
        return Err("Only a finished torrent can stop seeding.".into());
    }
    let gid = job.torrent.gid.to_ascii_lowercase();
    if !gid.is_empty() {
        if let Some(engine) = existing_engine().await {
            delete_from_session(&engine, &gid).await;
        }
    }
    clear_seeding(&jobs, job_id);
    Ok(())
}

/// Starts seeding a finished torrent again from the cached .torrent (the files are checked first).
pub async fn start_seeding(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" || job.status != Status::Done {
        return Err("Only a finished torrent can start seeding.".into());
    }
    if job.torrent.seeding {
        return Ok(());
    }
    while RECONFIGURING.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let dir = PathBuf::from(&job.dir);
    let bytes = torrent_map::torrent_cache_path(&job.torrent.gid)
        .and_then(|p| std::fs::read(p).ok())
        .ok_or_else(|| "The .torrent for this torrent is no longer cached.".to_string())?;
    let engine = ensure_engine(&dir).await.map_err(|e| format!("{e:#}"))?;
    let resolved = parse_bytes(&engine.session, &dir, bytes).await.map_err(|e| format!("{e:#}"))?;
    let names: Vec<String> = resolved.files.iter().map(|(_, name, _)| name.clone()).collect();
    let folder = torrent_map::torrent_folder(&dir, &resolved.name, resolved.files.len() >= 2);
    if !torrent_map::torrent_files_present(&folder, &names) {
        return Err("The torrent's files are missing, so it cannot seed.".into());
    }
    let before = jobs.get(job_id).unwrap_or_default();
    let only = before.torrent.selected_files.clone();
    let run = TorrentRun { url: before.url.clone(), dir: dir.clone() };
    let handle = attach_or_add(&engine, &run, &resolved, only.as_deref()).await.map_err(|e| format!("{e:#}"))?;
    let trackers = trackers_of(&handle);
    let hash = resolved.hash.clone();
    let name = resolved.name.clone();
    jobs.update(job_id, |j| {
        j.torrent.gid = hash.clone();
        j.torrent.info_hash = hash;
        j.torrent.name = name;
        j.torrent.seeding = true;
        j.torrent.seed_override = true;
        j.torrent.trackers = trackers;
        j.phase = "Checking…".into();
    });
    rebase_job_uploaded(&jobs, job_id, &handle);
    spawn_seeding_poller(hash, job_id.to_string(), jobs.clone());
    Ok(())
}
```

(If Plan 3's `attach_or_add` signature with `only` is not there yet — Plan 2 comes before Plan 3 — use the current 3-argument `attach_or_add(&engine, &run, &resolved)`; Plan 3 adds the selection parameter and updates this call site.)

In the seeding poller's `SeedTick::Wait` arm, remove the `j.phase = "Seeding"` write so a "Checking…" phase stays until the handle is live; the `Update` arm keeps setting "Seeding". In `startup`/`reconcile_restored`, make sure kept/seeding jobs still get phase "Seeding" (they already do).

- [ ] **Step 2: Add the Tauri commands**

In `src-tauri/src/lib.rs` add:

```rust
#[tauri::command]
async fn torrent_stop_seeding(id: String) -> Result<(), String> {
    engine_torrent::stop_seeding(&id).await
}

#[tauri::command]
async fn torrent_start_seeding(id: String) -> Result<(), String> {
    engine_torrent::start_seeding(&id).await
}
```

and register both in the `generate_handler!` list (next to `torrent_details`).

- [ ] **Step 3: Add the API calls and the panel buttons**

In `src/desktop/api.ts` add to the `api` object:

```ts
  stopSeeding: (id: string) => call<void>('torrent_stop_seeding', { id }),
  startSeeding: (id: string) => call<void>('torrent_start_seeding', { id }),
```

In `src/desktop/TorrentsView.tsx` `TorrentPanel`, add `const [actionError, setActionError] = useState('');` and, above the `.railacts` block:

```tsx
      {actionError && (
        <div className="tnote" role="alert">
          {actionError}
        </div>
      )}
```

and inside `.railacts`, before the Remove button:

```tsx
        {job.status === 'done' && job.torrent.seeding && (
          <button
            className="btn"
            onClick={() => {
              setActionError('');
              void api.stopSeeding(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not stop seeding.'));
            }}
          >
            Stop seeding
          </button>
        )}
        {job.status === 'done' && !job.torrent.seeding && (
          <button
            className="btn"
            onClick={() => {
              setActionError('');
              void api.startSeeding(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not start seeding.'));
            }}
          >
            Start seeding
          </button>
        )}
```

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets` → all pass, exit 0, no warnings.
Run in `app/`: `npx tsc -b` then `npm run build` → exit 0 for both.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/engine_torrent.rs src-tauri/src/lib.rs src/desktop/api.ts src/desktop/TorrentsView.tsx
git commit -m "feat: stop and start seeding from the torrent panel"
```

---

### Task 5: Force start past the global concurrency cap

**Files:**
- Modify: `src-tauri/src/jobs.rs`, `src-tauri/src/core.rs`

**Interfaces:**
- Consumes: Plan 1's `start_settings` change (none needed here).
- Produces: `Job.force_start: bool` (JSON `forceStart`, default false); `core::start` honours it and clears it; `core::start_now` sets it.

- [ ] **Step 1: Write the failing test**

In `src-tauri/src/core.rs` `mod tests`, add `cap_allows` to the `use super::{…}` list and add:

```rust
    #[test]
    fn force_start_bypasses_the_global_cap() {
        assert!(cap_allows(2, 2, true));
        assert!(!cap_allows(2, 2, false));
        assert!(cap_allows(0, 0, false));
        assert!(cap_allows(1, 2, false));
        assert!(!cap_allows(3, 2, false));
    }
```

- [ ] **Step 2: Run the test to verify it fails**

Run in `src-tauri/`: `cargo test --locked force_start`
Expected: FAIL to compile — `cannot find function cap_allows`.

- [ ] **Step 3: Implement the helper and wire `start`/`start_now`**

In `src-tauri/src/jobs.rs` add to `Job` after `limit_kbps: u32,`:

```rust
    /// "Start now" on a queued download: run it even when the global cap is full (one run).
    pub force_start: bool,
```

In `src-tauri/src/core.rs` add above `pub fn start`:

```rust
/// Whether a download may start now under the global "Downloads at once" cap.
fn cap_allows(running: usize, max: u32, force: bool) -> bool {
    force || max == 0 || running < max as usize
}
```

In `start(id)` replace the cap check

```rust
    let max = c.settings.get().max_concurrent;
    if max > 0 && c.jobs.snapshot().iter().filter(|j| j.is_running()).count() >= max as usize {
```

with

```rust
    let max = c.settings.get().max_concurrent;
    let running = c.jobs.snapshot().iter().filter(|j| j.is_running()).count();
    if !cap_allows(running, max, job.force_start) {
```

and inside the `jobs.update(id, |j| { … })` that sets `Status::Starting`, add `j.force_start = false;`.

Change `start_now` to:

```rust
pub fn start_now(id: &str) {
    let c = core();
    if c.jobs.get(id).map(|j| j.status == Status::Queued).unwrap_or(false) {
        c.jobs.update(id, |j| j.force_start = true);
        start(id);
    }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass; check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/jobs.rs src-tauri/src/core.rs
git commit -m "feat: Start now really starts a queued download past the concurrency cap"
```

---

### Task 6: Seed limit rows in the Torrents settings panel

**Files:**
- Modify: `src/desktop/api.ts`, `src/desktop/SettingsView.tsx`

**Interfaces:**
- Consumes: Task 1 fields; Plan 1's Torrents settings panel.
- Produces: TS `Settings.seedRatioLimit: number`, `seedTimeLimitMinutes: number`; two rows.

- [ ] **Step 1: Add the TS fields and rows**

In `src/desktop/api.ts` `Settings`, after `stopSeedingAfterDownload`:

```ts
  /** stop seeding when uploaded/downloaded reaches this ratio; 0 = no limit */
  seedRatioLimit: number;
  /** stop seeding after this many minutes of sharing; 0 = no limit */
  seedTimeLimitMinutes: number;
```

In `src/desktop/SettingsView.tsx`, add state and effects beside the Plan 1 torrent drafts:

```tsx
  const [ratioDraft, setRatioDraft] = useState(String(settings.seedRatioLimit));
  const [timeDraft, setTimeDraft] = useState(String(settings.seedTimeLimitMinutes));
  useEffect(() => {
    setRatioDraft(String(settings.seedRatioLimit));
  }, [settings.seedRatioLimit]);
  useEffect(() => {
    setTimeDraft(String(settings.seedTimeLimitMinutes));
  }, [settings.seedTimeLimitMinutes]);
```

and commit helpers beside the others:

```tsx
  const commitRatio = () => save({ seedRatioLimit: Math.max(0, Math.min(1000, Number(ratioDraft) || 0)) });
  const commitTime = () =>
    save({ seedTimeLimitMinutes: Math.max(0, Math.min(1_000_000, Math.floor(Number(timeDraft) || 0))) });
```

In the Torrents section, right after the "Stop seeding after download" row, add:

```tsx
        <div className="setrow">
          <div className="l">
            <b>Seed ratio limit</b>
            <span>Stop seeding when a torrent has uploaded this many times what it downloaded. 0 means no limit. A manual Start seeding goes past it.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Seed ratio limit"
              inputMode="decimal"
              value={ratioDraft}
              onChange={(e) => setRatioDraft(e.target.value)}
              onBlur={commitRatio}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Seed time limit</b>
            <span>Stop seeding after this many minutes of sharing. 0 means no limit.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Seed time limit (minutes)"
              inputMode="numeric"
              value={timeDraft}
              onChange={(e) => setTimeDraft(e.target.value)}
              onBlur={commitTime}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
```

- [ ] **Step 2: Type-check and build**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: exit 0 for both.

- [ ] **Step 3: Commit (only after the user's go-ahead)**

```bash
git add src/desktop/api.ts src/desktop/SettingsView.tsx
git commit -m "feat: seed ratio and time limit rows in the Torrents settings panel"
```

---

### Task 7: Verification, installer and manual handover

**Files:** none (checks only); installer output `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`.

- [ ] **Step 1: Run the checks**

In `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets` → tests 0 failed; check exit 0, no warnings.
In `app/`: `npm run build`; `node scripts/check-version.mjs` → four `ok 1.0.6`; case-insensitive search for `aria2` under `src-tauri/src` and `src` → no output.
In `app/`: `npx tauri build` → exit 0, installer built. Do not install, commit or publish.

- [ ] **Step 2: Record the manual-check handover**

1. Seeding limits: on a seeding torrent set Seed ratio limit to a value just above the current ratio → it stops when reached (phase "Saved", uploads zero); Start seeding → "Checking…" then "Seeding" and it keeps seeding past the limit; a restart keeps that manually restarted seed running; set a seed time limit (e.g. 1 minute) → stops after it; restart while over a limit (and not manually started) → not seeding; the Stop-seeding switch still wins at startup and when switched on.
2. Stop/Start seeding buttons: Stop keeps files/cache, phase Saved, uploads zero; Start checks then seeds; errors (missing cache/files) show in the panel; buttons appear only on finished torrents in the right state.
3. Start now: set Downloads at once = 1, queue two downloads, Start now on the waiting one → it runs while the other waits; later runs do not stay forced.
4. Regression: seeding switch semantics, pause/resume/cancel/remove, duplicate focus, multi-file folders, hooks/checksum/MotW.

- [ ] **Step 3: Commit (only after the user's go-ahead)**

No source files to add for this task; the previous tasks' commits cover the work (deferred by the project rule).
