# Torrent peers table and finished-state panel — design

**Date:** 2026-12-15
**Status:** short design for the user's approval (UI-only follow-up to the torrent panel UI plan)
**Scope:** a better Peers section and finished-torrent presentation in the torrent details panel
(`TorrentPanel`), which now lives in the full-width bottom pane of the Torrents view and in the
download window.

## Intent and why

- Peers are one dense flex line (`IP:port · client · tcp · country` vs `↓ speed ↑ speed · totals`)
  with no column headers, no alignment, and a 160 px scroll box that clips a row. In the wide bottom
  pane the middle is empty while both ends are crowded.
- A finished torrent (screenshot) shows a "Peers" heading with a bare "No peers connected yet." and
  dead space; the action grid is two columns capped at 560 px, leaving an orphan button, and `Remove`
  is a full-row centered button with the same weight as `Stop seeding`.

Expected result: peers read like a proper table; a finished torrent looks finished; the actions are
grouped by importance and never leave a lone centered button.

## Goals

- Peers: a real table with a sticky header and aligned columns — **Address**, **Client** (connection
  type as a small tag), **Country** (code; name on hover), **Download speed**, **Upload speed**,
  **Downloaded**, **Uploaded** — one value per column, numeric columns right-aligned, hover rows, and
  click-to-sort headers (default: download speed, highest first). The list is taller (up to ~260 px)
  and scrolls inside its own box.
- Empty peers: no header/empty table; one muted line. On a finished, non-seeding torrent the Peers
  section is omitted entirely.
- Finished torrents: a compact completion strip (check + "Completed" + size + seeding/not seeding)
  replaces the redundant phase and progress lines; stats stay in the existing key/value list.
- Actions: a primary row (the job's main action, **Open folder**, **Start/Stop seeding**) with evenly
  filled buttons, and a secondary row of text actions (**Recheck**, **Reannounce**) with **Remove**
  set apart in danger style at the end (not centered or stretched across the row).

## Non-goals

- No backend/API changes; all data already exists (`TorrentPeer`: ip, port, client, connection,
  state, downloaded, uploaded, country; speeds are the panel's derived `speeds` map).
- No new peer data (flags, relevance, per-peer progress) and no group C work.
- No changes to the right-click row menu, the download window layout, other sections
  (Trackers/Files/Proxy), or the panel's place in the page.
- No visual redesign of the rest of the window.

## Approaches

- **Peers table (chosen):** semantic `<table>` with sticky header, sortable by clicking header
  buttons, inside a scroll box. Replaces the `.tpeer` peers rows; `.tpeer` stays for trackers/files.
  A sortable CSS-grid list was considered and rejected: a table gives headers, alignment and
  accessibility for free.
- **Finished state (chosen):** keep all actions visible but split into a primary button row and a
  secondary text row, with Remove separated in danger style. Moving Recheck/Reannounce/Remove into a
  menu was considered and rejected for the panel because the panel should still show every action;
  the row menu already offers them when space is tight.
- **Empty peers:** compact note; omit the section on finished non-seeding torrents.
- Both parts are UI-only in `src/desktop/TorrentsView.tsx` + `src/desktop/desktop.css`.

## Calls I am making (check these; override any)

1. **Sorting:** default sort is download speed descending (ties by address); clicking a header
   sorts ascending first, clicking again flips; the active header shows an arrow and `aria-sort`.
   Headers are buttons in `<th scope="col">`. Sort state resets to default when the selected job
   changes.
2. **Columns and formatting:** Address = `ip:port`; Client text plus a small muted connection tag
   (`tcp`/`utp`/etc.); Country = ISO code with the full name as `title`; speeds use the existing
   `speed()` formatting and show `—` when zero; totals use `bytes()`. The `state` field stays
   unused in the table (as today's rows effectively do).
3. **Height and width:** the peers scroll box is up to 260 px tall (rows ~30 px, showing ~8 rows);
   the header sticks to the top of that box. On narrow widths the table scrolls horizontally inside
   the box instead of truncating cells (a sensible min-width, e.g. 600 px). `overflow` keeps the page
   from growing.
4. **Empty / done:** when `details.peers.length === 0`, show only the section heading and one muted
   line, except for `job.status === 'done' && !job.torrent.seeding` where the whole Peers section is
   omitted. When peers exist, never show the "No peers connected yet." line.
5. **Completed strip:** for `status === 'done'`, show one compact line under the name with a check
   icon, "Completed", the total size, and "seeding"/"not seeding". The old `.sub` phase line, progress
   bar and `% · x of y` line are hidden in that state (they repeat 100% and the same size); the
   key/value stats (speeds, uploaded, ratio, seeders, peers, info hash, saved to, added) stay
   unchanged. Non-done states keep the current header exactly.
6. **Actions:** replace the `.railacts` 2-column grid with:
   - `.pacts`: the primary action (`action(job)` label), **Open folder**, and **Start seeding** /
     **Stop seeding** (done only) as equal-width buttons in a wrapping row, max width ~640 px so
     they don't stretch across a wide window.
   - `.tactions` secondary row: **Recheck** (paused/done), **Reannounce** (done + seeding) as
     normal-weight text buttons, then a spacer and **Remove** as `btn text danger` aligned at the
     end of the row, never `gridColumn: 1 / -1` / centered. `Remove` keeps files (existing
     behaviour; Remove and delete files stays in the row menu).
   - `actionError` stays above the action rows; disabled conditions for Recheck/Reannounce stay.
7. **Shared component:** both the bottom pane and the download window use the same `TorrentPanel`,
   so the improvements apply everywhere the panel is shown. No other component changes.
8. **Class names:** the torrent panel's secondary action row uses a new `.tactions` class (not the
   generic `.railacts` grid, which the normal-download right rail still uses).

## How it works

- `TorrentsView.tsx` `TorrentPanel`:
  - Add local sort state (`peerSort: { key: 'address' | 'client' | 'country' | 'down' | 'up' | 'downloaded' | 'uploaded'; asc: boolean }`,
    default `{ key: 'down', asc: false }`); reset on `job.id` change in the existing reset effect.
  - Build the peer rows from `details.peers` with the derived speed (`speeds['ip:port']`), sort a
    copy with the current key/direction (address/client/country string compare, numbers numeric;
    ties by address), and render `<table className="ptable">` with `<thead>` header buttons and
    `<tbody>` rows. Headers show an arrow when active; `th` carries `aria-sort`.
  - Replace the Peers section conditionals per Call 4.
  - Replace the header block for done jobs with the `.donebar` from Call 5; keep the current blocks
    for non-done jobs.
  - Split the action area into `.pacts` (primary + Open folder + Start/Stop seeding) and `.railacts`
    secondary (Recheck/Reannounce + spacer + Remove danger text); move the existing handlers/markup
    without behaviour changes.
- `desktop.css`: add `.ptable` (width/min-width, border-collapse, th sticky/background, td/th
  padding, right-align numbers through `.num`, hover row, header button reset/aria), `.pscroll`
  (max-height 260px, overflow auto, existing well background/radius), `.ptag` (small muted tag),
  `.donebar` (compact row with check + text), `.pacts` (flex/grid equal buttons, max-width ~640px,
  gap), restyle `.railacts` as the flexible secondary text row with `.spacer` and danger Remove;
  keep `.tpeer`/`.tscroll` for trackers/files. Remove the old `.tbottom .railacts` cap if superseded
  by the new classes.

## Follow-up after the first look (same day)

- The Peers section is hidden whenever there are **no peers**, in every state (not only finished
  non-seeding torrents); it appears as soon as a peer connects. The "No peers connected yet."
  line is gone.
- The secondary actions (Recheck, Reannounce, Remove) are real outlined **buttons** (`btn sm`,
  Remove `btn sm danger`), not text links; they sit in the same lower row with Recheck/Reannounce
  left and Remove right-aligned, keeping the primary/secondary grouping the user liked.

## Tests and verification

- No frontend unit-test harness: verify with `npx tsc -b` and `npm run build` exit 0, version script
  four `ok 1.0.6`, `cargo check`/`cargo test` unchanged (78 tests), and the manual GUI checks.
- Manual checks: peers table shows headers/columns and no clipped row (scroll shows more rows);
  sorting by each header toggles asc/desc and resets on job change; country code has name on hover;
  zero speeds show `—`; hover rows; narrow window scrolls the table horizontally; empty peers show
  one line and a finished non-seeding torrent hides the Peers section; finished torrent shows the
  Completed strip and no 100% progress duplication; action rows have no orphan/centered button,
  primary buttons fill evenly capped, Recheck/Reannounce/Remove work and Remove is danger-aligned;
  earlier panel/row-menu/pre-start flows still work.
