# UI consistency, app-wide polish and Grab links categories Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every Spool desktop screen share one centered, consistent page layout and spacing, fix the known label/count/action-row problems across the app, and give Grab links a visible category-and-format system for all file kinds.

**Architecture:** A CSS-first layout foundation (page frame, spacing tokens, `.stack`, `.settings-grid`, shared action rows) is applied screen by screen; Grab links gains a tested Rust `GrabItem.format` label and a kind/format filter, grouped list, per-group selection and matching right-rail summary. No backend changes beyond the Grab format field; no new dependencies or commands. Screens are audited inside the tasks that migrate them, with a final whole-app verification and manual checklist.

**Tech Stack:** Tauri 2, React + TypeScript (`src/desktop`), `desktop.css`, Rust (`src-tauri/src/grab.rs`), librqbit-independent UI changes.

**Spec:** `docs/superpowers/specs/2026-12-16-ui-consistency-and-grab-categories-design.md`

## Global Constraints

- Keep the current dark true-black look, white primary pill and single orange accent; no new colours, fonts, icons, frameworks or dependencies.
- App version stays **1.0.6**; project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with evidence.
- Backend changes are limited to the Grab `format` field/helper in `grab.rs`; no new commands, settings fields or download/torrent behaviour changes.
- Layout values: `--page-max: 1440px`, `--page-pad-x` = current `--gutter` (28px), top 24px, bottom 40px, `--rail-width: 340px`, `--actions-max: 640px`; existing `--gap: 14px`, `--pad: 22px`, `--gutter: 28px` stay.
- Settings uses two equal columns at window width ≥ **1480px**, one centered column below; the 760px cap is removed.
- Shared kind labels are **Images, Videos, Audio, Documents, Archives, Programs, Other** (never "Pictures"), in that fixed order with "All" first.
- `format_of(ext)`: empty/whitespace → `Unknown`; otherwise trimmed/lowercased ext uppercased, with only `jpeg`→`JPG`, `tif`→`TIFF`, `htm`/`html`→`HTML`, `mpg`/`mpeg`→`MPEG`; no allowlist, kind unchanged.
- There is no frontend unit-test harness: frontend tasks are verified by `npx tsc -b` + `npm run build` and code/manual checks recorded in the report; Rust tasks follow RED→GREEN. Manual GUI checks are the user's.
- Audit rule: frontend/settings wiring/label/layout defects are fixed here; a dead control requiring a new backend command/API, schema change or download/torrent behaviour change is recorded with file/line and why deferred in the ledger/report and final handoff.

## Review Focus

1. **Settings wide/default layout:** at 1920px Settings fills the page in two balanced columns, at the 1320px default it is one centered column (not left-pinned at 760px), and at 960×600 nothing overflows — pinned by Task 1's static checks + manual checks recorded for the final handover (no frontend harness; ledger ruling).
2. **Mixed-format Grab page with aliases and missing extensions:** `.jpeg` groups as JPG, `.html` is format HTML under kind Other, `.sh` is SH, extensionless files are Unknown, and chips, group headers and row labels agree — pinned by Task 5's `display_formats_fold_aliases_and_keep_unknown_extensions` plus Task 6's manual checks.
3. **Filters/search with selection:** selected items in hidden categories stay selected, count in the right rail and include in Download; group Select all/none affects only currently shown items of that group; chip totals, "N of M picked" and rail totals stay consistent — pinned by Task 6's manual checks.
4. **Torrent action rows in every state:** running/paused (2 primary buttons) and done seeding/not seeding (3 primary buttons) keep both rows at the same right edge, 36px buttons and Remove right-aligned; the rail actions keep 36px height — pinned by Task 3's manual checks.
5. **Existing flows at 960×600, 1320×820 and 1920px:** confirm/pre-start windows, Downloads rail, Grab loading/errors and Settings validation still fit, with sticky footers flush and no clipped/overlapping controls — pinned by Tasks 2, 4, 7 manual checks and Task 8's final checklist.

---

### Task 1: Shared layout foundation and Settings layout

**Files:**
- Modify: `src/desktop/desktop.css`
- Modify: `src/desktop/SettingsView.tsx`

**Interfaces:**
- Consumes: existing `.canvas`, `.cols`, `.panel`, `.titlerow`, `.listhead`, `.empty`, `.settings`.
- Produces: CSS tokens `--page-max`, `--page-pad-x`, `--page-pad-top`, `--page-pad-bottom`, `--rail-width`, `--actions-max`; classes `.stack`, `.settings-grid`; centered `.canvas`; updated `.cols` and `.listhead` spacing.

- [ ] **Step 1: Add the shared layout CSS**

In `src/desktop/desktop.css` `:root`, add the new tokens beside the existing spacing tokens:

```css
  --page-max: 1440px; --page-pad-x: var(--gutter); --page-pad-top: 24px; --page-pad-bottom: 40px;
  --rail-width: 340px; --actions-max: 640px;
```

Change `.canvas` to the centered frame:

```css
.canvas { width: 100%; max-width: var(--page-max); margin-inline: auto; padding: var(--page-pad-top) var(--page-pad-x) var(--page-pad-bottom); }
```

Change `.cols` to use the rail token (currently 340px hard-coded): `grid-template-columns: minmax(0, 1fr) var(--rail-width);` (keep `.cols.single`).

Change `.listhead` margin from `24px 0 6px` to `18px 0 6px`; keep the rest.

Delete the `.settings { max-width: 760px; }` rule and add:

```css
.stack { display: grid; gap: var(--gap); }
.stack > .empty, .stack > .notebox { margin-top: 0; }
.settings-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--gap); align-items: start; }
@media (min-width: 1480px) {
  .settings-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
```

Keep `.panel`, `.titlerow` and `.panel .head` rules as they are.

- [ ] **Step 2: Apply the Settings grid**

In `src/desktop/SettingsView.tsx`, keep the existing `<div className="settings">` and `.titlerow`, then wrap the four `<section className="panel">` blocks (Downloading, Torrents, Browser, Updates and start-up) in one `<div className="settings-grid">…</div>` and remove `style={{ marginBottom: 14 }}` from each section. Walk all four panels and their setting rows/validation/engine-warning blocks against the audit checklist: fix in-scope spacing/label/count issues inside the new grid (e.g. rows that no longer fit their two-column width, inconsistent row padding), and record any out-of-scope finding. Do not change settings handlers, validation rules or copy beyond what the audit checklist requires.

- [ ] **Step 3: Verify the layout change**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Static checks (run in `app/`):
- `Select-String -Path src\desktop\desktop.css -Pattern 'max-width: 760px'` → no output.
- `Select-String -Path src\desktop\SettingsView.tsx -Pattern 'marginBottom: 14'` → no output.
- `Select-String -Path src\desktop\desktop.css -Pattern '--page-max|settings-grid|\.stack'` → the new rules are present.

Record these manual checks for the final handover (do not run the GUI): Settings at 1320px is one centered full-width column with no empty left-pinned strip; at 1920px it shows two equal columns (Downloading | Torrents, Browser | Updates and start-up) with consistent gap; all fields/switches/validation work; no horizontal scroll or clipped controls at 960×600.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — record completion in the ledger)**

```bash
git add src/desktop/desktop.css src/desktop/SettingsView.tsx
git commit -m "feat: shared page frame and responsive Settings layout"
```

---

### Task 2: Main-window views spacing and stack cleanup

**Files:**
- Modify: `src/desktop/MainWindow.tsx`

**Interfaces:**
- Consumes: Task 1's centered `.canvas`, `.stack`, `.listhead` spacing.
- Produces: all main-window views sharing the frame; Tabs and Grab tabs panels stacked with `.stack` instead of inline margins.

- [ ] **Step 1: Replace inline panel margins in the main views**

In `src/desktop/MainWindow.tsx`:

- `GrabTabsView`: replace the fragment with a `<div className="stack">` around the notebox and the empty/table content; drop the inline `style={{ marginTop: 0, marginBottom: 16 }}` from the notebox. The notebox and the table/empty state then use the shared stack gap.
- `TabsView`: wrap the empty state, the mapped video-tab `<section className="panel">` blocks and the optional "Other tabs" panel in one `<div className="stack">` (replacing the outer fragment); remove `style={{ marginBottom: 14 }}` from the video-tab panels.
- Keep all handlers, copy, table markup and state logic unchanged. Do not touch `BrowserStrip`'s content or any panel internals beyond removing the listed inline margins.

- [ ] **Step 2: Audit the main-window screens**

Walk the code for the All downloads, Downloading, Paused, Scheduled, Failed, Saved, Files, Music, Videos, Videos in my tabs and Grab links tab-list views against the spec checklist. Fix only in-scope spacing/label/count issues you find (e.g. remaining ad-hoc top-level margins that break the shared header/list rhythm); record anything else with file/line under the audit-scope rule. Known expected result: every view sits inside the centered `.canvas`; page headers use `.titlerow`; list headers share the 18px top margin; panels stack with the shared gap.

- [ ] **Step 3: Verify**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Static check: `Select-String -Path src\desktop\MainWindow.tsx -Pattern 'marginBottom: 14'` → no output.
Record manual checks for the final handover: at 1320/1920px the main views align with Settings' left/right content edges; list + rail columns line up; Tabs and Grab tab panels have equal gaps; All downloads and Saved/Failed empty states still show; buttons and menus still work; no horizontal scroll at 960×600.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/MainWindow.tsx
git commit -m "fix: use shared stack spacing across main-window views"
```

---

### Task 3: Torrent action rows share one width and right edge

**Files:**
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: `--actions-max` from Task 1; existing `.pacts`, `.tactions`, `.railacts`.
- Produces: `.pacts`/`.tactions` with `width: 100%; max-width: var(--actions-max); display: flex; gap: 8px`; primary buttons `flex: 1 1 0`; torrent secondary buttons using `.btn` (36px).

- [ ] **Step 1: Update the action-row CSS**

In `src/desktop/desktop.css` replace the `.pacts`, `.tactions` rules with:

```css
.pacts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; width: 100%; max-width: var(--actions-max); }
.pacts .btn { flex: 1 1 0; }
.tactions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; width: 100%; max-width: var(--actions-max); }
```

Keep `.tactions .spacer` behavior (the danger button stays last and right-aligned). Confirm `.railacts` already uses 36px `.btn` controls in its 2-column grid; change any `.btn.sm` there to `.btn` if found (none expected), and keep its 8px gap.

- [ ] **Step 2: Use equal-height buttons in the torrent secondary row**

In `src/desktop/TorrentsView.tsx` inside `.tactions`, change the three action buttons Recheck, Reannounce and Remove from `className="btn sm"` / `className="btn sm danger"` to `className="btn"` / `className="btn danger"`. Keep the existing `.spacer`, ordering, disabled logic and handlers; do not change `.pacts` buttons or `.railacts`.

- [ ] **Step 3: Audit the Torrents view screens**

Audit the Torrents view screens (list, empty state, selected bottom panel, peers table, done strip, row menu) against the spec checklist and fix only in-scope spacing/label/count issues; record anything else under the audit-scope rule.

- [ ] **Step 4: Verify**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Static check: `Select-String -Path src\desktop\TorrentsView.tsx -Pattern 'btn sm'` → no matches inside the torrent panel actions (other components may keep compact `.btn.sm` uses).
Record manual checks for the final handover: with running/paused torrents (2 primary buttons) and done seeding/not seeding (3 primary buttons), the primary row fills evenly and ends at the same right edge as the secondary row; Recheck/Reannounce/Remove are all 36px; Remove stays right-aligned and danger-coloured; the normal-download rail actions are 36px in their two-column grid; menu and action behaviour are unchanged.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/TorrentsView.tsx src/desktop/desktop.css
git commit -m "fix: align torrent action rows and button heights"
```

---

### Task 4: Grab links page frame, shared labels

**Files:**
- Modify: `src/desktop/GrabWindow.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: Task 1 tokens, `.titlerow`, `.panel`, `.listhead`; existing `GrabKind`/`FILTERS`.
- Produces: outer `.grab` page frame with header above a `.grab-cols` grid; `KIND_NAME` with **Images** and `KIND_ORDER` for Task 6.

- [ ] **Step 1: Restructure the Grab window frame**

In `src/desktop/GrabWindow.tsx`, move the `<h1>` and `.finding` paragraph out of `.grab-left` into a `<div className="titlerow"><div>…</div></div>` directly inside `.grab`, above a new `<div className="grab-cols">` that wraps `.grab-left` and the `<aside className="panel grab-rail">`. `.grab-left` now starts with `.grab-tools` then `.grab-list`. Keep the loading/gone/skeleton early returns as they are; no selection/filter/download behavior changes in this task.

- [ ] **Step 2: Update the Grab CSS**

In `src/desktop/desktop.css` replace the `.grab`, `.grab-left`, `.grab-tools`, `.grab .listhead`, `.grab-rail` rules with these shared-frame rules (keep existing chip/search/list/rail inner rules):

```css
.grab { flex: 1; min-height: 0; width: 100%; max-width: var(--page-max); margin-inline: auto; padding: var(--page-pad-top) var(--page-pad-x) 0; display: flex; flex-direction: column; }
.grab-cols { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) var(--rail-width); gap: var(--gap); }
.grab-left { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.grab-tools { display: flex; align-items: center; gap: 10px; margin-top: 0; flex-wrap: wrap; }
.grab-rail { align-self: start; margin-bottom: var(--page-pad-bottom); }
```

Remove the old `.grab .listhead { margin-top: 16px; }` override so the shared `.listhead` margin applies. In the narrow media query replace the old `.grab { grid-template-columns: 1fr; ... }` with:

```css
@media (max-width: 900px) {
  .grab { overflow-y: auto; }
  .grab-cols { grid-template-columns: 1fr; flex: none; }
  .grab-list { overflow: visible; }
}
```

- [ ] **Step 3: Use one shared kind-label map with Images**

In `GrabWindow.tsx`, replace `KIND_NAME` and the hard-coded `FILTERS` with:

```tsx
const KIND_NAME: Record<GrabKind, string> = {
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  document: 'Documents',
  archive: 'Archives',
  program: 'Programs',
  other: 'Other',
};
const KIND_ORDER: GrabKind[] = ['image', 'video', 'audio', 'document', 'archive', 'program', 'other'];
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...KIND_ORDER.map((kind) => ({ id: kind as Filter, label: KIND_NAME[kind] })),
];
```

`KIND_EXT` and `Pic` stay as they are. The right rail still uses `KIND_NAME[kind]`; the word "Pictures" must not remain in the Grab window.

- [ ] **Step 4: Verify**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Static checks: `Select-String -Path src\desktop\GrabWindow.tsx -Pattern 'Pictures'` → no output; `Select-String -Path src\desktop\desktop.css -Pattern 'grab-cols'` → present.
Record manual checks for the final handover: Grab window header spans the page above both columns; the rail starts below the header and aligns with the list top; left/right gutters match the main window; at a narrow window the columns stack with the rail after the list; loading/gone states and all existing pick/download controls still work; chips and rail use "Images".

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/GrabWindow.tsx src/desktop/desktop.css
git commit -m "fix: move Grab links onto the shared page frame and kind names"
```

---

### Task 5: Grab item format label (Rust, tested)

**Files:**
- Modify: `src-tauri/src/grab.rs`

**Interfaces:**
- Consumes: existing `GrabItem`, `kind_of_ext`, `kind_of_mime`, grab open/check flow.
- Produces: `GrabItem.format: String` (JSON `format`), `pub(crate) fn format_of(ext: &str) -> String`; Task 6 consumes `item.format`.

- [ ] **Step 1: Write the failing test**

In `src-tauri/src/grab.rs` `mod tests`, add:

```rust
    #[test]
    fn display_formats_fold_aliases_and_keep_unknown_extensions() {
        assert_eq!(format_of("jpeg"), "JPG");
        assert_eq!(format_of("JPG"), "JPG");
        assert_eq!(format_of("jpg"), "JPG");
        assert_eq!(format_of("tif"), "TIFF");
        assert_eq!(format_of("tiff"), "TIFF");
        assert_eq!(format_of("htm"), "HTML");
        assert_eq!(format_of("html"), "HTML");
        assert_eq!(format_of("mpg"), "MPEG");
        assert_eq!(format_of("mpeg"), "MPEG");
        assert_eq!(format_of("xyz"), "XYZ");
        assert_eq!(format_of("sh"), "SH");
        assert_eq!(format_of(""), "Unknown");
        assert_eq!(format_of("  "), "Unknown");
        assert_eq!(kind_of_ext("html"), "other");
    }
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run in `src-tauri/`: `cargo test --locked display_formats_fold_aliases`
Expected: FAIL to compile — `format_of` not found (and `GrabItem` has no `format`).

- [ ] **Step 3: Implement the field, helper and updates**

In `src-tauri/src/grab.rs`:

- Add `/// Display label for this file's format (JPG, MP4, Unknown…).` `pub format: String,` to `GrabItem` after `ext` (the struct already has `#[serde(rename_all = "camelCase", default)]`, so old payloads default to empty).
- Add:

```rust
pub(crate) fn format_of(ext: &str) -> String {
    let e = ext.trim().to_ascii_lowercase();
    if e.is_empty() {
        return "Unknown".into();
    }
    match e.as_str() {
        "jpeg" => "JPG",
        "tif" => "TIFF",
        "htm" | "html" => "HTML",
        "mpg" | "mpeg" => "MPEG",
        _ => return e.to_ascii_uppercase(),
    }
    .into()
}
```

- In `open`, in the item normalization closure after `i.ext = i.ext.to_lowercase();`, set `i.format = format_of(&i.ext);`.
- In `check`, after the extension/mime resolution block (after the `if out.ext.is_empty() { … }` block and before `let by_ext = kind_of_ext(&out.ext);`), set `out.format = format_of(&out.ext);`.
- In `check`'s `update_item` closure that copies the saved result back, add `i.format = saved.format;` beside the other field copies. Leave the `format_for` helper and all download behaviour untouched.

- [ ] **Step 4: Run the tests and check**

Run in `src-tauri/`: `cargo test --locked` and `cargo check --locked --all-targets`
Expected: all tests pass, 0 failed (record the actual count; 80 before Task 5 plus the new test); check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src-tauri/src/grab.rs
git commit -m "feat: give Grab items a normalized display format label"
```

---

### Task 6: Grab links category and format system

**Files:**
- Modify: `src/desktop/api.ts`
- Modify: `src/desktop/GrabWindow.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: Task 4's `KIND_NAME`/`KIND_ORDER`/frame; Task 5's `GrabItem.format`.
- Produces: format filter state, grouped sections, per-group selection, fixed-order rail lanes and the final copy.

- [ ] **Step 1: Add the TS field**

In `src/desktop/api.ts`, add `format: string;` to `GrabItem` next to `ext`/`kind`.

- [ ] **Step 2: Implement the category/format model**

In `GrabWindow.tsx` add a format helper and state; keep `Filter` as `'all' | GrabKind`:

```tsx
const [fmt, setFmt] = useState<string | null>(null);
const formatOf = (i: GrabItem) => i.format || i.ext.toUpperCase() || 'Unknown';
```

- Category chip click sets the kind and clears the format: `setFilter(f.id); setFmt(null);`.
- Format labels for the selected kind: for `filter !== 'all'`, group `items` of that kind by `formatOf(i)` into a `Map<string, number>`, sort entries by count descending then label ascending. Render a second chip row (`className="chips grab-formats"`, `aria-label="Show format"`) only when `filter !== 'all'` and the map has more than one entry: "All formats" with `counts[filter] || 0`, then each format with its count. Clicking sets `fmt` (or `null` for All formats). Define `const activeFmt = fmt && formats.length > 1 ? fmt : null;` and use `activeFmt` everywhere below (the filter, heading, group labels and chip selected state); when the selected kind has zero or one format, no format filter is active and the row is hidden.
- `shown` adds `(filter === 'all' || (i.kind === filter && (!activeFmt || formatOf(i) === activeFmt)))` before the name/text query filter. Chip/format counts are session totals; search only narrows `shown`.
- Wrap the category chips plus the optional format row in a `<div className="grab-filters">` inside `.grab-tools` (keep the search label after it); change `.grab-tools` alignment to `align-items: flex-start` and add `.grab-filters { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; min-width: 0; }` in CSS (change `.grab-tools`'s `margin-top` stays 0).
- Group `shown` with `KIND_ORDER.filter((k) => filter === 'all' || k === filter)`; skip empty groups; each group is `{ kind, list, size, allPicked }` where `size` sums known bytes and `allPicked` is true only when every shown item in the group is in `picked`. Render one `<section className="grab-group">` per group in the list/grid area:
  - header `<div className="grab-group-head">`: left `.gl` with `<b>{KIND_NAME[g.kind]}{activeFmt ? ` · ${activeFmt}` : ''}</b>` and `<span className="num">{g.list.length} {g.list.length === 1 ? 'file' : 'files'}{g.size > 0 ? ` · ${bytes(g.size)}` : ''}</span>`; right is one toggle button `className="btn text sm"` labelled `Select all` when `!g.allPicked`, otherwise `Select none`, with `aria-label` including the category name.
  - list mode: the existing `<table className="list grablist">` markup (header `Picked / Name / Size` once per group; keep existing rows and their markup/selection/title/peek behavior) rendering `g.list`. Grid mode: the existing `.ggrid`/`.gcard` markup rendering `g.list`. `asGrid` keeps its existing condition (kind is image/video and `grid` is on); when under "All", grid is not offered and the list is grouped.
  - Group toggle function: for each shown item under that kind (already filtered by kind/format/search), add/remove its id in `picked` and mark it in `touched.current`; leave picks in other groups untouched. Top `Select all`/`Select none` keep operating on all shown items; "N of M picked" remains shown-based.
- Keep the empty states: no `shown` → existing empty block (`No file names match` when querying, otherwise `Nothing of this kind`); group headers absent.
- Replace the list heading with: `filter === 'all' ? 'All files' : activeFmt ? `${KIND_NAME[filter]} · ${activeFmt}` : KIND_NAME[filter]`. Note `filter` is a kind here (TypeScript will need narrowing or a small helper returning the label).

- [ ] **Step 3: Align the type labels and right rail**

- Replace `typeLabel(i)` with the format-consistent version:

```tsx
function typeLabel(i: GrabItem) {
  if (i.state === 'checking' && !i.ext) return 'type not known yet';
  return i.format || i.ext.toUpperCase() || 'Unknown';
}
```

Use it in the existing list subline. In the grid card metadata, show `[typeLabel(i), dims(i), sizeText(i)].filter(Boolean).join(' · ')` before the part-of-page suffix (so the format appears on cards, e.g. `JPG · 1280 × 720 · 23 KB`; failed cards keep "Can't download" and are unchanged).
- Right rail: keep global `chosen` and `total`; change `byKind` to walk `KIND_ORDER` and keep only kinds with chosen items (fixed order, not size-sorted). Render the big count as today. In `.lanes-h`, left text is `Selected` when `chosen.length > 0`, else `Tick the files you want`; right text is: if any chosen item is `state === 'checking'` → `N still checking`; else if any chosen item has no known size → `N of unknown size`; else if `chosen.length > 0` → `Sizes known`; else empty. The top page line keeps its overall `checking N…` note. Keep Save to, Download at the same time, Download/Cancel and the Download button's global count.
- Add CSS for the grouped list: `.grab-group + .grab-group { margin-top: 18px; }`, `.grab-group-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; min-height: 32px; }`, `.grab-group-head .gl { display: flex; align-items: baseline; gap: 10px; min-width: 0; flex-wrap: wrap; }`, `.grab-group-head span { color: var(--faint); font-size: 13px; }`, `.grab-group .grablist, .grab-group .ggrid { margin-top: 4px; }`.

- [ ] **Step 4: Verify**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Static check: `Select-String -Path src\desktop\GrabWindow.tsx -Pattern "Pictures|all checked|What you picked"` → no output.
Record manual checks for the final handover with a mixed page session (jpg, jpeg, png, mp4, mp3, pdf, docx, zip, 7z, exe, sh, html, no-extension; the extension sends `.sh` as kind Programs, and `.html` under Other is only observable with a non-page MIME response or a failed fetch because a server `text/html` response is dropped as a page):
  - top chips show only non-empty kinds in fixed order with totals; selecting a kind shows format chips (e.g. Images: JPG, PNG; Programs: SH; Other: HTML, Unknown) and resets to All formats when switching kinds; kinds with only one format show no format row;
  - list groups by kind on All, one group when a kind/format is selected; group headers count and size shown items and toggle only that group's shown items; search hides empty groups; header "N of M picked" uses shown items; right rail always reports the global selection in fixed kind order with accurate sizes;
  - selected files stay selected when switching category/format/search and are all included in Download N files; image/video grid stays available and flat under a kind/format filter; All uses the grouped list;
  - row/grid labels match the chips: JPEG reads JPG, `.sh` reads SH under Programs, HTML reads HTML under Other only with a non-page MIME response or a failed fetch, no-extension settled files Unknown while checking reads "type not known yet"; no "Pictures"/"all checked"/"What you picked" remains; rail status shows still checking / unknown size / Sizes known correctly;
  - an image-only page (like the user's YouTube screenshot) still shows All/Images and works; the grouped header shows 46 images/count; no regression in first-tick defaults, part-of-page unticked, download buttons, Save to or at-once controls.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/api.ts src/desktop/GrabWindow.tsx src/desktop/desktop.css
git commit -m "feat: group and filter Grab links by category and format"
```

---

### Task 7: Dialog and pre-start window frame

**Files:**
- Modify: `src/desktop/desktop.css`
- Modify: `src/desktop/DownloadWindow.tsx`

**Interfaces:**
- Consumes: Task 1 tokens; existing `.win`, `.buttons`, `.buttons.sticky`, `.field`, `.notebox`, `.obj`.
- Produces: centered `.win` page frame with shared padding; consistent dialog action/form spacing; unchanged window logic.

- [ ] **Step 1: Give `.win` the shared frame**

In `src/desktop/desktop.css` change `.win` to:

```css
.win { width: 100%; max-width: 720px; margin-inline: auto; height: 100vh; overflow-y: auto; padding: var(--page-pad-top) var(--page-pad-x) var(--page-pad-bottom); }
```

Keep `.shell > .win { flex: 1; min-height: 0; height: auto; }`. Change `.win .buttons.sticky` side margins/padding from 20px to `var(--page-pad-x)` so the sticky footer still spans the content frame:

```css
.win .buttons.sticky { position: sticky; bottom: 0; z-index: 5; margin: 18px calc(var(--page-pad-x) * -1) 0; padding: 12px var(--page-pad-x) 16px; background: var(--ground); border-top: 1px solid var(--rule); }
```

- [ ] **Step 2: Audit DownloadWindow spacing**

In `src/desktop/DownloadWindow.tsx`, audit the confirm, torrent pre-start, video setup and schedule frames. Remove inline `marginTop` overrides on `.buttons`/`.field`/`.notebox` where the shared class already provides the intended rhythm (shared `.field` 16px top, `.buttons` 18px top, `.notebox` 16px top, `.win` frame padding); keep inline styles that set widths, progress bars, colours or genuinely compact sub-layouts. Keep all controls, handlers, preview logic and sticky footer placement unchanged. Fix only in-scope spacing issues found.

- [ ] **Step 3: Verify**

Run in `app/`: `npx tsc -b` and `npm run build` — both exit 0.
Record manual checks for the final handover: normal download confirm (long/short names, options, connections stepper, sticky footer), torrent pre-start (fetching metadata, file list, all unchecked, Save to, Cancel/Retry, sticky footer), video setup and schedule frames all sit centered with equal side padding at the window's default and widened sizes; no clipped buttons or horizontal scroll; sticky footers touch the frame edge cleanly.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/desktop.css src/desktop/DownloadWindow.tsx
git commit -m "fix: use shared page frame and spacing in dialog windows"
```

---

### Task 8: Final verification, installer and handover

**Files:** none in product code; update `HANDOFF.md` manual sections and run the project's save command.

**Interfaces:** none.

- [ ] **Step 1: Run the full checks**

In `src-tauri/`: `cargo test --locked` (all pass, 0 failed; record the actual count, expected 81 = 80 prior + the Task 5 test), `cargo check --locked --all-targets` (exit 0, no warnings).
In `app/`: `npx tsc -b`, `npm run build`, `node scripts/check-version.mjs` (four `ok 1.0.6`), aria2 search under `src` and `src-tauri/src` (no output), and `npx tauri build` (background/long timeout; expected exit 0 → `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`; record size). Do not install, commit or publish.

- [ ] **Step 2: Record the audit and manual handover**

Collect the audit findings from Tasks 1–7, including any deferred out-of-scope findings with file/line and why deferred, and record them in the SDD ledger/report. Record the complete manual GUI checklist from the Review Focus items and tasks (app frame/Settings at 960×600, 1320×820 and 1920px; action rows in every torrent state; mixed-format Grab category/format/selection/search/grid/rail checks; dialog/pre-start frames; existing download/torrent/tab/settings regressions). Do not run the GUI checks yourself.

- [ ] **Step 3: Update the handoff**

Run from `G:\idman`: `.\save.bat DeepSeek "<what changed>" "<next step: install 13.67-ish MiB installer and run the UI/category manual checklist; branch/commit still pending>"`. Update the manual sections of `HANDOFF.md` (Goal, Done, Decisions, Next steps, How to verify, Open questions, Don't touch) to include this plan/spec, the shared layout values, the Settings two-column breakpoint, the Grab category/format rules and the deferred audit findings. Never edit the AUTO block. Keep the design, plan and SDD workspace uncommitted.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

No product code change in this task; nothing to commit.

## Post-delivery follow-up (2026-12-16)

The user reviewed the installed build and reported the torrent action rows still looked wrong: both rows were capped at 640px, so the action block stopped halfway across the full-width panel and the primary/secondary split left mismatched button sizes. Superseded the Task 3 two-row layout: the panel now renders one `.tacts` row spanning the full panel content width with all visible actions as equal-width 36px buttons in one line (Remove last and danger; no spacer), and `--actions-max`, `.pacts`, `.tactions` and the spacer usage were removed. Implemented inline in `src/desktop/TorrentsView.tsx` + `src/desktop/desktop.css`; `npx tsc -b`, `npm run build`, `cargo test --locked` (82 passed), `cargo check --locked --all-targets` (clean), four `ok 1.0.6`, no aria2 refs, and a rebuilt installer (14,354,425 bytes / 13.69 MiB) verified. Design updated in the same follow-up; spec/plan remain uncommitted.
