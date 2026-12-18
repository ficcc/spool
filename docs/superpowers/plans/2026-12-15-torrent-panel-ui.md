# Torrent panel, pre-start window and right-click menu Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move a selected torrent's details to a full-width pane under the Torrents list, show a pre-start window for torrents instead of auto-starting them, and add a shared right-click row menu with torrent actions including remove-and-delete-files.

**Architecture:** Torrents keep following the existing pending-job/confirm-window flow. A new `torrent_preview` command resolves metadata list-only (no handle, no pieces), caches the `.torrent` atomically, and fills the pending job so the confirm window can show files/folder and send the selection back through `ConfirmRequest.onlyFiles`. The engine gets awaited delete-with-files and export helpers; the UI reuses `TorrentPanel` in a bottom pane, extends `DownloadWindow` for pending torrents, and extracts one shared `JobMenu` used by right-click and `⋮` on every row.

**Tech Stack:** Tauri 2, Rust (edition 2021), librqbit 9.1.0, React + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-panel-ui-design.md`

## Global Constraints

- librqbit 9.1.0 stays unforked; no group C features in this plan; no new crates.
- App version stays **1.0.6**; `settings.json`/`jobs.json` from earlier builds keep loading (no new persisted `Job` fields; `ConfirmRequest.onlyFiles` is request-only).
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps below are deferred; task completion is recorded in the SDD ledger with test evidence.
- Paths are relative to the `app/` repo (`G:\idman\app`); Rust commands run in `src-tauri/`, frontend commands in `app/`. Use `cargo test --locked`, `cargo check --locked --all-targets`, `npx tsc -b`, `npm run build`, `node scripts/check-version.mjs`, `npx tauri build`.
- UI copy/style follows the existing windows (no visual redesign); use existing `.panel`, `.dialog`, `.scrim`, `.notice`, `.menu`/`.menuitem` styles and add only small layout/disabled helpers where noted.
- Torrent semantics reuse existing helpers: `torrent_folder`, `torrent_paths`, `parse_bytes`, `fetch_metadata`, `resolve_metadata`, `trackers_from_bytes`, `torrent_cache_path`, `metadata_files`, `delete_from_session`, `ensure_engine`, `RECONFIGURING`.
- No `remove_dir_all` on job folders; never delete `job.dir`; never delete files not listed by the torrent metadata.
- Manual GUI checks are handed over at the end (no UI automation).

## Review Focus

1. **Empty, duplicate, stale or unknown file selection** — unchecking every file, sending an index that is not in the torrent, or stale indices from an old preview must never reach librqbit; the user gets a clear error. Pinned by Task 1's `selections_keep_known_indices_and_require_one` test and the engine selection check.
2. **Old callers/JSON without `onlyFiles`** — requests that do not mention the new field must keep meaning "all files"; non-torrent confirms must ignore it. Pinned by Task 1's `confirm_request_accepts_only_files` serde test.
3. **Preview payload shape** — file indices must be librqbit's real indices, lengths/total must add up, and the JSON the window reads must be camelCase (`infoHash`, `totalBytes`). Pinned by Task 2's `preview_serializes_camel_case_files_and_totals`.
4. **Delete targets** — deleting must remove only the torrent's listed files and empty folders, keep unrelated files and `job.dir`, and skip hostile metadata names that try to escape. Pinned by Task 3's `delete_plans_only_the_torrents_files_and_never_its_download_folder` and `deleting_removes_only_torrent_files_and_empty_folders`.
5. **A deletion target that cannot be removed** — a locked file or a directory sitting where a file belongs must be reported and must not stop the other deletions; other files still go and the job is still removed. Pinned by Task 3's `deleting_reports_a_file_that_cannot_be_removed_and_continues`.

---

### Task 1: Selection validation and `onlyFiles` in the confirm request

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`
- Modify: `src-tauri/src/core.rs`
- Modify: `src-tauri/src/engine_torrent.rs`
- Modify: `src/desktop/api.ts`

**Interfaces:**
- Consumes: existing `(usize, String, u64)` file list (`Resolved.files`/`metadata_files` shape).
- Produces: `pub(crate) fn torrent_map::normalize_selection(files: &[(usize, String, u64)], only: &[usize]) -> Result<Vec<usize>, String>`; `ConfirmRequest.only_files: Option<Vec<usize>>` (JSON `onlyFiles`); `ConfirmRequest` TS field `onlyFiles?: number[] | null`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/torrent_map.rs` `mod tests`, add:

```rust
    #[test]
    fn selections_keep_known_indices_and_require_one() {
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (2, "c.txt".to_string(), 2)];
        assert_eq!(normalize_selection(&files, &[2, 0, 2]).unwrap(), vec![0, 2]);
        assert_eq!(normalize_selection(&files, &[2]).unwrap(), vec![2]);
        assert_eq!(normalize_selection(&files, &[0, 1, 2]).unwrap_err(), "That file is not in this torrent.");
        assert_eq!(normalize_selection(&files, &[]).unwrap_err(), "Select at least one file.");
    }
```

In `src-tauri/src/core.rs` `mod tests`, add `ConfirmRequest` to the `use super::{...}` import and add:

```rust
    #[test]
    fn confirm_request_accepts_only_files() {
        let r: ConfirmRequest = serde_json::from_str(r#"{"onlyFiles":[0,2]}"#).unwrap();
        assert_eq!(r.only_files, Some(vec![0, 2]));
        let r: ConfirmRequest = serde_json::from_str("{}").unwrap();
        assert_eq!(r.only_files, None);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked normalize_selection`
Expected: FAIL to compile — `normalize_selection` not found and `ConfirmRequest` has no field `only_files`.

- [ ] **Step 3: Implement the helpers and request field**

In `src-tauri/src/torrent_map.rs`, add near the other selection/planning helpers:

```rust
/// Check a requested file selection against the torrent's real file indices: every index must
/// exist, empty is refused, duplicates are dropped and the result is sorted.
pub(crate) fn normalize_selection(files: &[(usize, String, u64)], only: &[usize]) -> Result<Vec<usize>, String> {
    let mut out: Vec<usize> = Vec::new();
    for &i in only {
        if !files.iter().any(|(index, _, _)| *index == i) {
            return Err("That file is not in this torrent.".into());
        }
        if !out.contains(&i) {
            out.push(i);
        }
    }
    if out.is_empty() {
        return Err("Select at least one file.".into());
    }
    out.sort_unstable();
    Ok(out)
}
```

In `src-tauri/src/core.rs`, add to `ConfirmRequest`:

```rust
    /// The torrent files to fetch (librqbit file indices); None = all files.
    pub only_files: Option<Vec<usize>>,
```

In `core::confirm`, before the `c.jobs.update` call add:

```rust
    if let Some(list) = &req.only_files {
        if list.is_empty() {
            return Err("Select at least one file.".into());
        }
    }
```

Inside the `c.jobs.update(id, |j| { ... })` closure add (after the existing field updates):

```rust
        if j.engine == "torrent" {
            if let Some(list) = &req.only_files {
                j.torrent.selected_files = Some(list.clone());
            }
        }
```

In `src/desktop/api.ts`, add to `export interface ConfirmRequest`:

```ts
  onlyFiles?: number[] | null;
```

In `src-tauri/src/engine_torrent.rs` `download`, right after the resolved metadata is available and before the pre-attach loop, validate the stored selection:

```rust
    let stored = jobs.get(job_id).and_then(|j| j.torrent.selected_files);
    let only_files = match stored {
        None => None,
        Some(list) => Some(torrent_map::normalize_selection(&resolved.files, &list).map_err(anyhow::Error::msg)?),
    };
```

Replace the later `let only_files = jobs.get(job_id).and_then(|j| j.torrent.selected_files);` with this binding (it is passed to `attach_or_add` as `only_files.as_deref()`), so an empty or unknown selection fails the job with a clear message before librqbit sees it.

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked`
Expected: all tests pass (0 failed); no warnings from `cargo check --locked --all-targets`.
Run in `app/`: `npx tsc -b`
Expected: exit 0.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — record completion in the ledger)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/core.rs src-tauri/src/engine_torrent.rs src/desktop/api.ts
git commit -m "feat: validate torrent file selections and carry onlyFiles in confirm"
```

---

### Task 2: Preview backend and ask-before-start flow

**Files:**
- Modify: `src-tauri/src/engine_torrent.rs`
- Modify: `src-tauri/src/core.rs`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src/desktop/api.ts`

**Interfaces:**
- Consumes: Task 1's `ConfirmRequest.only_files`/`api.confirm` type; existing `resolve_metadata`, `fetch_metadata`, `parse_bytes`, `trackers_from_bytes`, `torrent_cache_path`, `find_duplicate_job`/`claim_job_hash`, `show_in_main`, `want_view`, `open_download_window`, `cancel`, `remove`.
- Produces: `engine_torrent::{TorrentPreview, TorrentPreviewFile}` (serde camelCase); `pub async fn engine_torrent::preview(job_id: &str) -> Result<TorrentPreview, String>`; `pub fn engine_torrent::cancel_preview(job_id: &str)`; `pub(crate) fn core::focus_existing_torrent(id: &str)`; Tauri command `torrent_preview(id)`; TS `TorrentPreview`, `TorrentPreviewFile`, `api.torrentPreview(id)`; request/Explorer ask semantics.

- [ ] **Step 1: Write the failing test**

In `src-tauri/src/engine_torrent.rs` `mod tests`, add:

```rust
    #[test]
    fn preview_serializes_camel_case_files_and_totals() {
        let preview = TorrentPreview {
            name: "Pack".into(),
            info_hash: "aa11".into(),
            total_bytes: 4,
            files: vec![
                TorrentPreviewFile { index: 0, name: "a.txt".into(), length: 1 },
                TorrentPreviewFile { index: 2, name: "c.txt".into(), length: 3 },
            ],
        };
        let v = serde_json::to_value(&preview).unwrap();
        assert_eq!(v["name"], "Pack");
        assert_eq!(v["infoHash"], "aa11");
        assert_eq!(v["totalBytes"], 4);
        assert_eq!(v["files"][0]["index"], 0);
        assert_eq!(v["files"][1]["index"], 2);
        assert_eq!(v["files"][1]["length"], 3);
    }
```

- [ ] **Step 2: Run the test to verify it fails**

Run in `src-tauri/`: `cargo test --locked preview_serializes`
Expected: FAIL to compile — `TorrentPreview`/`TorrentPreviewFile` not found.

- [ ] **Step 3: Implement preview, cancellation and the ask flow**

In `src-tauri/src/engine_torrent.rs`:

- Add `use std::sync::atomic::AtomicU8` to the existing atomic import, and import `crate::jobs::{RUN...}` only if `RUN` is public; otherwise create the preview stop with `Arc::new(AtomicU8::new(0))` (`Stop` is `Arc<AtomicU8>`).
- Add the public DTOs:

```rust
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPreviewFile {
    pub index: usize,
    pub name: String,
    pub length: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPreview {
    pub name: String,
    pub info_hash: String,
    pub total_bytes: u64,
    pub files: Vec<TorrentPreviewFile>,
}
```

- Add the stop map and cancellation:

```rust
static PREVIEW_STOPS: StdMutex<BTreeMap<String, Stop>> = StdMutex::new(BTreeMap::new());

struct PreviewGuard(String);
impl Drop for PreviewGuard {
    fn drop(&mut self) {
        PREVIEW_STOPS.lock().unwrap().remove(&self.0);
    }
}

/// Stop a pending torrent's metadata preview (called when its pending job is cancelled/removed).
pub fn cancel_preview(job_id: &str) {
    if let Some(stop) = PREVIEW_STOPS.lock().unwrap().get(job_id) {
        stop.store(CANCEL, Ordering::Relaxed);
    }
}
```

- Add `pub async fn preview(job_id: &str) -> Result<TorrentPreview, String>`:
  1. Read the job; require `engine == "torrent"` and `status == Status::Pending`, else return a clear error ("That torrent is gone." / "That is not a torrent." / "This torrent has already started.").
  2. Register a preview stop token `Arc::new(AtomicU8::new(0))` under `job_id` and hold a `PreviewGuard`; call `ensure_engine(&dir)`.
  3. Resolve metadata with `resolve_metadata(&engine, &TorrentRun { url: job.url.clone(), dir: dir.clone() }, &hash_of_job, &stop)` where `hash_of_job` is the job's `info_hash` (lower-case, may be empty); map errors to `format!("{e:#}")`.
  4. If the job is gone now, return "That torrent is gone." without writing anything.
  5. Duplicate: `if let Some(existing) = torrent_map::find_duplicate_job(&jobs.snapshot(), &resolved.hash, job_id) { crate::core::focus_existing_torrent(&existing); return Err("This torrent is already in your list.".into()); }`. Then `if !claim_job_hash(&jobs, job_id, &resolved.hash) { ...same duplicate path... }`.
  6. Write the cache atomically: create the parent, write a unique temp file next to `torrent_cache_path(&resolved.hash)` (process id + nanos, as `set_trackers` does), rename onto the cache; map IO errors to `"The .torrent could not be saved: ..."`.
  7. Re-check the job exists; if it vanished, remove the cache file and return "That torrent is gone.".
  8. Update the job: `torrent.gid`/`info_hash` = hash, `torrent.name` = metadata name, `torrent.trackers = trackers_from_bytes(&resolved.bytes)`, `torrent.selected_files = None`, `size` = sum of file lengths, and `title` = name when title is empty or `"torrent"`.
  9. Return `TorrentPreview` with the name, hash, total bytes and files mapped to `TorrentPreviewFile` (real indices, metadata order).
- No handle is attached and no files are downloaded in preview.

In `src-tauri/src/core.rs`:

- Add the focus helper next to `show_in_main`/`want_view` usage:

```rust
/// Show an existing torrent job in the main window's Torrents view (duplicate detection).
pub(crate) fn focus_existing_torrent(id: &str) {
    let c = core();
    want_view("torrents");
    crate::show_in_main(c.app.clone(), id.to_string());
    let _ = c.app.emit_to("main", "show-view", "torrents");
}
```

- In `core::request`, replace `let ask = if is_torrent { false } else { req.confirm.unwrap_or(settings.ask_before_download) };` with `let ask = req.confirm.unwrap_or(settings.ask_before_download);`. Keep the probe spawn and `if !ask { confirm(...) }` behaviour; when `ask` is true the existing `open_download_window` call opens the confirm window for torrents too.
- In `core::cancel`'s pending branch, before `c.jobs.remove`, for a torrent job call `engine_torrent::cancel_preview(id)` and, when `job.torrent.name` is non-empty and `job.torrent.gid` is non-empty, `engine_torrent::forget(&job.torrent.gid)` so a preview cache is removed on window close. Do the same `cancel_preview` in `core::remove` before the existing `forget` for torrent jobs.

In `src-tauri/src/lib.rs`:

- In the cold-start `for path in &torrents` loop and the `single_instance` `.torrent` handler, change `confirm: Some(false)` to `confirm: None` (drop the field) so `ask_before_download` governs Explorer opens too.
- Add and register the command:

```rust
#[tauri::command]
async fn torrent_preview(id: String) -> Result<engine_torrent::TorrentPreview, String> {
    engine_torrent::preview(&id).await
}
```

In `src/desktop/api.ts`:

```ts
export interface TorrentPreviewFile {
  index: number;
  name: string;
  length: number;
}

export interface TorrentPreview {
  name: string;
  infoHash: string;
  totalBytes: number;
  files: TorrentPreviewFile[];
}
```

Add to the `api` object: `torrentPreview: (id: string) => call<TorrentPreview>('torrent_preview', { id }),`.

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass, 0 failed; check exit 0, no warnings.
Run in `app/`: `npx tsc -b`
Expected: exit 0.

- [ ] **Step 5: Commit (only after go-ahead; deferred — ledger)**

```bash
git add src-tauri/src/engine_torrent.rs src-tauri/src/core.rs src-tauri/src/lib.rs src/desktop/api.ts
git commit -m "feat: preview torrent metadata before starting and ask before torrent downloads"
```

---

### Task 3: Delete-with-files and export backend

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`
- Modify: `src-tauri/src/engine_torrent.rs`
- Modify: `src-tauri/src/core.rs`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src/desktop/api.ts`

**Interfaces:**
- Consumes: Task 2's `cancel_preview`; existing `metadata_files`, `parse_bytes`, `torrent_folder`, `torrent_paths`, `torrent_cache_path`, `delete_from_session`, `ensure_engine`, `existing_engine`, `signal`, `CANCEL`, `jobs.remove`, `open/download window` helpers.
- Produces: `torrent_map::{torrent_delete_plan, delete_torrent_files}`; `engine_torrent::{delete_file_list, remove_now, export_bytes}`; `core::remove_with_files(id) -> Result<(), String>`; Tauri commands `remove_torrent_with_files(id)`, `torrent_export(id)`; TS `api.removeTorrentWithFiles(id)`, `api.torrentExport(id)`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/torrent_map.rs` `mod tests`, add:

```rust
    #[test]
    fn delete_plans_only_the_torrents_files_and_never_its_download_folder() {
        let root = std::path::Path::new("C:/Downloads/Spool");
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (1usize, "sub/b.txt".to_string(), 2u64)];
        let (paths, dirs) = torrent_delete_plan(root, "Pack", &files);
        assert_eq!(paths, vec![root.join("Pack").join("a.txt"), root.join("Pack").join("sub").join("b.txt")]);
        assert!(dirs.contains(&root.join("Pack").join("sub")));
        assert!(dirs.contains(&root.join("Pack")));
        assert!(!dirs.contains(&root.to_path_buf()));
        assert_eq!(dirs[0], root.join("Pack").join("sub"));
        let single = vec![(0usize, "a.txt".to_string(), 1u64)];
        let (paths, dirs) = torrent_delete_plan(root, "a.txt", &single);
        assert_eq!(paths, vec![root.join("a.txt")]);
        assert!(dirs.is_empty());
        let hostile = vec![(0usize, "../../escape".to_string(), 1u64)];
        let (paths, _) = torrent_delete_plan(root, "Pack", &hostile);
        assert!(paths.is_empty());
    }

    #[test]
    fn deleting_removes_only_torrent_files_and_empty_folders() {
        let root = std::env::temp_dir().join(format!("spool-delete-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folder = root.join("Pack");
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::write(folder.join("a.txt"), b"a").unwrap();
        std::fs::write(folder.join("sub").join("b.txt"), b"b").unwrap();
        std::fs::write(folder.join("keep.txt"), b"k").unwrap();
        let files = vec![(0usize, "a.txt".to_string(), 1u64), (1usize, "sub/b.txt".to_string(), 2u64)];
        assert!(delete_torrent_files(&root, "Pack", &files).is_empty());
        assert!(!folder.join("a.txt").exists());
        assert!(!folder.join("sub").join("b.txt").exists());
        assert!(!folder.join("sub").exists());
        assert!(folder.join("keep.txt").exists());
        assert!(folder.exists());
        assert!(root.exists());
        std::fs::remove_file(folder.join("keep.txt")).unwrap();
        assert!(delete_torrent_files(&root, "Pack", &files).is_empty());
        assert!(!folder.exists());
        assert!(root.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deleting_reports_a_file_that_cannot_be_removed_and_continues() {
        let root = std::env::temp_dir().join(format!("spool-delete-errors-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folder = root.join("Pack");
        std::fs::create_dir_all(folder.join("locked.txt")).unwrap(); // a directory where a file belongs
        std::fs::write(folder.join("a.txt"), b"a").unwrap();
        let files = vec![(0usize, "locked.txt".to_string(), 1u64), (1usize, "a.txt".to_string(), 1u64)];
        let errors = delete_torrent_files(&root, "Pack", &files);
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("locked.txt"));
        assert!(!folder.join("a.txt").exists());
        assert!(folder.exists()); // still has the directory we could not remove
        let _ = std::fs::remove_dir_all(&root);
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked delete_plans`
Expected: FAIL to compile — `torrent_delete_plan` and `delete_torrent_files` not found.

- [ ] **Step 3: Implement the helpers and backend commands**

In `src-tauri/src/torrent_map.rs` add:

```rust
/// Files to delete for a torrent and the folders that may be removed when empty (deepest first).
/// Uses the same folder rule as the engine; never includes `job_dir` itself and skips hostile names.
pub(crate) fn torrent_delete_plan(
    job_dir: &std::path::Path,
    name: &str,
    files: &[(usize, String, u64)],
) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let names: Vec<String> = files.iter().map(|(_, n, _)| n.clone()).collect();
    let folder = torrent_folder(job_dir, name, files.len() >= 2);
    let paths = torrent_paths(&folder, &names);
    let mut dirs: Vec<PathBuf> = Vec::new();
    for path in &paths {
        let mut parent = path.parent();
        while let Some(dir) = parent {
            if dir == job_dir || !dir.starts_with(job_dir) {
                break;
            }
            if !dirs.contains(&dir.to_path_buf()) {
                dirs.push(dir.to_path_buf());
            }
            parent = dir.parent();
        }
    }
    dirs.sort_by(|a, b| b.components().count().cmp(&a.components().count()).then_with(|| a.cmp(b)));
    (paths, dirs)
}

/// Delete a torrent's files and the folders left empty; returns messages for files that failed.
/// Missing files are fine (they may never have been created); folders are removed only when empty.
pub(crate) fn delete_torrent_files(job_dir: &std::path::Path, name: &str, files: &[(usize, String, u64)]) -> Vec<String> {
    let (paths, dirs) = torrent_delete_plan(job_dir, name, files);
    let mut errors = Vec::new();
    for path in paths {
        if !path.starts_with(job_dir) {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => errors.push(format!("{}: {e}", path.display())),
        }
    }
    for dir in dirs {
        if !dir.starts_with(job_dir) || dir == job_dir {
            continue;
        }
        let _ = std::fs::remove_dir(&dir);
    }
    errors
}
```

In `src-tauri/src/engine_torrent.rs` add:

- `pub async fn delete_file_list(job_id: &str) -> Option<(String, Vec<(usize, String, u64)>)>`:
  - Read the job. If its cache file (`torrent_cache_path(gid/info_hash)`) is readable, `ensure_engine(&job.dir)`, `parse_bytes` and return `(resolved.name, resolved.files)` when the file list is non-empty.
  - Otherwise, when the job has a registered handle in `existing_engine()`, return `(job.torrent.name (fallback job.title), metadata_files(&handle))` when both are non-empty.
  - Else return `None`.
- `pub async fn remove_now(gid: &str)`: lower-case/trim; return if empty; if `existing_engine()` exists call `delete_from_session(&engine, &gid).await`; remove the cache file if `torrent_cache_path` yields one.
- `pub async fn export_bytes(job_id: &str) -> Result<Vec<u8>, String>`:
  - Read the job; use `info_hash` (fallback `gid`) lower-cased.
  - Return the cache file bytes when non-empty; else the registered handle's `torrent_bytes` metadata when non-empty; else `Err("No .torrent metadata is available for this torrent.".into())`.

In `src-tauri/src/core.rs` add:

```rust
/// Remove a torrent from the list and delete its downloaded files (torrent rows' menu action).
pub async fn remove_with_files(id: &str) -> Result<(), String> {
    let c = core().clone();
    let Some(job) = c.jobs.get(id) else {
        return Err("That torrent is gone.".into());
    };
    if job.engine != "torrent" {
        return Err("Only torrents can be removed with their files.".into());
    }
    if job.status == Status::Pending {
        engine_torrent::cancel_preview(id);
        if !job.torrent.gid.is_empty() {
            engine_torrent::remove_now(&job.torrent.gid).await;
        }
        c.jobs.remove(&[id.to_string()]);
        if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
            let _ = w.close();
        }
        return Ok(());
    }
    let file_list = engine_torrent::delete_file_list(id).await;
    if c.jobs.signal(id, CANCEL) {
        for _ in 0..50 {
            if !c.jobs.get(id).map(|j| j.is_running()).unwrap_or(false) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    let hash = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    engine_torrent::remove_now(&hash).await;
    engine_torrent::cancel_preview(id);
    let result = match file_list {
        Some((name, files)) => {
            let errors = crate::torrent_map::delete_torrent_files(std::path::Path::new(&job.dir), &name, &files);
            if errors.is_empty() {
                Ok(())
            } else {
                Err(format!("Some files could not be deleted: {}", errors.join("; ")))
            }
        }
        None => Err("The torrent's file list could not be read; its files were not deleted.".into()),
    };
    c.jobs.remove(&[id.to_string()]);
    if let Some(w) = tauri::Manager::get_webview_window(&c.app, &format!("dl-{id}")) {
        let _ = w.close();
    }
    result
}
```

In `src-tauri/src/lib.rs` add commands and register them in `generate_handler!`:

```rust
#[tauri::command]
async fn remove_torrent_with_files(id: String) -> Result<(), String> {
    core::remove_with_files(&id).await
}

#[tauri::command]
async fn torrent_export(app: AppHandle, id: String) -> Result<Option<String>, String> {
    let job = core().jobs.get(&id).ok_or_else(|| "That torrent is gone.".to_string())?;
    let bytes = engine_torrent::export_bytes(&id).await?;
    let base = if job.torrent.name.trim().is_empty() { "torrent".to_string() } else { torrent_map::clean_name(&job.torrent.name) };
    let suggested = format!("{base}.torrent");
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Save .torrent")
        .add_filter("Torrent file", &["torrent"])
        .set_file_name(suggested)
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let Some(path) = rx.await.ok().flatten() else { return Ok(None) };
    std::fs::write(&path, &bytes).map_err(|e| format!("The .torrent could not be saved: {e}"))?;
    Ok(Some(path))
}
```

(If `save_file` yields a `FilePath` whose `to_string()` is not the path, use the same conversion `pick_folder` uses; keep the `.torrent` filter and title.)

In `src/desktop/api.ts` add to `api`:

```ts
  removeTorrentWithFiles: (id: string) => call<void>('remove_torrent_with_files', { id }),
  torrentExport: (id: string) => call<string | null>('torrent_export', { id }),
```

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass (0 failed), check exit 0, no warnings.
Run in `app/`: `npx tsc -b`
Expected: exit 0.

- [ ] **Step 5: Commit (only after go-ahead; deferred — ledger)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs src-tauri/src/core.rs src-tauri/src/lib.rs src/desktop/api.ts
git commit -m "feat: remove torrent files and export .torrent from the backend"
```

---

### Task 4: Torrents view — full-width bottom details pane

**Files:**
- Modify: `src/desktop/MainWindow.tsx`
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: existing `TorrentPanel`, `TorrentsList`, `sel`.
- Produces: bottom pane markup with class `.tbottom` (Task 6 scrolls to it); no right rail for the Torrents view.

- [ ] **Step 1: Change the layout**

In `src/desktop/MainWindow.tsx`:

- Import `TorrentPanel` instead of `TorrentRail`: `import { TorrentPanel, TorrentsList } from './TorrentsView';`.
- Make `.cols` single for the Torrents view too:

```tsx
<div className={`cols ${view === 'tabs' || view === 'grab' || view === 'torrents' ? 'single' : ''}`}>
```

- Inside the main column `<div>`, after `{view === 'torrents' ? (<TorrentsList ... />) : ...}` add:

```tsx
                    {view === 'torrents' && sel && (
                      <section className="panel tbottom" aria-label="Selected torrent">
                        <TorrentPanel job={sel} settings={settings} onSettings={setSettings} />
                      </section>
                    )}
```

- Replace the right-column condition so the Torrents view has no rail:

```tsx
                  {view !== 'tabs' && view !== 'grab' && view !== 'torrents' && sel && (
                    <Rail job={sel} updateReady={Boolean(tools?.updateAvailable)} onRetryUpdate={() => setConfirmRetry(sel)} />
                  )}
```

In `src/desktop/TorrentsView.tsx`: remove the now-unused `TorrentRail` export (keep `TorrentPanel` and `TorrentsList`); keep the `TorrentPanel` internals unchanged (the download window still uses it).

In `src/desktop/desktop.css`, add near the torrent styles:

```css
.tbottom { margin-top: var(--gap); }
.tbottom .railacts { max-width: 560px; }
```

- [ ] **Step 2: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 3: Commit (only after go-ahead; deferred — ledger)**

```bash
git add src/desktop/MainWindow.tsx src/desktop/TorrentsView.tsx src/desktop/desktop.css
git commit -m "feat: show the selected torrent details in a full-width bottom pane"
```

---

### Task 5: Pre-start window for pending torrents

**Files:**
- Modify: `src/desktop/DownloadWindow.tsx`
- Modify: `src/desktop/SettingsView.tsx`

**Interfaces:**
- Consumes: Task 1's `api.confirm` `onlyFiles`; Task 2's `api.torrentPreview`, `TorrentPreview` types; existing `api.pickFolder`, `api.remove`, pending cancel/close behaviour, `settings.hideWindowAfterStart`.
- Produces: pending-torrent form inside the existing confirm window (title "Add torrent").

- [ ] **Step 1: Implement the pending-torrent form**

In `src/desktop/DownloadWindow.tsx`:

- Import `type TorrentPreview` from `./api`.
- Add state: `const [preview, setPreview] = useState<TorrentPreview | null>(null);`, `const [previewError, setPreviewError] = useState('');`, `const [previewLoading, setPreviewLoading] = useState(false);`, `const [selected, setSelected] = useState<number[]>([]);`, `const [previewTry, setPreviewTry] = useState(0);`, `const [confirmError, setConfirmError] = useState('');`.
- Add an effect that runs for a pending torrent (keyed on `id`, `job?.engine`, `job?.status`, `previewTry`):
  - reset `preview=null`, `previewError=''`, `confirmError=''`; set loading true; call `api.torrentPreview(id)`; on success (if not dead) set `preview`, `selected = p.files.map(f => f.index)`, `dir` from the existing effect stays; on failure set `previewError` to the string (or `'Could not read the torrent.'`); clear loading in both; use a `dead` flag in cleanup.
- Update the window title effect and the `TitleBar` lead/title: for a pending torrent use `'Add torrent'` instead of `'New download'`.
- Split the torrent branch:

```tsx
  if (job.engine === 'torrent' && job.status !== 'pending') {
    return frame(
      <div className="win">
        <TorrentPanel job={job} settings={settings} onSettings={setSettings} />
      </div>
    );
  }
```

  For `job.engine === 'torrent' && job.status === 'pending'`, render inside `frame(<div className="win"> ... </div>)`:
  - Header/name: use `preview?.name || job.title || 'Torrent'` plus the site/url line; total size `bytes(preview.totalBytes)` when available.
  - While `previewLoading`: a line with a spinner (`.spin`) and text `Fetching metadata…`, plus a hint that files appear when the metadata is read. Cancel is available.
  - If `previewError`: a `.notebox` with `<b>Couldn't read the torrent.</b> {previewError}` and a **Try again** button (`setPreviewError(''); setPreviewTry((n) => n + 1);`).
  - When `preview` is set: a scrollable file list using `.tscroll`/`.tpeer` rows: each row has a `<label>` with `<input type="checkbox" checked={selected.includes(f.index)} onChange=... aria-label={`Download ${f.name}`} />`, the file name (`title`), and the size (`bytes(f.length)`) on the right. Toggling adds/removes `f.index` from `selected`. Disabled while busy.
  - A summary line: `${selected.length} of ${preview.files.length} files selected · ${bytes(selectedBytes)}` (compute selected bytes).
  - The existing "Save to" field markup (Browse calls `api.pickFolder(dir)`) — reuse the same `.field`/`.joined`/`.input` structure as the normal form.
  - `confirmError` shown as a `.notebox`/alert line when the confirm fails.
  - Sticky buttons: **Cancel** (existing pending Cancel action: `void api.remove([id]); void win.close();`, ensure preview cancellation runs via backend pending-remove), spacer, **Download** primary:
    - disabled while `previewLoading`, `busy`, `!preview`, or `selected.length === 0`;
    - on click: `setBusy(true); setConfirmError('');` → call
      `api.confirm(id, { fileName: '', optionId: '', dir: dir.trim(), connections: 0, startAt: null, limit: false, checksum: '', onlyFiles: selected.length === preview.files.length ? null : [...selected].sort((a, b) => a - b) })`;
      on success `if (settings?.hideWindowAfterStart) void win.hide();`; on error `setConfirmError(typeof e === 'string' ? e : 'The torrent could not be started.')`; finally `setBusy(false)`.
    - Button label `Download` (not "Start download").
- Keep the existing "Ask me before every download" checkbox available on this form as well (same markup/behaviour as the normal form), because the confirm window currently shows it for pending downloads.

In `src/desktop/SettingsView.tsx`, find the "Ask before every download" row and add the sub-text `Torrents show their files and folder first.` under its label (keep the switch and label unchanged; match the `.l` layout used by other rows with a `<span>`).

- [ ] **Step 2: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 3: Commit (only after go-ahead; deferred — ledger)**

```bash
git add src/desktop/DownloadWindow.tsx src/desktop/SettingsView.tsx
git commit -m "feat: show a pre-start file and folder window for torrents"
```

---

### Task 6: Shared row menu, delete confirmation and panel wiring

**Files:**
- Create: `src/desktop/JobMenu.tsx`
- Modify: `src/desktop/MainWindow.tsx`
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: Task 3's `api.removeTorrentWithFiles`/`api.torrentExport`, Task 4's `.tbottom` pane, existing `TorrentPanel`/`api` job actions and `displayName`, `isRunning`.
- Produces: `JobMenu` component; right-click menu on all rows and `⋮` on Torrents rows; danger confirmation dialog; dismissible `menuError` notice; Edit-trackers opens the bottom panel editor (`editTrackersRequest?: number` on `TorrentPanel`).

- [ ] **Step 1: Create the shared menu**

Create `src/desktop/JobMenu.tsx` exporting:

```tsx
export function JobMenu(props: {
  job: Job;
  x: number;
  y: number;
  close: () => void;
  onError: (message: string) => void;
  onEditTrackers: (job: Job) => void;
  onConfirmDelete: (job: Job) => void;
})
```

Implementation requirements:

- Fixed `.menu` at top-left `x/y` clamped to the viewport (`left = clamp(8, x, innerWidth - 238)`, top clamped, `maxHeight: 'calc(100vh - 16px)'`, `overflowY: 'auto'`, `zIndex: 40`); buttons call `e.stopPropagation(); run(); close();`.
- Generic items (`job.engine !== 'torrent'`), exactly today's `RowMenu` items in the same order: `Open its window`; `Show in folder` (done); `Copy link`; `Copy page address` (when `job.pageUrl`); `Take out of the line (pause)` (queued); `Cancel download` (not done, not cancelled); `Remove from list (keeps the file)` (done) or `Remove from list` (danger style for not-done, as today).
- Torrent pending (`job.status === 'pending'`): only `Open its window`; `Copy link`; `Copy info hash` (when hash); `Cancel download`; `Remove from list`. No other torrent items.
- Torrent non-pending:
  1. `Open its window`
  2. `Pause` (running) / `Resume` (paused) / `Retry` (error or cancelled) — calls `api.pause`/`api.resume`; omitted for queued/done.
  3. `Force Start` (queued only) — `api.startNow(job.id)`.
  4. `Edit trackers…` — disabled when `isRunning(job) || job.torrent.fetchingMetadata || job.phase === 'Checking…'`; enabled calls `onEditTrackers(job)`.
  5. `Open destination folder` — `api.show(job.id)`.
  6. `Copy link` — `navigator.clipboard?.writeText(job.url)`.
  7. `Copy info hash` — when `job.torrent.infoHash || job.torrent.gid` non-empty; copies that string.
  8. `Export .torrent…` — when hash non-empty and not fetching metadata; calls `api.torrentExport(job.id)` and on rejection `onError(message)`.
  9. `Force recheck` — shown for paused or done; disabled when `job.phase === 'Checking…'`; calls `api.torrentRecheck(job.id)` catching into `onError`.
  10. `Force reannounce` — shown for done and seeding; calls `api.torrentReannounce(job.id)` catching into `onError`.
  11. `Cancel download` — when not done and not cancelled; `api.cancel(job.id)`.
  12. `Remove from list (keeps the file)` (done) or `Remove (keeps files)` — `api.remove([job.id])`.
  13. `Remove and delete files…` (danger) — when hash non-empty; calls `onConfirmDelete(job)` (does not call the API itself).
  - `onError` message fallback strings: `'The .torrent could not be saved.'`, `'Could not recheck.'`, `'Could not re-announce.'`.

- [ ] **Step 2: Wire triggers, dialog and notice in MainWindow**

In `src/desktop/MainWindow.tsx`:

- Import `JobMenu` (and keep `TorrentPanel` import). Remove the old `RowMenu` function.
- Change `menu` state to `{ id: string; x: number; y: number } | null` where `x`/`y` are the desired top-left; button anchors compute `x: Math.max(8, r.right - 230), y: r.bottom + 4`; right-click on a row passes `e.clientX, e.clientY + 4`. The window click/blur close effect stays; add `keydown` Escape to the same effect (`window.addEventListener('keydown', closeOnEscape)` with an `Escape` check).
- Add state: `const [menuError, setMenuError] = useState('');`, `const [confirmDelete, setConfirmDelete] = useState<Job | null>(null);`, `const [deleting, setDeleting] = useState(false);`, `const [trackerEdit, setTrackerEdit] = useState<{ id: string; nonce: number } | null>(null);`.
- Render the notice near `pasteError`:

```tsx
                {menuError && (
                  <div className="notice warn" role="alert">
                    <div className="txt">
                      <b>{menuError}</b>
                    </div>
                    <button className="btn text" onClick={() => setMenuError('')}>
                      Dismiss
                    </button>
                  </div>
                )}
```

- Add handlers:

```tsx
  const openTrackers = (job: Job) => {
    setView('torrents');
    setSelected(job.id);
    setTrackerEdit((t) => ({ id: job.id, nonce: (t?.nonce ?? 0) + 1 }));
    requestAnimationFrame(() => document.querySelector('.tbottom')?.scrollIntoView({ block: 'nearest' }));
  };
```

- On the normal table `<tr>`, add:
  `onContextMenu={(e) => { e.preventDefault(); setSelected(j.id); setMenu({ id: j.id, x: e.clientX, y: e.clientY + 4 }); }}`.
- Render the menu where `RowMenu` was:

```tsx
      {menu && (() => {
        const job = jobs.find((j) => j.id === menu.id);
        return job ? (
          <JobMenu
            job={job}
            x={menu.x}
            y={menu.y}
            close={() => setMenu(null)}
            onError={(message) => setMenuError(message)}
            onEditTrackers={openTrackers}
            onConfirmDelete={(j) => setConfirmDelete(j)}
          />
        ) : null;
      })()}
```

- Change the bottom-pane render from Task 4 to pass the edit request:

```tsx
                      <section className="panel tbottom" aria-label="Selected torrent">
                        <TorrentPanel
                          job={sel}
                          settings={settings}
                          onSettings={setSettings}
                          editTrackersRequest={trackerEdit?.id === sel.id ? trackerEdit.nonce : undefined}
                        />
                      </section>
```

- Add the delete confirmation dialog (near the other dialogs, before the closing component root), using the existing `.scrim`/`.dialog` pattern:

```tsx
      {confirmDelete && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="del-h">
          <div className="dialog">
            <h2 id="del-h">Delete torrent files?</h2>
            <p>
              Remove “{displayName(confirmDelete)}” and delete its downloaded files? This cannot be undone.
            </p>
            <div className="buttons">
              <button className="btn" disabled={deleting} onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <span className="spacer" />
              <button
                className="btn text danger"
                disabled={deleting}
                onClick={() => {
                  const id = confirmDelete.id;
                  setDeleting(true);
                  void api.removeTorrentWithFiles(id).then(
                    () => {
                      setDeleting(false);
                      setConfirmDelete(null);
                    },
                    (e) => {
                      setDeleting(false);
                      setConfirmDelete(null);
                      setMenuError(typeof e === 'string' ? e : 'The torrent could not be removed.');
                    },
                  );
                }}
              >
                {deleting ? 'Deleting…' : 'Delete files'}
              </button>
            </div>
          </div>
        </div>
      )}
```

- Pass a menu opener to `TorrentsList`:

```tsx
                      <TorrentsList
                        jobs={list}
                        selectedId={sel?.id ?? null}
                        onSelect={setSelected}
                        onMenu={(job, x, y) => {
                          setSelected(job.id);
                          setMenu({ id: job.id, x, y });
                        }}
                      />
```

- In `src/desktop/TorrentsView.tsx`:
  - `TorrentsList` props gain `onMenu: (job: Job, x: number, y: number) => void`.
  - Each `<tr>` gets `onContextMenu={(e) => { e.preventDefault(); onMenu(j, e.clientX, e.clientY + 4); }}`.
  - In the action cell, after the primary action button, add a `More actions` icon button:

```tsx
                  <button
                    className="icon-btn"
                    aria-label="More actions"
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      onMenu(j, Math.max(8, r.right - 230), r.bottom + 4);
                    }}
                  >
                    <Icon name="more" />
                  </button>
```

    (add the `Icon` import from `./icons` if not already imported)
  - `TorrentPanel` props gain `editTrackersRequest?: number`; add:

```tsx
  useEffect(() => {
    if (!editTrackersRequest) return;
    const list = details?.trackers?.length ? details.trackers : job.torrent.trackers;
    setTrackerDraft(list.join('\n'));
    setTrackerError('');
    setEditingTrackers(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTrackersRequest]);
```

  - Remove `TorrentRail` (unused since Task 4).

- In `src/desktop/desktop.css`, add a disabled menu style:

```css
.menuitem:disabled { opacity: .45; cursor: default; }
```

- [ ] **Step 3: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 4: Commit (only after go-ahead; deferred — ledger)**

```bash
git add src/desktop/JobMenu.tsx src/desktop/MainWindow.tsx src/desktop/TorrentsView.tsx src/desktop/desktop.css
git commit -m "feat: add the shared row menu with torrent actions and delete-with-files"
```

---

### Task 7: Verification, docs, installer and handover

**Files:**
- Modify: `docs/torrent-engine.md` (pending-preview and delete-files paragraph)
- Checks only otherwise.

**Interfaces:** none.

- [ ] **Step 1: Update the engine doc**

In `docs/torrent-engine.md`, under "How torrents live in Spool", add a paragraph covering:
- Opening a torrent creates a pending job; the confirm window previews the metadata list-only (cache written at preview, pending job filled with hash/name/trackers/size), applies the chosen folder/selection on confirm, and Cancel/Close removes the pending job and its preview cache; with "Ask before every download" off it starts straight away as before.
- Remove and delete files stops the torrent and its handle first, deletes only the files listed by the torrent metadata and folders left empty (never the download folder or unrelated files), removes the job and cache, and reports any files that could not be deleted; when the file list cannot be read no files are deleted and the notice says so.

- [ ] **Step 2: Run the full checks**

Run in `src-tauri/`:
- `cargo test --locked` → all tests pass, 0 failed (expect 76 passed; record the actual count).
- `cargo check --locked --all-targets` → exit 0, no warnings.

Run in `app/`:
- `npx tsc -b` → exit 0
- `npm run build` → exit 0
- `node scripts/check-version.mjs` → four `ok 1.0.6`
- case-insensitive search for `aria2` under both `src` and `src-tauri/src` → no output

- [ ] **Step 3: Build the installer**

Run in `app/`: `npx tauri build`
Expected: exit 0 → `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe` (includes the GeoIP resource). Do not install, commit or publish.

- [ ] **Step 4: Record the manual-check handover**

Write in the ledger (and final message) the manual checks from the spec:
1. Bottom pane: list on top, whole selected-torrent panel full width below (peers readable with client/connection/country, no right rail), selection updates it, pane gone with no torrents, other views/download window unchanged, narrow window stacks, panel actions work.
2. Pre-start window: Add .torrent file/drop/Explorer/URL/magnet/pasted magnet open the window with name and total size; `.torrent` lists files at once, magnet shows "Fetching metadata…" then files; all ticked; unchecking then Download fetches only ticked files; Save to switches folder; Cancel/X leaves no job/cache/files; all unchecked disables Download; bad/duplicate torrent shows error + Try again/Cancel (duplicate focuses existing job); switch off starts immediately; after Download the window/panel is the normal torrent panel and panel selection still changes while not done.
3. Row menu: right-click selects and opens at the pointer in Torrents and normal views; `⋮` on a Torrents row opens it; every torrent item works/is present/disabled as specified; Edit trackers switches to Torrents and opens the panel editor; recheck/reannounce update the panel; Open destination folder reveals; Copy link/info hash copies; Export .torrent saves a file with the same hash and edited trackers; Remove keeps files; Remove and delete files asks, stops the torrent, removes it and deletes only its files/empty folders (unrelated files and the download folder remain); failures show the notice; normal rows keep their old items; no C/Rename/Set location/Category/Tags entries.
4. Regressions: pause/resume/cancel/remove, seeding limits and Stop/Start seeding, per-file selection and tracker editing in the panel, recheck/reannounce, duplicate focus, multi-file folders, live settings changes, restart states.

- [ ] **Step 5: Commit (only after go-ahead; deferred — ledger)**

```bash
git add docs/torrent-engine.md
git commit -m "docs: describe torrent preview and delete-files rules"
```
