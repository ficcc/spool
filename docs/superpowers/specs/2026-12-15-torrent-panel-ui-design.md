# Torrent panel, pre-start window and right-click menu — design

**Date:** 2026-12-15
**Status:** written for the user's approval (builder check done)
**Scope:** three changes to the installed torrent UI, chosen from the user's report of the build:
the selected torrent's details move from the right rail to a full-width pane under the Torrents list;
opening a torrent shows a pre-start window with its files and a **Download** button instead of starting
straight away; rows get a right-click menu with torrent actions, including **Remove and delete files**.

This builds on the working tree after the engine swap and the three torrent-gaps plans (all uncommitted
on `feature/download-engine`). It is not group C and not the later qBittorrent-parity parts except the
pieces named below.

## Intent and why

- In the main window's Torrents view the selected torrent's whole panel (stats, Trackers, Files, Peers,
  actions) sits in the 340 px right rail. Peer rows ellipsize the IP/client/country part, and the panel
  is cramped for Files/Trackers too. The download window already shows the same panel full width, so the
  panel itself works wide.
- Opening a `.torrent` file (from Explorer, drag-drop, the Add .torrent file button, or a `.torrent`
  link/magnet) starts the download immediately: `core::request` forces `ask = false` for torrents and
  auto-confirms. The person never sees the file list, cannot choose files or the folder, and cannot just
  cancel before anything is fetched.
- A row has no right-click menu. Delete/Remove exists only in the generic `⋮` More actions menu of the
  normal table (the Torrents list has no `⋮` at all) and at the bottom of the side panel, so it is easy
  to miss and there is no torrent-style menu (qBittorrent screenshot in the report).

The result should be: the Torrents view reads comfortably at full width; every torrent can be inspected
before it starts; every row opens a clear menu at the pointer with the torrent's actions, including a
delete that also removes the downloaded files.

## Goals

1. **Torrents view layout:** list on top; the selected torrent's whole panel (`TorrentPanel`) in a
   full-width pane underneath. Selecting rows updates the pane; the pane disappears when there is no
   torrent selected; other views, the normal-download rail and the download window are unchanged.
2. **Pre-start torrent window:** when "Ask before every download" applies (default on), opening any
   torrent — Add .torrent file, drop, Explorer/single-instance, `.torrent` URL, magnet — opens the
   existing confirm window for that pending job. It reads the metadata without downloading pieces, then
   shows: name, total size, file list with checkboxes (all ticked by default, padding files excluded),
   "Save to" folder with Browse, and **Download** / **Cancel**. Download applies the chosen files and
   folder and starts the torrent. Cancel, window Close or X removes the pending job; nothing is
   downloaded or kept. With the switch off, torrents start immediately as today (no window). The panel's
   per-file checkboxes after a start keep working as now.
3. **Row menu and delete:** right-clicking anywhere on a row (Torrents list and the normal tables) selects
   it and opens one shared row menu at the pointer; the `⋮` More actions button (added to Torrents rows
   too) opens the same menu anchored to the button. Torrent rows get the torrent actions listed under
   "Menu contents"; other rows keep today's items. **Remove (keeps files)** stays; a new **Remove and
   delete files…** asks for confirmation, stops the torrent, removes the job and cache, and deletes only
   that torrent's files (never the download folder itself).

## Non-goals (this pass)

- Group C items and the screenshot entries that need them or later roadmap parts: Download in sequential
  order, Download first and last pieces first, Preview file, Category, Tags, Automatic Torrent
  Management, Torrent options.
- **Rename…** and **Set location…**: both need decisions about moving/renaming already-downloaded files;
  not in this pass.
- A resizable/collapsible split or tabs for the bottom pane; keyboard shortcuts for the menu beyond
  normal focus/Enter/Escape.
- Changing normal-download behaviour except that right-click opens the shared menu; normal rows keep
  their current actions and Remove keeps files as today.
- New settings, protocol changes, group C features, engine/queue/limit changes, jobs.json schema changes.
- App version stays **1.0.6**; no commit/push/tag/publish/install without the user's go-ahead (project
  rule); the installer is rebuilt for the final check and manual checks are handed over.

## Constraints

- Build on the existing uncommitted working tree; only the UI, `core.rs`/`lib.rs` torrent flow, and
  `engine_torrent.rs`/`torrent_map.rs` helpers needed by the above change.
- `jobs.json` from earlier builds keeps loading: no new persisted fields are needed. The pending job's
  existing `torrent.gid`/`info_hash`/`name`/`trackers`/`size` and `torrent.selected_files` are filled
  at preview/confirm; `ConfirmRequest.onlyFiles` is request-only.
- Local `.torrent` parsing, magnet metadata fetch and file indexing already exist in
  `engine_torrent.rs` (`resolve_metadata`, `fetch_metadata`, `parse_bytes`, `list_only_options`,
  `Resolved.files` with real librqbit indices). Reuse them; do not add a second parser.
- Selection semantics stay as in Plan 3: `None` = all files; indices are librqbit's file indices;
  padding files are hidden; at least one file must stay selected.
- Folder rules stay as today: multi-file torrents go to `<job.dir>/<clean_name(name)>/`, single-file to
  `<job.dir>/<name>` (`torrent_map::torrent_folder` / `torrent_paths`).
- The window close behaviour in `lib.rs` already cancels a pending download on Destroyed; reuse it
  rather than adding a second close path.
- No new crates. CSS additions stay with the existing styles and voice; no visual redesign.
- Tests: Rust unit tests for pure helpers; TypeScript build; manual GUI checks handed over.

## Approaches considered

The user picked these in conversation.

- **Details placement — A chosen:** in the Torrents view only, put the list on top and the selected
  torrent's whole panel in a full-width pane under it, reusing `TorrentPanel`; only that view changes and
  the download window stays as it is. B (resizable/tabbed split) was rejected as more work for the same
  need.
- **Pre-start dialog — A chosen:** reuse the existing "New download" confirm window
  (`DownloadWindow.tsx`) for pending torrents: metadata preview, file checkboxes, Save to, Download /
  Cancel. B (a new small dialog inside the main window) was rejected: torrents opened from Explorer are
  a separate window anyway and the confirm window already exists for the same purpose.
- **Row menu — A chosen:** one shared row menu opened by right-click on every row and by the `⋮`
  button; torrent rows get the torrent actions, other rows keep today's items. B (a torrent-only menu)
  was rejected as less consistent.
- One design and one implementation plan cover all three.

## Decisions made with the user

- Use approach A for all three items above.
- Torrents now follow the existing "Ask before every download" switch (default on → torrents ask;
  turning it off starts them immediately as today). No new setting.
- Menu contents for torrents are the actions Spool can do now, including **Remove** and **Remove and
  delete files**; the screenshot's group-C / later items and Rename/Set location are left out of this
  pass.
- Torrent details go to a bottom pane in the Torrents view (the whole panel, not only Peers).

## Calls I am making (check these; override any)

1. **Menu is shared by engine:** a new `JobMenu` component (or an extracted/extended version of the
   existing `RowMenu` in `MainWindow.tsx`) opens on right-click for every row and from `⋮`; torrent rows
   also get a `⋮` button in `TorrentsList` (today only the normal table has one). The menu selects the
   row it was opened on.
2. **Torrent menu items and when they show** (state-inapplicable items are omitted; an item is disabled
   only where noted):
   - Open its window — always, first in the menu (today's generic menu starts with it; torrents still
     have their own window).
   - Pause (running) / Resume (paused) / Retry (error or cancelled) — same action as the row's primary
     button; the primary label stays on the row.
   - Force Start (queued only) — calls the existing `start_now` (Plan 2). Not offered for paused, as
     agreed in the approved summary.
   - Edit trackers… — shown for non-pending torrents; disabled while running or fetching metadata (and
     while an action is busy/checking). Choosing it switches to the Torrents view, selects the job,
     scrolls the bottom pane into view and opens that panel's tracker editor (draft loaded from the
     current trackers). It does not add a second editor.
   - Open destination folder — uses the existing reveal behaviour (`api.show`).
   - Copy link; Copy info hash (only when `torrent.infoHash`/`gid` is non-empty).
   - Export .torrent… — shown for non-pending torrents when a hash is known and metadata is not
     fetching; new command described below. If metadata is unavailable the command returns a clear
     error shown in the notice.
   - Force recheck — shown for paused or done torrents; disabled while the job is in `Checking…` (or
     the panel has an action in flight); calls the existing `torrent_recheck`.
   - Force reannounce — shown for done + seeding torrents; calls the existing `torrent_reannounce`.
   - Cancel download — for not-done, not-cancelled, not-pending torrents (same as today's generic item);
     pending torrents are cancelled from their window.
   - Remove (keeps files) — existing `api.remove([id])`.
   - Remove and delete files… — shown for non-pending torrents with a known hash, opens a confirmation
     dialog; implemented by the new delete-with-files command.
   **Pending torrents** (they appear only in the Downloading view's table; the Torrents view keeps
   hiding pending jobs) get only the common items that make sense: Open its window, Copy link, Copy info
   hash when the hash is known, Cancel download, Remove from list. Edit trackers…, Export .torrent…,
   Open destination folder, Force Start, Force recheck/reannounce, Pause/Resume and Remove and delete
   files are omitted while pending: there is no handle or finished metadata yet, and an Edit-trackers
   request would switch to a Torrents list in which the pending job is not present (the bottom pane
   would show another job). Cancel/Close/Remove on the pending window is how a pending torrent is
   dropped.
   Non-torrent rows keep exactly today's items (Open its window, Show in folder when done, Copy link,
   Copy page address when present, Take out of the line (pause) when queued, Cancel download, Remove from
   list). Order: common items in today's order, then the state-specific ones as above.
3. **Menu errors:** actions that return a `Result` (export, remove-and-delete, recheck/reannounce when
   called from the menu) catch their error and show a dismissible notice at the top of the main view
   (same visual as the existing `pasteError` notice). The panel's own `actionError` still covers the
   panel buttons. No new toast system.
4. **Preview is a pending-job step, not a download:** a new `torrent_preview(id)` command is called by
   the confirm window when it shows a pending torrent. It resolves the metadata without attaching a
   handle or downloading pieces, writes the cached `.torrent` atomically (unique temp file), fills the
   pending job's `torrent` name/hash/trackers/size and returns the file list. The start path then finds
   the cached bytes, so the metadata is not fetched twice.
5. **Preview cancellation:** the preview runs with a per-job stop token. Cancel/Remove or closing the
   window signals it; a preview that finishes after the job is gone does not write the cache or touch the
   job. The pending job's cancel/remove also drops the cached `.torrent` the preview wrote (same cache
   path Remove already deletes). No handle exists to stop for a pending preview.
6. **Confirm carries the selection:** `ConfirmRequest` gains `only_files: Option<Vec<usize>>`
   (camelCase `onlyFiles`, serde default). `core::confirm` stores it on a torrent job and rejects an
   empty list with "Select at least one file."; non-torrent jobs ignore it. Before the engine attaches,
   the selection is checked against the resolved files (all indices must exist; empty/unknown is an
   error); `None` means all files. The dialog sends `null` when every file is ticked, otherwise the
   sorted selected indices. Existing `set_files`/panel selection validation stays as it is.
7. **Copy/Cancel labels and dialogs:** the delete confirmation is a small scrim/dialog in the main
   window (existing `.scrim`/`.dialog` styles): "Remove “<name>” and delete its downloaded files? This
   cannot be undone." with Cancel and a danger **Delete files** button. Force Start uses the existing
   `api.startNow`; no new queue behaviour.
8. **Delete files only what the torrent owns:** paths come from the torrent metadata (live handle
   metadata or the cached `.torrent` parsed list-only); reuse `torrent_folder`/`torrent_paths` so the
   layout matches the engine. Delete only files that exist; then remove folders that became empty, from
   the deepest up, **never** `job.dir` itself; files the person put into the folder are left alone. If
   metadata cannot be obtained (no live handle and no readable cached `.torrent`), delete **no** files:
   remove the torrent from the list and its cache as asked, and return a clear error notice saying its
   files could not be identified, so nothing was deleted. (The recorded `job.paths` for a torrent holds
   only the first path, so it cannot stand in for the full file list.) If some file cannot be deleted,
   the job and cache are still removed (the torrent is stopped first) and the notice lists what failed.
9. **Stopping before deleting:** the delete command signals a running download to stop and removes the
   session handle synchronously (new awaited `engine_torrent` helper) before touching files; the
   seeding poller exits because the hash leaves the registry/job. This is separate from the existing
   fire-and-forget `forget()` used by Remove (keeps files) so no writer can recreate pieces mid-delete.
10. **Bottom pane styling:** the pane is a `.panel` under the list (`.cols.single` for the Torrents view),
    reusing `TorrentPanel`; add a small wrapper class (e.g. `.tbottom`) with the gap above, and cap the
    action grid width so the buttons do not stretch across the whole window. Keep the existing scroll
    heights for Files/Trackers/Peers; full width fixes the peer truncation. On narrow screens it simply
    stacks (existing responsive rules).
11. **Copy changes:** the pending torrent window's title bar says "Add torrent" instead of "New
    download"; the Settings `Ask before every download` row gains the sub-text "Torrents show their
    files and folder first." (label unchanged). Panel copy stays as is.
12. **Docs:** extend `docs/torrent-engine.md` "How torrents live in Spool" with a short paragraph on
    pending preview (metadata cached at preview, selection/folder confirmed before the handle is
    added, cancel removes the pending job and its cache) and the file-deletion rule (torrent files plus
    empty folders, never the download folder). No new doc.

## How it works

### 1. Torrents view: detail panel at the bottom

`MainWindow.tsx` currently renders `.cols` as a two-column grid with the list and (for the Torrents view)
`<TorrentRail>` in the right column. Change:

- When `view === 'torrents'`, `.cols` gets `single` (it already does for `tabs`/`grab`), and the main
  column contains `<TorrentsList …/>` followed, when `sel` is set, by a full-width
  `<section className="panel tbottom" aria-label="Selected torrent">` wrapping the existing
  `TorrentPanel job={sel} settings={settings} onSettings={setSettings}`. The Torrents view no longer
  renders a right rail; the right rail stays for other views (normal `Rail`).
- `sel` for the Torrents view already resolves to a job in the filtered list, so the pane follows the
  selection and disappears when the list is empty. Selecting a row, including with the new right-click,
  updates it in place. The download window keeps rendering `TorrentPanel` directly (no rail/bottom
  wrapper).
- `TorrentsView.tsx`: `TorrentPanel` gets the optional tracker-editor request prop described below; the
  existing `TorrentRail` wrapper is no longer used by the main window (it may be removed or kept only if
  still needed; do not leave a dead component without a use).
- CSS: add `.tbottom` (top margin/gap and full width; use existing `.panel` background/padding) and keep
  the action grid compact (e.g. `.tbottom .railacts { max-width: 560px; }` or an auto-fit variant). No
  changes to the Peers/Trackers/Files rows themselves; the extra width removes the IP/client/country
  ellipsis. The existing `max-height: 160px` scroll areas stay, so the page does not grow unboundedly.

### 2. Pre-start window for torrents

**Entry points:** all torrent entry points already go through `core::request` (Add .torrent file button
`addTorrentFile`, drag-drop in `MainWindow.tsx`, `.torrent` URL/magnet pasted or from the extension, and
`lib.rs`'s argv/single-instance Explorer opens). Change:

- In `core::request`, stop forcing `ask = false` for torrents: `let ask = req.confirm.unwrap_or(settings.ask_before_download);`
  for every job. The existing probe spawn stays; it auto-confirms only when `!ask`. When `ask` is true,
  `open_download_window` is called as it is for normal downloads.
- In `lib.rs`, the cold-start argv loop and the single-instance `.torrent` handler currently pass
  `confirm: Some(false)`. Drop that field (or pass `None`) so the switch decides; Explorer opens then
  show the window too. (`core::request` still opens/focuses the main window and the Torrents view as it
  does today.)
- Nothing else changes for `ask_before_download == false`: the pending job probes ready, auto-confirms
  and `start` runs the existing download path (metadata resolved there, all files, panel checkboxes
  remain available as in Plan 3).

**Pending job + preview:** the request already creates a Pending torrent job before anything starts.
When the confirm window opens for a pending torrent it calls the new command
`torrent_preview(id)` (Tauri `Result<TorrentPreview, String>`):

- `engine_torrent::preview(job_id)` reads the job (must be `engine == "torrent"` and `status == Pending`).
  It ensures the engine using `job.dir` (metadata parsing needs a `Session`; no handle is attached), and
  resolves the metadata through the existing functions:
  - cached bytes first (when the job already has a hash and a cache file);
  - local `.torrent` path via `std::fs::read` + `parse_bytes`;
  - magnet/`.torrent` URL via the existing stop-aware `fetch_metadata` (list-only; no pieces fetched).
  A preview-specific stop token (per job id, registered in `engine_torrent`) is passed to the wait so a
  cancelled pending job stops the magnet wait promptly; `engine_torrent::cancel_preview(job_id)` signals
  it. `core::cancel`'s Pending branch and `core::remove` (for a pending torrent) call this before the job
  is dropped; closing the window already routes to `core::cancel` for Pending jobs.
- On success: if the job is gone, return "That torrent is gone." without writing anything. Duplicate
  check: if another job in `jobs.json` has the hash (`find_duplicate_job`, excluding self), focus that
  existing job in the main window / Torrents view (same helper `request` uses for known-hash duplicates)
  and return `Err("This torrent is already in your list.")`; do not write the cache or start.
  Otherwise write the cache atomically (`torrent_cache_path(hash)`; unique temp + rename, as
  `set_trackers` does), then update the pending job: `torrent.gid` and `info_hash` = hash,
  `torrent.name` = metadata name, `torrent.trackers` = flattened announce list from the bytes,
  `torrent.selected_files = None`, `size` = sum of file lengths (for the dialog/list), and `title` if
  empty/placeholder. (Order: write cache, then check the job exists again and update; if the job
  vanished after the cache write, remove the cache and return gone.) No phase change beyond the pending
  "Waiting for you to start it"; `probe` stays `ready`.
- Return the preview: `TorrentPreview { name, infoHash, totalBytes, files: [{ index, name, length }] }`
  (serde camelCase). Files are the existing `Resolved.files` (real indices, padding excluded, metadata
  order).

**Cancel/close:** the pending window's Cancel button already calls `api.remove([id])` then closes; closing
the window (X/Alt-F4) triggers `lib.rs`'s Destroyed handler → `core::cancel` for Pending. Both stop the
preview (above), remove the pending job, and delete the cached `.torrent` if the preview wrote one (the
existing pending-torrent removal path must do this; a pending job with no hash/cache has nothing to
clean). No handle exists and no pieces have been downloaded.

**Confirm window UI (`DownloadWindow.tsx`):** the torrent branch currently returns `TorrentPanel` for any
torrent job. Split it:

- `job.engine === 'torrent' && job.status === 'pending'` → the new add-torrent form (reusing the window's
  header/title-bar/`frame` shell):
  - On mount / `job.id` (or a Retry click), call `api.torrentPreview(id)`; while waiting show the
    header (job title/name/url) and "Fetching metadata…" with a spinner; Cancel is available.
  - On error show the message and a **Try again** button plus Cancel (duplicate errors include the
    "already in your list" text; the existing job is focused in the main window). Clicking Try again
    re-runs preview.
  - On success show the preview name and total size, a scrollable file list with a checkbox per file
    (ticked by default; name left, size right; disabled while busy), the selected count and selected
    bytes, the "Save to" field with the existing Browse (`api.pickFolder`) behaviour, and a sticky
    **Download** button (disabled while a preview is loading, busy, or nothing is selected) and **Cancel**.
  - File checkbox state lives in the window (a Set of indices → sorted indices); all selected sends
    `onlyFiles: null`, otherwise the list. Download calls the existing `api.confirm(id, { fileName: '',
    optionId: '', dir, connections: 0, startAt: null, limit: false, checksum: '', onlyFiles })`, then
    follows the normal `hideWindowAfterStart` behaviour. Once the job starts, the same window's job
    updates move it to the `TorrentPanel` view as today.
  - Window title: for pending torrents show "Add torrent" (instead of "New download") in the title bar;
    the window label/id and open/focus logic in `lib.rs` (`dl-{id}`) stay.
- Any other torrent status → `TorrentPanel` exactly as today.

**Backend changes for confirm:** extend `ConfirmRequest` (Rust + TS) with `only_files: Option<Vec<usize>>`
(default `None`), and in `core::confirm` store it on the job when the engine is torrent; reject
`Some(empty)`. The engine's `download` validates the stored selection against `resolved.files` before
attaching (`None` = all; non-empty subset of real indices; sort/dedup) and fails the job with a clear
message if invalid; then passes it to `attach_or_add` as today (`only_files` is already passed through on
add, start seeding, startup and reload). Normal DownloadWindow's existing `start()` call passes
`onlyFiles: null` (or omits it with the optional TS field).

**Ask-before-download copy:** the Settings switch keeps its label; add the sub-text "Torrents show their
files and folder first." (SettingsView row). The confirm window's own "Ask me before every download"
checkbox stays; unchecking it affects torrents too from the next add.

### 3. Shared row menu and delete

**Triggers and component:**

- Extract the menu from `MainWindow.tsx` into a shared component (e.g. `JobMenu` in a new
  `src/desktop/JobMenu.tsx`, or an exported `RowMenu` with props) used by both row lists.
  `TorrentsList` gets an `onMenu(job, x, y)` (or renders the shared menu itself) and a `⋮` More actions
  button after the primary action; the generic table adds `onContextMenu` to its `<tr>` and passes the
  row's menu call to the same component. Right-click calls `preventDefault()`, selects that job, and
  opens the menu at the pointer; `⋮` opens at the button's bottom-right as today.
- The menu is fixed-positioned, clamped to the viewport (measure or max-height with scroll for the
  taller torrent menu), closes on outside click, window blur, Escape and scroll (as the current RowMenu
  closes on click/blur; add Escape/scroll), and keeps buttons inside the panel's `.menu`/`.menuitem`
  styles. It uses the existing `.menuitem`/`.danger` classes; add a separator style if sections are
  visually grouped (not required).
- Torrent rows get `⋮` for discoverability; the primary button stays as it is.

**Menu contents:** as listed in Call 2, built from the job snapshot (`job.engine`, status, `torrent.gid`
/ `infoHash`, `torrent.seeding`, fetching metadata, phase). Items that do not apply are omitted; an item
is disabled only for Edit trackers… (running/fetching/checking) and Force recheck (Checking…). The menu
has no busy state of its own; a clicked item closes the menu. Pending torrents show only the common
items as described in Call 2. The item selection can be a small pure TS helper (`menuItems(job)`) so
the pending/non-pending split is easy to keep right.

**Actions that already exist** wire to existing API methods: `api.pause`, `api.resume`, `api.startNow`,
`api.show`, `api.openWindow`, `api.cancel`, `api.remove`, `api.torrentRecheck`,
`api.torrentReannounce`, `navigator.clipboard.writeText`. Row selection + the bottom pane handles the
visible state; job events update the list/panel.

- **Edit trackers…**: `MainWindow` gets a small state, e.g. `trackerEditRequest: { id: string; nonce:
  number } | null` (or a ref/callback). Choosing the item sets view to `torrents`, selects the job, sets
  the request, and after render scrolls the bottom pane into view. Pass an optional
  `editTrackersRequest?: number` prop (nonce) to the bottom `TorrentPanel`; when it changes for the shown
  job, the panel opens its tracker editor with the draft from the current trackers (the same code as the
  Edit button) and clears/consumes the request. If the panel's Edit is disabled (running/fetching/
  checking) the menu item is disabled instead. The download window's `TorrentPanel` doesn't pass the prop.
- **Copy info hash:** copy `job.torrent.infoHash || job.torrent.gid`; omitted when empty.
- **Export .torrent…:** new async Tauri command `torrent_export(id: String) -> Result<Option<String>,
  String>` in `lib.rs` (uses `AppHandle` for the save dialog). It finds the job, reads the metadata bytes
  (cache file, else the live handle's metadata via an engine helper; error "No .torrent metadata is
  available for this torrent." if neither), opens a save dialog (`app.dialog().file()`, title/name
  `<name>.torrent`, `.torrent` filter, default name from the torrent, same oneshot callback pattern as
  `pick_folder`), writes the bytes if a path was chosen, and returns the path or `None` when cancelled.
  The menu catches errors into the notice. (No new file format; the cached bytes already have the
  edited trackers from Plan 3.)
- **Remove and delete files…:** new async Tauri command `remove_torrent_with_files(id: String) ->
  Result<(), String>` in `lib.rs` → a core/engine function. Flow:
  1. Read the job; it must be a torrent (non-torrent returns a clear error; the menu doesn't show it for
     them). If it is Pending, stop any preview, remove the pending job and any cache, and return (no
     files were downloaded). Otherwise:
  2. Resolve the file list **before** stopping: use the live handle's metadata when registered, else
     parse the cached `.torrent` list-only (ensure engine with `job.dir`); build the target paths with
     `torrent_folder`/`torrent_paths` (multi-file → `<job.dir>/<clean_name(name)>/…`; single-file →
     `<job.dir>/<name>`). If no metadata is available, there is no file list: skip the file deletion
     step, continue with stop/remove/cache cleanup, and return the clear "files could not be
     identified" error at the end (no files deleted).
  3. Stop and detach: if the job is running, signal `CANCEL` and wait (bounded) for its download task to
     leave the running state; then awaited-remove the session handle and registry entry (new engine
     helper, e.g. `remove_now(gid)`) and delete the cached `.torrent` (the existing forget semantics, but
     awaited so no writer remains). Stop any preview for a pending job in the same step. Seeding
     pollers exit because the hash/job is gone.
  4. Delete the target files that exist, then try to remove now-empty folders deepest-first up to but
     **not including** `job.dir`; never `remove_dir_all` the download folder or delete a file outside
     `job.dir`. Report per-file failures (collect messages).
  5. Remove the job from `jobs.json` (and close its download window if any); the files already-deleted
     result stands. If any deletion failed, return an `Err` whose message lists them; the caller shows it
     in the notice. The list entry is gone either way.
  6. A danger confirmation (Call 7) sits in front of the command; the menu item opens it; Cancel does
     nothing.
- **Remove (keeps files)**: stays `api.remove([id])` (existing semantics: forgets/cleans cache, stops
  seeding, removes the job, keeps files). For a done job the label is "Remove from list (keeps the
  file)" as in the generic menu, or "Remove (keeps files)"; keep the existing labels consistent.

**Why metadata is read before stopping:** after the handle/cache is gone there is no file list left to
delete; capturing it first makes the delete target exact.

**Error surface:** `MainWindow` gets `menuError` state rendered as a dismissible `.notice warn` at the
top (same markup as `pasteError`). Menu actions returning a promise catch and set it; actions with no
error (copy, pause/remove) need no notice. The confirmation dialog and the notice live above the fixed
menu; no new dependency.

### State, API and file summary

- **Rust types:** `TorrentPreview` + `TorrentPreviewFile` (engine_torrent, serde camelCase);
  `ConfirmRequest.only_files` (core.rs, TS mirror). No new persisted `Job` fields.
- **Rust commands (lib.rs):** `torrent_preview(id) -> Result<TorrentPreview, String>`,
  `torrent_export(id) -> Result<Option<String>, String>`, `remove_torrent_with_files(id) ->
  Result<(), String>`; registered in `generate_handler!`.
- **Engine helpers (`engine_torrent.rs`):** `preview(job_id)` (metadata resolve + cache + job fill +
  duplicate focus), `cancel_preview(job_id)`, `remove_now(gid)` (awaited session removal + cache),
  file-list resolution for a job, preview stop-token map. Reuse `resolve_metadata`/`fetch_metadata`/
  `parse_bytes`/`trackers_from_bytes`/`torrent_folder`/`torrent_paths`; add small pure helpers where a
  testable seam helps.
- **Torrent_map helpers (pure, tested):** selection normalization/validation
  (`normalize_selection(files, only) -> Result<Vec<usize>, String>` or equivalent, used before attach);
  delete plan/path checks (`torrent_delete_plan(dir, name, files) -> (files, dirs)` or similar) and file
  deletion helper with tests on a temp directory (deletes only listed files, removes empty folders,
  never removes `job.dir`, keeps unrelated files). Any preview-independent formatting stays in the UI.
- **Core (`core.rs`):** `request` ask logic and Explorer overrides; `confirm` stores/validates
  `only_files`; `cancel` Pending branch and `remove` call `cancel_preview`/drop pending torrent cache;
  helper to focus an existing duplicate job (reuse `show_in_main` + view emit); delete-with-files core
  function orchestrating engine + fs + jobs removal (keeping the file deletion testable).
- **TS (`api.ts`):** `TorrentPreview`/`TorrentPreviewFile` types; `torrentPreview`, `torrentExport`,
  `removeTorrentWithFiles` methods; `ConfirmRequest.onlyFiles`; keep `request`/`confirm`/etc.;
  `TorrentsList` props for the shared menu; `TorrentPanel` optional tracker-edit request prop;
  DownloadWindow torrent pending form; MainWindow bottom pane, shared menu, confirmation dialog,
  notice, context-menu wiring, tracker-edit request. `SettingsView` sub-text.
- **CSS (`desktop.css`):** `.tbottom` layout/action width; any menu separator/scroll class; the
  existing `.panel`/`.dialog`/`.scrim`/`.notice` styles are reused.
- **Docs:** `docs/torrent-engine.md` paragraph (Call 12). No new plan/spec besides this design.

## Edge cases and failure modes

- **Preview after cancel/remove:** job gone → no cache write/job update; the pending window gets the
  job-gone view; no handle exists.
- **Duplicate found at preview** (only possible when the hash was not known at request, e.g. a `.torrent`
  URL): focus the existing job, return the "already in your list" error, keep the dialog on its error
  state; Cancel/close cleans the pending job. No cache write.
- **Preview cannot read metadata** (bad `.torrent`, URL not a torrent, magnet with no peers yet): the
  window shows the error and Try again/Cancel; nothing has started. Magnet metadata waits indefinitely
  like a normal magnet start, but Cancel stops it; no timeout is added.
- **Metadata cache path exists from an earlier cancelled job with the same hash:** the request-level
  duplicate check excludes Cancelled jobs; preview parses the cache (same bytes) and the normal claim
  rules apply. Remove-and-delete removes only this job's cache/job; downloaded files are only those the
  metadata lists (they may be shared with the earlier cancelled job; the person asked to delete this
  torrent's files).
- **Selection:** empty list blocked in the dialog and in `core::confirm`; all-ticked sends `null`; unknown
  indices or empty stored selection fail the start with a clear error (job Error) rather than passing an
  unvalidated list to librqbit. Panel `set_files` behaviour is unchanged.
- **Folder changes before start:** `Save to` edits `job.dir` through `confirm` before `start`, so the
  engine's folder construction uses the chosen directory; cancel leaves no files/folders.
- **`ask_before_download` off / `confirm = Some(false)`:** immediate start as today; no preview, no
  window; file selection starts all files and remains editable in the panel. Explorer opens pass `None`
  so the setting governs.
- **Right-click on a row that is not in the current view/selection:** select it then open; if it is
  filtered out later the menu closes and clears.
- **Two dialogs for the same torrent:** request already reopens the existing pending window by
  URL/mode; known-hash duplicates focus the existing job; preview catches the remaining (URL) case.
- **Delete on a running/seeding job:** stop first (bounded wait), awaited handle removal, then delete;
  partial-stop timeout still proceeds to handle removal and reports any file failures. Deleting files
  while the engine still has the handle is avoided. If the job never started (pending), just removes the
  job/cache. If no metadata can be read, no files are deleted and the notice says their files could not
  be identified.
- **Delete failure:** keep the list entry removed and report which files could not be deleted; no
  `remove_dir_all` on unknown/user folders. Path components come only from the existing sanitized
  helpers; verify resolved targets stay under `job.dir` before deleting.
- **Bottom pane with no selection / empty list:** no pane. The right rail must not appear in Torrents
  view; other views unchanged. Narrow window stacks with the existing responsive CSS.
- **Edit trackers from the menu while the job is running/fetching/checking:** item disabled; while idle
  the panel editor opens with the draft; the request is consumed once so it doesn't reopen on later
  renders or selection changes (reset on job change).
- **Export with no cache but live handle metadata:** use the handle's bytes; when neither exists, show
  the error notice and do not write a file. Cancelling the save dialog is not an error.
- **Menu overflow:** taller torrent menu clamps inside the viewport (max-height + scroll or measurement);
  Escape/outside click/blur closes.

## Tests and verification

**Rust unit tests (new, in `torrent_map.rs` / `core.rs` as fits):**

- Selection: `normalize_selection` (all/partial, dedup/sort, empty error, unknown index error) against a
  file list with real indices (e.g. 0 and 2 with padding-style gaps).
- Delete plan/paths: single-file vs multi-file under a temp dir; nested files/folders; only listed files
  removed; unrelated file in the folder kept; the torrent folder removed when empty; **`job.dir` never
  removed**; a path from metadata cannot escape `job.dir`.
- Menu predicates (if extracted as a pure helper): pending torrents expose only Open its window, Copy
  link, Copy info hash, Cancel and Remove; non-pending torrents expose the torrent actions; normal jobs
  keep today's items.
- Selection validation through `ConfirmRequest`/`core::confirm` where a pure seam exists (serde default
  `onlyFiles`; empty list rejected at confirm/engine).
- Existing tests stay green (`cargo test --locked`), `cargo check --locked --all-targets` clean with no
  warnings.
- The preview (magnet/file metadata, cache write, cancel) and delete-on-disk orchestration have no
  session-free seam beyond the helpers above; they are covered by the manual checks below.

**Build checks:** `npx tsc -b`, `npm run build`, version script four `ok 1.0.6`, no aria2 references;
`npx tauri build` → `Spool_1.0.6_x64-setup.exe` for the final check (the installer includes the new
GeoIP resource as before). No install by the agent.

**Manual GUI checks (handed to the user):**

1. **Bottom pane:** Torrents view shows the list on top and the selected torrent's full panel underneath
   (full width, peers readable with client/connection/country, no right rail); clicking rows updates the
   pane; pane gone with no torrents; other views and the download window look as before; narrow window
   stacks; actions in the pane work.
2. **Pre-start window:** each entry (Add .torrent file, drop, Explorer, `.torrent` URL, magnet, pasted
   magnet) opens the confirm window with name/total size; `.torrent` shows files immediately, magnet
   shows "Fetching metadata…" then files; all files ticked; unchecking then Download starts only the
   ticked files (progress for the others stays absent); Save to switches the folder; Cancel and window X
   leave no job/cache/files; unchecking all disables Download; bad/duplicate torrent shows the error and
   Try again/Cancel (duplicate focuses the existing job); with "Ask before every download" off the
   torrent starts straight away; after Download the window/panel shows the normal torrent panel and the
   file selection can still be changed in the panel while not done.
3. **Row menu:** right-click selects the row and opens the menu at the pointer in Torrents and other
   views; `⋮` on the Torrents row opens it too; each torrent item works and is present/disabled as
   specified; Edit trackers… switches to the Torrents view and opens the panel editor; Force recheck /
   Force reannounce reflect in the panel; Open destination folder reveals; Copy link/info hash copies;
   Export .torrent saves a file that opens with the same hash and edited trackers; Remove keeps files;
   Remove and delete files asks, then stops the torrent, removes it and deletes only its files and empty
   folders (unrelated files and the download folder remain); failures show the notice; the normal rows'
   menus keep their old items; no C / Rename / Set location / Category / Tags entries appear.
4. **Regressions:** pause/resume/cancel/remove, seeding/limits and Stop/Start seeding, per-file selection
   and tracker editing in the panel, recheck/reannounce, duplicate focus, multi-file folders, live
   settings changes, restart states.

## Files likely touched

`src-tauri/src/core.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/engine_torrent.rs`,
`src-tauri/src/torrent_map.rs`, `src/desktop/api.ts`, `src/desktop/DownloadWindow.tsx`,
`src/desktop/MainWindow.tsx`, `src/desktop/TorrentsView.tsx`, `src/desktop/SettingsView.tsx`,
`src/desktop/desktop.css`, a shared menu component (new or extracted), `docs/torrent-engine.md`.
