# HTTP & video connections (more parts at once) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let plain HTTP downloads and fragmented video downloads use more parallel connections (default 16, up to 32) by raising the shared connections setting and its clamps in the HTTP downloader, yt-dlp and the UI.

**Architecture:** One setting, `Settings.connections`, feeds `Job.connections` for HTTP and yt-dlp and the yt-dlp/HTTP parallel count. Raise the default from 8 to 16, add a pure `clamp_connections(n)` helper (1–32) in `settings.rs`, use it in `SettingsStore::load`/`set`, `core::request`/`confirm` and `engine_ytdlp`'s `--concurrent-fragments`, and widen the Settings options and confirm stepper to 32.

**Tech Stack:** Tauri 2, Rust (edition 2021), yt-dlp `--concurrent-fragments`, React + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-15-download-speed-design.md` (Part 2 — connections; the torrent part is `docs/superpowers/plans/2026-12-15-download-speed-torrent.md`)

## Global Constraints

- App version stays **1.0.6**; no new crates; no backend engine changes beyond the connection count.
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with test evidence.
- `settings.json` from earlier builds keeps loading: a saved `connections: 8` stays 8; a saved value outside 1–32 clamps to 32 on load/save.
- The value is shared by plain HTTP downloads (`core` + `engine_http`) and video/audio downloads (`core` + `engine_ytdlp`); no new setting.
- Paths are relative to `app/`; Rust commands run in `src-tauri/`, frontend commands in `app/`.

## Review Focus

1. **Old files and explicit values** — old settings files without the field default to 16; a saved `8` stays 8; a saved `64` clamps to 32 on load. Pinned by Task 1's `connections_default_and_clamp` and the load clamp in Task 1.
2. **Clamp boundaries** — 0 → 1, 1 → 1, 32 → 32, 64 → 32 for `clamp_connections`. Pinned by Task 1's `connections_default_and_clamp`.
3. **Per-download overrides** — a confirm with `connections: 32` is kept, not cut to 16; `0` in a request falls back to the settings value. Pinned by manual check 2 and the clamp helper tests (no session-free seam for core request/confirm; ledger ruling).
4. **yt-dlp fragment count** — the argument uses the shared clamp so `--concurrent-fragments 32` is reachable (the old limit was 16). Pinned by manual check 3 (the generated args have no test seam; ledger ruling).
5. **UI choices** — Settings offers `1 / 4 / 8 / 16 / 32`; the confirm stepper goes 1–32 and starts at the job/settings value. Pinned by manual check 1 (no frontend test harness; ledger ruling).

---

### Task 1: Connections default, clamp helper and engine clamps

**Files:**
- Modify: `src-tauri/src/settings.rs`
- Modify: `src-tauri/src/core.rs`
- Modify: `src-tauri/src/engine_ytdlp.rs`

**Interfaces:**
- Consumes: existing `Settings.connections`, `SettingsStore::load`/`set`, `core::request`/`confirm`, `engine_ytdlp`'s `--concurrent-fragments`.
- Produces: `Settings.connections` default 16; `pub(crate) const MAX_CONNECTIONS: u32 = 32`; `pub(crate) fn clamp_connections(n: u32) -> u32 { n.clamp(1, MAX_CONNECTIONS) }`; clamped values in settings load/save, request/confirm and yt-dlp args.

- [ ] **Step 1: Write the failing test**

In `src-tauri/src/settings.rs` `mod tests`, change the import to `use super::{clamp_connections, torrent_sync_needed, Settings};` and add:

```rust
    #[test]
    fn connections_default_and_clamp() {
        assert_eq!(Settings::default().connections, 16);
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!(old.connections, 8);
        assert_eq!(clamp_connections(0), 1);
        assert_eq!(clamp_connections(1), 1);
        assert_eq!(clamp_connections(8), 8);
        assert_eq!(clamp_connections(16), 16);
        assert_eq!(clamp_connections(32), 32);
        assert_eq!(clamp_connections(64), 32);
    }
```

- [ ] **Step 2: Run the test to verify it fails**

Run in `src-tauri/`: `cargo test --locked connections_default`
Expected: FAIL to compile — `clamp_connections` not found and `Settings::default().connections` is 8.

- [ ] **Step 3: Implement the helper and use 32 everywhere**

In `src-tauri/src/settings.rs`:

- Add near the top (after imports or before `Settings`):

```rust
pub(crate) const MAX_CONNECTIONS: u32 = 32;

/// Clamp a connections-per-download value to the supported 1–32 range.
pub(crate) fn clamp_connections(n: u32) -> u32 {
    n.clamp(1, MAX_CONNECTIONS)
}
```

- Change the `Default for Settings` value `connections: 8,` to `connections: 16,`.
- In `SettingsStore::load`, after the `let inner` parse, make it mutable and clamp:
  ```rust
  let mut inner: Settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
  inner.connections = clamp_connections(inner.connections);
  ```
- In `SettingsStore::set`, replace `next.connections = next.connections.clamp(1, 16);` with `next.connections = clamp_connections(next.connections);`.

In `src-tauri/src/core.rs`:

- In `request`, replace `connections: if req.connections == 0 { settings.connections } else { req.connections.min(16) },` with
  `connections: if req.connections == 0 { settings.connections } else { crate::settings::clamp_connections(req.connections) },`.
- In `confirm`, replace `j.connections = req.connections.min(16);` with `j.connections = crate::settings::clamp_connections(req.connections);`.

In `src-tauri/src/engine_ytdlp.rs`, replace `args.extend(["--concurrent-fragments".into(), run.connections.clamp(1, 16).to_string()]);` with:

```rust
    args.extend(["--concurrent-fragments".into(), crate::settings::clamp_connections(run.connections).to_string()]);
```

Check there are no remaining `.min(16)`/`.clamp(1, 16)` connection limits in `src-tauri/src` (search that term) apart from unrelated code; the save guard, request, confirm and yt-dlp arg are the only ones.

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass, 0 failed; check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — record completion in the ledger)**

```bash
git add src-tauri/src/settings.rs src-tauri/src/core.rs src-tauri/src/engine_ytdlp.rs
git commit -m "feat: raise connections per download default and ceiling to 16/32"
```

---

### Task 2: UI options for up to 32 connections

**Files:**
- Modify: `src/desktop/SettingsView.tsx`
- Modify: `src/desktop/DownloadWindow.tsx`

**Interfaces:**
- Consumes: Task 1's default 16 and 32 ceiling; existing `settings.connections`, `job.connections`, `confirm` request.
- Produces: Settings options `1 / 4 / 8 / 16 / 32`; confirm-window stepper 1–32 with default fallback 16.

- [ ] **Step 1: Update the Settings options**

In `src/desktop/SettingsView.tsx`, change `{[1, 4, 8, 16].map((n) => (` to `{[1, 4, 8, 16, 32].map((n) => (` in the "Connections per download" row. Keep the description; optionally update it to `More parts at once is usually faster; some sites allow only one.` (unchanged).

- [ ] **Step 2: Update the confirm-window stepper**

In `src/desktop/DownloadWindow.tsx`:

- Change `const [connections, setConnections] = useState(8);` to `const [connections, setConnections] = useState(16);`.
- Change the sync effect `setConnections((c) => (c === 8 ? job.connections || 8 : c));` to `setConnections((c) => (c === 16 ? job.connections || 16 : c));`.
- Change the "More connections" button `Math.min(16, c + 1)` to `Math.min(32, c + 1)`.

- [ ] **Step 3: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/SettingsView.tsx src/desktop/DownloadWindow.tsx
git commit -m "feat: offer up to 32 connections per download"
```

---

### Task 3: Verification and manual handover

**Files:** none (checks only).

**Interfaces:** none.

- [ ] **Step 1: Run the full checks**

In `src-tauri/`: `cargo test --locked` → all tests pass, 0 failed (record the actual count; the suite was 78 before this plan plus the new test); `cargo check --locked --all-targets` → exit 0, no warnings.
In `app/`: `npx tsc -b` → exit 0; `npm run build` → exit 0; `node scripts/check-version.mjs` → four `ok 1.0.6`; search `aria2` under `src` and `src-tauri/src` → no output.

- [ ] **Step 2: Build the installer**

Run in `app/`: `npx tauri build`
Expected: exit 0 → `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`. Do not install, commit or publish.

- [ ] **Step 3: Record the manual-check handover in the ledger (and final message)**

1. **Settings:** "Connections per download" shows `1 / 4 / 8 / 16 / 32`; a fresh profile has 16 selected; an old settings file with 8 still shows 8.
2. **Confirm window:** a new plain HTTP download window's stepper starts at the chosen value (16 by default), goes down to 1 and up to 32; Start sends the value; choosing 32 and downloading a large ranged file uses more parallel parts (faster where the server allows; still completes if the server throttles per connection); resume/cancel work.
3. **Video:** a fragmented video/audio download uses up to the chosen concurrent fragments (`--concurrent-fragments` up to 32); speed improves where the site supports it; non-fragmented formats are unchanged.
4. **Clamping:** values saved outside 1–32 (e.g. hand-edited 64) become 32 on load/save; 0 in a request falls back to the settings value.
5. **Regressions:** grab-links downloads, scheduled downloads, batch limits, speed limits, pause/resume, yt-dlp update/setup flows and torrents still work; no new errors in the console.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

No code change in this task; nothing to commit.
