# Files-first Spool Implementation Plan

> **For agentic workers:** Implemented natively in this session (small, copy-and-layout change). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spool opens and reads as a general download manager: any link is a download, and video is one kind among others.

**Architecture:** Front-end only. The backend already routes a pasted plain-file link to its own engine (`core.rs` `request`: video mode is forced for non-audio, and `use_ytdlp` is false for file formats), so no Rust change. Edits are to the main window's sidebar, paste box, banner, top bar and empty state, and to the home page's example links.

**Tech Stack:** React + TypeScript (`src/desktop/MainWindow.tsx`), static HTML (`site/index.html`). No unit-test harness exists for these screens; verification is `tsc -b` plus the checks below.

**Spec:** `docs/superpowers/specs/2026-12-13-files-first-design.md`

## Global Constraints

- Copy stays plain and short; match the existing voice.
- No backend, engine, extension or store-build change.
- The yt-dlp version stays visible in Settings (it already is, in the yt-dlp row).

## Review Focus

- A pasted YouTube link on a machine without yt-dlp still gets the setup prompt, not a silent failure. The banner must still show once a video job is waiting.
- Removing the top-bar status must not leave the header misaligned at the narrow window width.
- The sidebar's active-view highlight still works for the reordered Kind items (the view keys do not change).

---

### Task 1: Sidebar order and paste placeholder

**Files:**
- Modify: `src/desktop/MainWindow.tsx` (sidebar `Kind` group near line 236; paste `placeholder` near line 252)

**Interfaces:**
- Consumes: the existing `nav(view, icon, label)` helper and view keys `file`, `audio`, `video` (unchanged).
- Produces: nothing new.

- [ ] **Step 1: Reorder the Kind items**

Replace the three `nav` calls in the `Kind` group so they read, in order: `nav('file', 'files', 'Files')`, `nav('audio', 'music', 'Music')`, `nav('video', 'video', 'Videos')`. Keep the `navgroup` label "Kind".

- [ ] **Step 2: Change the paste placeholder**

Set `placeholder` to `Paste any link to download`. Leave `aria-label` and the submit buttons as they are.

- [ ] **Step 3: Type-check**

Run: `npx tsc -b` (in `app/`)
Expected: exit 0, no output.

### Task 2: Video banner only when video is in play; drop the top-bar status

**Files:**
- Modify: `src/desktop/MainWindow.tsx` (top-bar `status num` div near line 261; banner condition near line 335)

**Interfaces:**
- Consumes: `tools` (`ready`, `missing`, `busy`, `message`, `ytdlpVersion`), `jobs` (each has `engine`, `status`).
- Produces: a `needsVideoTools` boolean, local to the component.

- [ ] **Step 1: Remove the top-bar status**

Delete the `<div className="status num">…</div>` block in the `<header className="top">`. The yt-dlp version already shows in Settings (`SettingsView.tsx`, the yt-dlp row), so nothing is lost.

- [ ] **Step 2: Gate the banner**

Define `const needsVideoTools = !!tools && !tools.ready && (tools.busy || jobs.some((j) => j.engine === 'ytdlp' && j.status !== 'done'));` near the other derived values. Change the banner condition from `tools && !tools.ready && tools.missing.length > 0` to `needsVideoTools && tools.missing.length > 0`.

- [ ] **Step 3: Type-check**

Run: `npx tsc -b`
Expected: exit 0.

- [ ] **Step 4: Check the case in Review Focus**

In the test copy, with tools missing, paste a YouTube link: the banner should appear once that video job is waiting. Plain-file links alone should show no banner.

### Task 3: Empty-state copy

**Files:**
- Modify: `src/desktop/MainWindow.tsx` (empty state near line 389)

- [ ] **Step 1: Reword**

Change `Paste a link above, or click Download on a video in your browser.` to `Paste any link above, or let your browser hand over a download.`

- [ ] **Step 2: Type-check**

Run: `npx tsc -b`
Expected: exit 0.

### Task 4: Home page examples lead with files

**Files:**
- Modify: `site/index.html` (the `examples` paragraph near line 72)

The hero lede already says "A free download manager", so only the example order changes.

- [ ] **Step 1: Reorder the example links**

Put the file host and the podcast first, then the live stream, and the YouTube video last. Keep the same `data-link` values and the same sentence structure: "Or try …".

- [ ] **Step 2: Check in the browser**

Serve `site/` (`preview_start` with the `spool-site` config) and confirm the examples line reads in the new order and the paste demo still works for a file link.

### Task 5: Verify and report

- [ ] **Step 1: Type-check the whole app**

Run: `npx tsc -b` and `cargo check --locked` (in `src-tauri/`).
Expected: both exit 0.

- [ ] **Step 2: Run the app in a test copy**

Start a build with `STREAMPULSE_PIPE=spooltest-files` so the user's browser tabs don't appear. Confirm the sidebar order, the paste placeholder, the header with no status text, and the empty-state copy. Paste a plain file link and confirm it downloads.

- [ ] **Step 3: Report**

List the changed files. Do not commit until the user says so.
