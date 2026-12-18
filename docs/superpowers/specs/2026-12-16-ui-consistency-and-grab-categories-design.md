# Spool UI consistency, app-wide polish and Grab links categories — design

**Date:** 2026-12-16
**Status:** design for review (not yet planned or built)
**Builds on:** the current uncommitted working tree on `feature/download-engine` (d04a719 plus the torrent engine/gaps/panel/peers/speed work).
**Chosen approach:** Option 1 — one shared page layout and component cleanup within the current dark look, plus a visible format-category system in Grab links. (User picked this over a full visual refresh or screenshot-only patches.)

## Intent and why

The app works, but each screen grew its own layout and spacing, so the whole app does not look like one product:

- Settings is capped at 760px and sits hard left, leaving most of a wide window empty (`desktop.css`: `.settings { max-width: 760px }`).
- Main views live in `.canvas` (24px / 28px / 40px padding), Grab links has its own `.grab` layout (22px / 28px / 0 padding, separate 320px rail), and the download/pre-start window uses `.win` (18px / 20px / 20px). Titles, panels, toolbars and lists therefore start at different positions and have different rhythms.
- Settings and Tabs views space panels with inline `marginBottom: 14`; other views use different top margins (`listhead` 24px, `.grab .listhead` 16px, toolbar 18px, page header 20px).
- The torrent panel's action rows do not share an edge: the three primary buttons take their natural width, while the secondary row (Recheck / Reannounce / Remove) stretches further right, so the two rows look misaligned.
- Copy and counts disagree in Grab links: the filter chip says **Images**, the side panel says **Pictures**; **all checked** actually means all picked files have known sizes; the chip count (all files of a kind) and the selected count are easy to confuse.
- Grab links already classifies files into seven kinds in the Rust backend (Documents, Archives, Images, Videos, Audio, Programs, Other) and has kind chips, but only kinds present are shown, there is no exact-format level, no grouping by category, and the right panel breakdown is the only visible "system". On an image-only page you see only All/Images and it can feel like images are all Spool understands.

The goal is one consistent, intentional layout across every desktop screen, every known spacing/label/count problem fixed, and a clear category system in Grab links that works for every format, not just images. The dark true-black look, white primary pill and single orange accent stay as they are.

## Goals

1. **One shared page frame** on every desktop screen: centered, responsive, same content max width, same horizontal gutters, same vertical rhythm; page headers, panels, toolbars and lists start at the same edges. On wide screens content uses the width; it is not a narrow strip pinned left.
2. **Settings uses the width:** no 760px cap; its four panels sit in a consistent card grid — a balanced two-column layout on wide windows, a comfortable centered single column on narrower ones.
3. **Consistent components and spacing:** shared rules for page headers, panels, stack spacing, action rows and dialog footers; remove the ad-hoc per-screen padding/margins that caused the drift. Settings, Downloads, Torrents, Files/Music/Videos, Tabs, Grab links, the download/pre-start window and the Grab links window all participate.
4. **Action rows look deliberate:** the torrent panel has one full-width action row spanning the panel's content width (the same edges as the tables, inputs and lists above it); all visible actions are equally sized buttons at the same height with the same 8px gaps; primary actions come first, secondary actions next and danger Remove last/right-aligned; the normal-download rail's actions use the same 36px button sizing. (Follow-up 2026-12-16: the original two-row primary/secondary layout capped at 640px was rejected from a user screenshot — it left the action block narrower than the panel and visually inconsistent with every other section.)
5. **Grab links categorisation works for every format:** top-level categories for all seven kinds, an exact-format level inside each kind, category/format counts, a grouped list with per-group counts/sizes and select-all/none, and a right panel that uses the same names and reports accurate selection/size/checking states. Labels, singular/plural, counts and empty states are consistent.
6. **Whole-app audit:** every desktop screen and state is checked for working controls, correct wiring, missing/dead UI, consistent spacing/labels/counts, empty/loading/error states and reasonable behaviour at the main window's 960×600 minimum, the default 1320×820 size and a wide 1920px window. Concrete problems found are fixed in the same pass; anything intentionally left out is recorded.

## Non-goals

- No visual redesign: no new colours, fonts, icons or brand direction, no replacement of the dark flat style.
- No custom user-defined categories/tags and no category/tag system for normal downloads or torrents in this pass (that remains part of the later qBittorrent-parity work).
- No new download features, engines, settings fields, commands or dependencies; no download/torrent behaviour changes beyond the Grab format label described below.
- No new frontend test framework; no commit/push/tag/publish/install; app version stays **1.0.6**; existing Rust tests must stay green.
- No mobile/phone layout; the desktop minimum is 960×600.

## Anti-goals (what would count as failure)

- Centering a 760px column and calling Settings fixed while the rest of the app stays inconsistent.
- Making every screen look identical by squeezing lists into narrow cards or removing useful side information.
- Flattening all files into one undifferentiated grid and losing per-type selection, counts, sizes, search or the image/video grid view.
- Breaking existing flows: first-tick defaults, part-of-page icons starting unticked, search, grid/list persistence, Download N files across filters, torrent actions/menus, confirm/pre-start windows, keyboard focus.
- Hiding errors or checks to make the UI quieter.

## Constraints

- Tauri 2 desktop app, React + TypeScript (`src/desktop`) and one large `src/desktop/desktop.css`; the Rust backend is `src-tauri/src/grab.rs` for Grab items.
- Main window minimum 960×600, default 1320×820; Grab and download/pre-start windows are separate Tauri windows with their own `.shell`/title bar.
- No frontend unit-test harness; visual behaviour is verified by typecheck/build, code audit and the user's manual GUI pass. Backend helpers get Rust unit tests.
- `GrabItem` is also produced by the Chrome/Edge extension and stored in sessions; new fields must be additive with serde defaults so old senders/sessions still load.
- Existing uncommitted work on `feature/download-engine` must not be regressed; commits stay deferred and the SDD workspaces remain.

## Approaches

1. **Shared page layout and component cleanup (chosen):** keep the current dark identity, create one responsive page frame and shared spacing/component rules, migrate every screen to it, fix the known spacing/label/count defects, audit all screens, and build the Grab category system on the existing seven kinds. Lower risk, fixes the root cause, user can see the whole app change consistently.
2. **Full visual refresh:** the above plus new typography, card treatment, colours and icons. More aesthetically ambitious but larger, riskier and not what the user asked for when choosing this option.
3. **Screenshot-only patches:** fix the Settings width and torrent action rows, leave other screens and add a minimal category tweak. Rejected: the user explicitly wants the whole app fixed and a real format system.

## Decisions and calls

### Layout foundation

- **Page frame:** add shared layout values in `:root`: `--page-max: 1440px`, `--page-pad-x: 28px` (same as `--gutter`), `--page-pad-top: 24px`, `--page-pad-bottom: 40px`, `--rail-width: 340px`. Existing `--gap: 14px`, `--pad: 22px`, `--gutter: 28px`, radii and colours stay. (The `--actions-max: 640px` cap was removed in the 2026-12-16 follow-up.)
  - Main content (`.canvas` in the main window), Grab links (`.grab`), and dialog content (`.win`) each get `width: 100%; max-width: var(--page-max); margin-inline: auto;` and use the shared top/horizontal padding. `.canvas` keeps the bottom 40px; `.grab` uses top 24px, x 28px, bottom 0 so its list scrolls; `.win` uses 24px top, 28px sides, 40px bottom. No screen is left-pinned.
  - Keep the existing sidebar and top bar. The page frame applies inside the main pane.
  - Dialog content (`.win`) additionally gets a readable max width of 720px so confirm/pre-start forms do not stretch awkwardly if the window is widened; sticky footer negative margins use the same 28px side padding.
  - The page frame is CSS-first (shared classes/rules); no new layout component is required.
- **Page headers:** every page uses the existing `.titlerow` (with `h1` + `.finding` line and optional actions) and the existing `20px` bottom margin: main views (already), Settings, and Grab links (replace its bare `h1`/`p` with `.titlerow`). `.finding` treatment stays.
  - In Grab links the `.titlerow` spans the full page frame above the two-column content, exactly like the main window's header sits above `.cols`; it is not kept inside the left column. `.grab` becomes an outer page column containing the header and a `.grab-cols` grid (`minmax(0, 1fr) var(--rail-width)`, `gap: var(--gap)`); `.grab-left` holds only the toolbar/list, and the rail starts below the header aligned with the list. (Builder-check call.)
- **Spacing rules:** panels use `.panel` padding `18px 22px`; vertical panel stacks use a new `.stack { display: grid; gap: var(--gap); }` instead of inline `marginBottom` (direct children such as `.empty`/`.notebox` lose their own top margins inside a stack); list headers use one consistent rule across main views and Grab (`margin: 18px 0 6px`); toolbars sit directly under the page header (the header's 20px bottom margin); the page header keeps 20px below. Remove the per-screen inline panel margins from Settings and Tabs views; keep section-specific margins only where they express content grouping.
- **Side rails:** main download views use `grid-template-columns: minmax(0, 1fr) var(--rail-width)` with `gap: var(--gap)`; Grab links uses the same rail width (replacing 320px) and gap, so the left/right columns align with the rest of the app.
- **Settings layout:** delete `.settings { max-width: 760px }`. The view becomes a `.titlerow` + `.settings-grid`: four panels in DOM order (Downloading, Torrents, Browser, Updates and start-up). At window width ≥ 1480px, two equal columns with `gap: var(--gap)` and `align-items: start`; below that, one centered column inside the page frame. Panels keep their content order; no masonry. At 1920px this fills the page width with two balanced ~680px cards; at the 1320px default the single column is centered and fills the content area instead of sitting left at 760px.
- **Dialogs and pre-start window:** keep the existing window chrome/title bars, but all `.win` content uses the shared page padding and section rhythm; form fields, buttons and footnote spacing follow the shared patterns. The confirm/pre-start flows and controls do not change.

### Action rows

- `.tacts` is one full-width flex row (`width: 100%; display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px;`) containing every visible torrent-panel action in order: main action (Open/Resume/Pause, etc.), Open folder, Start/Stop seeding when applicable, Recheck when applicable, Reannounce when applicable, and danger Remove last. Every button uses `.btn` (36px height, `.danger` for Remove) with `flex: 1 1 0`, so the buttons share the row evenly and its right edge matches the panel content edge (the same right edge as the peers table, proxy input, trackers and files list). No spacer is used; Remove is naturally the last/rightmost button. At the 960×600 minimum all six buttons still fit on one row without clipping.
- (Superseded original layout, kept here for the record: `.pacts` + `.tactions` two rows capped at 640px with a spacer; the 2026-12-16 follow-up replaced them with `.tacts`.)
- The normal-download rail's `.railacts` uses the same 36px button height and 8px gap; it remains a 2-column grid inside the 340px rail. Other compact inline `.btn.sm` uses elsewhere are not part of the action-row rule.

### Copy, labels and counts

- One shared kind-label source in the frontend, used by filter chips, list group headers, right-rail lanes and empty states: **Images, Videos, Audio, Documents, Archives, Programs, Other** (never "Pictures"). The filter heading for the unfiltered list is **All files**.
- Fixed category order everywhere: **Images, Videos, Audio, Documents, Archives, Programs, Other**; the "All" chip/list category is always first. This replaces the current Documents-first order and the right rail's current size-sorted order. Only categories with matching files appear as chips; all present categories appear in the grouped list and in the right rail when selected.
- The top toolbar keeps Select all / Select none / "N of M picked" where M is the number of files currently shown (after category, format and search filtering); the right rail always reports the global selection: "N files", total size, and a status line. Selection is global and survives changing category/format/search.
- Right-rail copy: headline count **"N files"** with size; left status **"Selected"** when anything is chosen (otherwise **"Tick the files you want"**); right status **"N still checking"** when any chosen file is still checking, otherwise **"N of unknown size"** when a chosen file has no known size, otherwise **"Sizes known"** (nothing when the selection is empty). Replace the ambiguous "What you picked" / "all checked" pairing with this; checking counts in the right status refer to chosen files, while the top page line keeps its overall checking note.
- Pluralisation stays correct ("1 file"/"N files", "1 download"/"N downloads", "1 of 1 picked"); category chips and group headers always show the total matching count, and group headers also show their total size when known.
- Action labels stay as they are (Open, Open folder, Stop seeding, Start seeding, Recheck, Reannounce, Remove, Download N files, Cancel); no new labels beyond the above.

### Grab links categories in detail

- **Kinds are the source of truth:** reuse the existing Rust `kind_of_ext`/`kind_of_mime` classification and the existing TypeScript `GrabKind` union; do not redesign the kind list. Every item has one kind and one display format.
- **Exact format label:** add a `format: String` field to `GrabItem` (Rust, camelCase JSON), computed by a new pure `format_of(ext: &str) -> String` helper with Rust unit tests. It trims/lowercases the extension; **empty extension → `"Unknown"`; every non-empty extension is uppercased as-is** except the alias folds `jpeg`→`JPG`, `tif`→`TIFF`, `htm`/`html`→`HTML`, `mpg`/`mpeg`→`MPEG` (so `.xyz`→`XYZ`, `.sh`→`SH`, and HTML appears as `HTML` even though `kind_of_ext` classifies html as `other`). There is no known-format allowlist and `Unknown` can only come from a missing extension. Kind remains governed by the existing `kind_of_ext`/`kind_of_mime`; an item's kind is not changed by its format label. The field is set when the session opens and recomputed whenever the item's extension is refined by the check; old extension payloads/sessions default it safely, and the UI falls back to uppercasing `ext` or `Unknown` if it is blank. (Builder-check call.)
  - Item rows and grid metadata show the same `format` label as the chips/groups (so a `.jpeg` row reads JPG and an extensionless settled row reads Unknown). While an extensionless item is still being checked, the row keeps "type not known yet"; if the field is ever blank the UI uses the uppercased `ext`, then Unknown. File tiles still use the existing extension/kind logic. (Builder-check call.)
- **Top level:** category chips are "All N" plus each non-empty kind in fixed order with its total count. Selecting a kind resets the format selection to "All formats"; the same chip/row controls the grouped list and the right rail.
- **Format level:** when a kind is selected and it contains more than one distinct format, a second chip row shows "All formats" plus the formats present in that kind (e.g. Images → JPG 20, PNG 15, WebP 11), sorted by count descending then label. Counts are totals for the current session, independent of the search box; the list count reflects the active filters/search. Selecting a format filters to that kind+format. The format row is hidden for "All" and for kinds with only one format; the special "Unknown" format appears as a normal chip.
- **Grouped list:** the list view is grouped by category (fixed order) for every filter; with "All" there are multiple groups, with a kind or format selected there is one group. Each group header shows the label (with format suffix when a format is selected, e.g. "Images · JPG"), count and known total size, plus one toggle button ("Select all" when not all shown items in that group are picked, "Select none" when all are). Group toggles apply to the items currently shown in that group (search-aware) and do not change picks elsewhere. Groups with no matching items after search are omitted. Item rows keep their current content/layout and selection behaviour.
- **Grid view:** the existing grid/list toggle and its localStorage key stay. Grid is still offered only for Images and Videos; with a kind/format filter selected it shows a flat grid of matching items (no group headers); under "All" the list is grouped and grid is not offered. The grouped list's first-tick defaults (page-linked files ticked; part-of-page icons start unticked; failed items untick unless touched) are unchanged.
- **Right rail:** shows global selected totals and one lane per selected kind using the shared names and fixed order, with count and size; bar width remains the share of selected bytes (or equal shares when total size is zero). The existing Save to, Download at the same time and Download/Cancel controls stay where they are, using the shared spacing; the Download button uses the global chosen count.
- **Empty/search states:** "Nothing of this kind" remains for an empty category; when a search empties the active view, show "No file names match"; group headers disappear with no matches; filter chips remain visible so the user can switch back.

### App-wide audit and fixes

The implementation must walk every desktop screen/state against this checklist, fix concrete issues aligned with the decisions above, and record anything intentionally deferred. Screens/states:

- Main window: sidebar/top bar; All downloads, Downloading, Paused, Scheduled, Failed, Saved; Torrents (list, empty state, selected bottom panel, peers, done strip, primary/secondary action rows, row menu); Files, Music, Videos; Videos in my tabs and Grab links tab lists (cards/panels); Settings (all four panels, fields, switches, validation errors, engine/blocklist/listen warnings).
- Grab links window: loading/gone, empty filters, list and grid, grouped categories, format chips, right rail, save-to/download controls, errors.
- Download confirmation window and torrent pre-start window: pending/failed/metadata loading, file checkboxes, folder, Download/Cancel/Retry, sticky footer.
- Known concrete fixes already identified: the Settings width/layout; per-screen padding and inline panel margins; Grab header/list/toolbar/rail spacing and the 320→340px rail; torrent action-row widths/heights/right edge; Images/Pictures naming; "all checked" wording; selected-vs-total count clarity; the Grab category gaps above. The audit also checks working controls and handlers wiring, no dead or unreachable buttons in each state, labels/singular-plural, overflow/truncation, focus-visible outlines, error visibility, and the 960×600 minimum, 1320×820 default and 1920px wide layouts. Only issues within this design's scope are fixed; unrelated product gaps are recorded, not built.
  - Scope rule for audit findings (builder-check call): a defect fixable in the frontend/settings wiring/labels/layout (including making an existing handler reachable or showing an existing error) is fixed in this pass. A dead/broken control whose fix would need a new backend command/API, a schema change, or a change to download/torrent behaviour is **not** fixed here — it is recorded with file/line, the symptom and why it is out of scope in the plan's SDD ledger/report and summarized in the final handoff. No backend changes are authorised except the Grab `format` field/helper.

## What is left to the builder

- Exact CSS restructuring (selector grouping/renames, removing now-unused rules, migrating inline margins to `.stack`/`.settings-grid`) and the precise edit sites for each view.
- Which views need small markup changes (e.g. wrapping Grab's heading in `.titlerow`, grouping list sections, adding format chips, changing `.btn.sm` on torrent secondary actions to `.btn`).
- The format-helper tests and any minimal `grab.rs` changes needed to set/recompute `format`; no other backend changes.
- The concrete per-screen audit task list in the implementation plan and the manual verification checklist; build/typecheck/Rust-test commands and installer rebuild follow the project's existing workflow.
- No open product questions are assumed; the design's calls above (page max 1440, rail 340, actions 640, Settings two columns at ≥1480, fixed category order, format labels, group toggles, rail copy) are the builder's defaults.
