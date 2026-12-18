# Torrent peers table and finished-state panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the torrent panel's Peers section a sortable aligned table and make a finished torrent's panel read cleanly with a completion strip and a grouped action layout.

**Architecture:** UI-only changes in `TorrentsView.tsx` (`TorrentPanel`, used by the Torrents bottom pane and the download window) and `desktop.css`. Peers become a semantic table sorted locally from `details.peers` + derived `speeds`; the finished header and action rows are restyled and regrouped without changing behaviour. No Rust/API changes.

**Tech Stack:** React + TypeScript, existing CSS tokens/classes.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-peers-table-design.md`

## Global Constraints

- App version stays **1.0.6**; no new crates, no backend/API changes; `TorrentPeer` already carries every field used.
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with test evidence.
- No visual redesign outside the Peers section, the done header and the action rows; reuse existing `.panel`/`.btn`/`.num`/`.pill`/`.spacer`/`.tnote` styles and tokens.
- The normal-download right rail also uses `.railacts`; leave `.railacts` untouched and use new `.tactions` for the torrent panel's secondary row.
- Frontend has no unit-test harness: each UI task is verified by `npx tsc -b` + `npm run build` (exit 0) and the manual checklist (recorded as a ledger ruling).
- Paths are relative to `app/`; commands run in `app/` (frontend) and `src-tauri/` (Rust checks).

## Review Focus

1. **Empty peers in each state** — running/seeding/paused with no peers show the heading and one muted line (no table header); a finished, non-seeding torrent hides the whole Peers section. Pinned by manual check 1 (no frontend test harness; ledger ruling).
2. **Sort ties and zero speeds** — peers with equal download speeds or zero speeds sort deterministically (address tie-break), show `—` for zero speed, and clicking the active header flips direction. Pinned by manual check 2.
3. **Missing/long peer fields** — empty client, connection or country show `—`/omit the tag, and long client names do not break column alignment or page width (cells nowrap, table scrolls horizontally at narrow widths). Pinned by manual check 3.
4. **Done vs error header** — `Completed` strip appears only for `status === 'done'`; an error job still shows its phase and the `job.error` alert; non-done headers keep the progress bar/phase. Pinned by manual check 4.
5. **Many peers** — the peers box stays within ~260 px with a sticky header and scrolls internally; the page does not grow. Pinned by manual check 5.

---

### Task 1: Sortable peers table with a compact empty state

**Files:**
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: existing `details.peers` (`TorrentPeer`: ip, port, client, connection, country, downloaded, uploaded), derived `speeds` map, `bytes()`, `speed()`, `countryName()`.
- Produces: `.pscroll`/`.ptable`/`.ptag` CSS; peer sort state in `TorrentPanel`; empty/done Peers visibility rule.

- [ ] **Step 1: Add sorting state and reset it on job change**

Inside `TorrentPanel` add near the other state:

```tsx
type PeerSortKey = 'address' | 'client' | 'country' | 'down' | 'up' | 'downloaded' | 'uploaded';
const [peerSort, setPeerSort] = useState<{ key: PeerSortKey; asc: boolean }>({ key: 'down', asc: false });
```

In the existing `useEffect` that resets state on `[job.id]`, add `setPeerSort({ key: 'down', asc: false });`.

- [ ] **Step 2: Build and sort the rows, then replace the Peers JSX**

Before the `return (` of `TorrentPanel` add:

```tsx
  const peerRows = (details?.peers ?? []).map((p) => {
    const key = `${p.ip}:${p.port}`;
    return { p, key, rate: speeds[key] ?? { down: 0, up: 0 } };
  });
  const peerNum = (r: (typeof peerRows)[number], k: PeerSortKey): number => {
    if (k === 'down') return r.rate.down;
    if (k === 'up') return r.rate.up;
    if (k === 'downloaded') return r.p.downloaded;
    if (k === 'uploaded') return r.p.uploaded;
    return 0;
  };
  const peerText = (r: (typeof peerRows)[number], k: PeerSortKey): string => {
    if (k === 'address') return `${r.p.ip}:${r.p.port}`;
    if (k === 'client') return r.p.client;
    if (k === 'country') return r.p.country;
    return '';
  };
  const sortedPeers = [...peerRows].sort((a, b) => {
    const numeric = peerSort.key === 'down' || peerSort.key === 'up' || peerSort.key === 'downloaded' || peerSort.key === 'uploaded';
    const diff = numeric
      ? peerNum(a, peerSort.key) - peerNum(b, peerSort.key)
      : peerText(a, peerSort.key).localeCompare(peerText(b, peerSort.key));
    const directed = peerSort.asc ? diff : -diff;
    return directed || a.p.ip.localeCompare(b.p.ip) || a.p.port - b.p.port;
  });
  const sortBy = (key: PeerSortKey) => setPeerSort((s) => ({ key, asc: s.key === key ? !s.asc : true }));
  const peerCols: { key: PeerSortKey; label: string; numeric?: boolean }[] = [
    { key: 'address', label: 'Address' },
    { key: 'client', label: 'Client' },
    { key: 'country', label: 'Country' },
    { key: 'down', label: 'Download', numeric: true },
    { key: 'up', label: 'Upload', numeric: true },
    { key: 'downloaded', label: 'Downloaded', numeric: true },
    { key: 'uploaded', label: 'Uploaded', numeric: true },
  ];
```

Replace the whole Peers section (from `<div className="tsec">` containing `<h3>Peers</h3>` through its closing `</div>`) with:

```tsx
      {!(job.status === 'done' && !job.torrent.seeding && (!details || details.peers.length === 0)) && (
        <div className="tsec">
          <h3>Peers</h3>
          {!details || details.peers.length === 0 ? (
            <div className="tnote">No peers connected yet.</div>
          ) : (
            <div className="pscroll">
              <table className="ptable">
                <thead>
                  <tr>
                    {peerCols.map((c) => {
                      const active = peerSort.key === c.key;
                      return (
                        <th
                          key={c.key}
                          scope="col"
                          className={c.numeric ? 'num' : undefined}
                          aria-sort={active ? (peerSort.asc ? 'ascending' : 'descending') : 'none'}
                        >
                          <button type="button" onClick={() => sortBy(c.key)} title={`Sort by ${c.label}`}>
                            {c.label}
                            {active ? (peerSort.asc ? ' ↑' : ' ↓') : ''}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {sortedPeers.map(({ p, key, rate }) => (
                    <tr key={key}>
                      <td>{p.ip}:{p.port}</td>
                      <td>
                        {p.client || '—'}
                        {p.connection && <span className="ptag">{p.connection}</span>}
                      </td>
                      <td title={p.country ? countryName(p.country) : undefined}>{p.country || '—'}</td>
                      <td className="num">{rate.down > 0 ? speed(rate.down) : '—'}</td>
                      <td className="num">{rate.up > 0 ? speed(rate.up) : '—'}</td>
                      <td className="num">{bytes(p.downloaded)}</td>
                      <td className="num">{bytes(p.uploaded)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
```

- [ ] **Step 3: Add the table CSS**

In `src/desktop/desktop.css` add near the torrent styles (keep `.tpeer`/`.tscroll` for Trackers/Files):

```css
.pscroll { max-height: 260px; overflow: auto; background: var(--well); border-radius: 10px; }
.ptable { width: 100%; min-width: 600px; border-collapse: collapse; font-size: 13px; color: var(--muted); }
.ptable th { position: sticky; top: 0; z-index: 1; background: var(--well); text-align: left; font-weight: 600; padding: 6px 12px; border-bottom: 1px solid var(--raised); white-space: nowrap; }
.ptable th.num { text-align: right; }
.ptable th button { all: unset; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
.ptable th button:hover { color: #fff; }
.ptable th button:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.ptable td { padding: 6px 12px; white-space: nowrap; border-bottom: 1px solid #1c1c1c; }
.ptable td.num { text-align: right; font-variant-numeric: tabular-nums; }
.ptable tbody tr:last-child td { border-bottom: 0; }
.ptable tbody tr:hover { background: rgba(255, 255, 255, .035); }
.ptag { margin-left: 6px; padding: 1px 6px; border-radius: 6px; background: #222; font-size: 11px; }
```

- [ ] **Step 4: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — record completion in the ledger)**

```bash
git add src/desktop/TorrentsView.tsx src/desktop/desktop.css
git commit -m "feat: show torrent peers as a sortable table"
```

---

### Task 2: Completed strip and grouped action rows

**Files:**
- Modify: `src/desktop/TorrentsView.tsx`
- Modify: `src/desktop/desktop.css`

**Interfaces:**
- Consumes: existing `action(job)` primary action, `job.status`, `job.error`, `job.torrent.seeding`, existing Recheck/Reannounce/Start/Stop seeding/Remove handlers, `Icon`.
- Produces: `.donebar`/`.pill.pos` CSS, `.pacts` primary row, `.tactions` secondary row (Remove danger-aligned, not spanning/centered); the generic `.railacts` used by the normal-download rail stays as it is.

- [ ] **Step 1: Replace the done header**

In `TorrentPanel` replace the header block:

```tsx
      <div className="nm">{displayName(job)}</div>
      <div className="sub">{job.phase}</div>
      {job.status === 'error' && job.error && (
        <div className="tnote" role="alert">
          {job.error}
        </div>
      )}
      <div className="track">
        <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
      </div>
      <div className="phase num">
        {(pct * 100).toFixed(1)}% · {bytes(job.downloaded)} of {bytes(job.size)}
      </div>
```

with:

```tsx
      <div className="nm">{displayName(job)}</div>
      {job.status === 'done' ? (
        <div className="donebar">
          <span className="pill pos">
            <Icon name="check" /> Completed
          </span>
          <span className="num">{bytes(job.size)}</span>
          <span>{job.torrent.seeding ? '· seeding' : '· not seeding'}</span>
        </div>
      ) : (
        <>
          <div className="sub">{job.phase}</div>
          <div className="track">
            <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
          </div>
          <div className="phase num">
            {(pct * 100).toFixed(1)}% · {bytes(job.downloaded)} of {bytes(job.size)}
          </div>
        </>
      )}
      {job.status === 'error' && job.error && (
        <div className="tnote" role="alert">
          {job.error}
        </div>
      )}
```

- [ ] **Step 2: Split the actions into primary and secondary rows**

Replace the single `.railacts` block (from `<div className="railacts">` to its closing `</div>`) with:

```tsx
      <div className="pacts">
        <button className="btn" onClick={a.run}>
          {a.label}
        </button>
        <button className="btn" onClick={() => void api.show(job.id)}>
          Open folder
        </button>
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
      </div>
      <div className="tactions">
        {job.engine === 'torrent' && (job.status === 'paused' || job.status === 'done') && (
          <button
            className="btn text"
            disabled={job.torrent.fetchingMetadata || job.phase === 'Checking…' || actionBusy}
            onClick={() => {
              setActionError('');
              setActionBusy(true);
              void api.torrentRecheck(job.id).then(
                () => setActionBusy(false),
                (e) => {
                  setActionError(typeof e === 'string' ? e : 'Could not recheck.');
                  setActionBusy(false);
                },
              );
            }}
          >
            Recheck
          </button>
        )}
        {job.engine === 'torrent' && job.status === 'done' && job.torrent.seeding && (
          <button
            className="btn text"
            disabled={job.phase === 'Checking…' || actionBusy}
            onClick={() => {
              setActionError('');
              setActionBusy(true);
              void api.torrentReannounce(job.id).then(
                () => setActionBusy(false),
                (e) => {
                  setActionError(typeof e === 'string' ? e : 'Could not re-announce.');
                  setActionBusy(false);
                },
              );
            }}
          >
            Reannounce
          </button>
        )}
        <span className="spacer" />
        <button className="btn text danger" onClick={() => void api.remove([job.id])}>
          Remove
        </button>
      </div>
```

- [ ] **Step 3: Update the CSS**

In `src/desktop/desktop.css`:

- Add `.pill.pos { background: rgba(63, 192, 122, .16); color: var(--positive); }` after the existing `.pill.neu` line (and `.donebar` styles).
- Add `.pacts` and `.tactions` (do not touch the generic `.railacts` rule used by the normal-download rail), and remove the old `.tbottom .railacts { max-width: 560px; }` rule (the torrent panel no longer uses `.railacts`).

Use:

```css
.pill.pos { background: rgba(63, 192, 122, .16); color: var(--positive); }
.donebar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; color: var(--muted); font-size: 13px; }
.pacts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; max-width: 640px; }
.pacts .btn { flex: 1 1 140px; }
.tactions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; margin-top: 10px; max-width: 640px; }
.tactions .spacer { flex: 1 1 auto; }
.tactions .btn.text { padding: 0 2px; }
```

(Remove `.tbottom .railacts { max-width: 560px; }`; the new `.pacts`/`.tactions` max-width replaces it.)

- [ ] **Step 4: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/TorrentsView.tsx src/desktop/desktop.css
git commit -m "feat: show a completed strip and grouped torrent actions"
```

---

### Task 3: Verification and manual handover

**Files:** none (checks only).

**Interfaces:** none.

- [ ] **Step 1: Run the full checks**

In `src-tauri/`: `cargo test --locked` → all tests pass, 0 failed (expect 78 passed); `cargo check --locked --all-targets` → exit 0, no warnings.
In `app/`: `npx tsc -b` → exit 0; `npm run build` → exit 0; `node scripts/check-version.mjs` → four `ok 1.0.6`; search `aria2` under `src` and `src-tauri/src` → no output.

- [ ] **Step 2: Build the installer**

Run in `app/`: `npx tauri build`
Expected: exit 0 → `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`. Do not install, commit or publish.

- [ ] **Step 3: Record the manual-check handover in the ledger**

1. Peers: headers and aligned columns show; no clipped row (scroll reveals more); sorting by each header toggles asc/desc (default download speed high→low); ties order by address; country code shows name on hover; zero speeds show `—`; empty client/connection/country show `—`/no tag; hover row; narrow window scrolls the table horizontally inside its box; many peers stay in the ~260 px box with a sticky header.
2. Empty/done peers: running/seeding/paused with no peers show heading + one line; a finished non-seeding torrent hides the Peers section; finished seeding with no peers shows heading + one line.
3. Done header/actions: finished torrent shows check + Completed + size + seeding/not seeding (no 100% progress duplication); non-done headers unchanged; error job shows error text; primary row buttons fill evenly (no orphan/stretch), secondary row has Recheck/Reannounce left and Remove danger right-aligned; all actions work as before; the same panel in the download window shows the improvements.
4. Regressions: row menu, pre-start window, panel Files/Trackers/Proxy editing, pause/resume/seeding controls still work.

- [ ] **Step 4: Commit (only after the user's go-ahead; deferred — ledger)**

No code change in this task; nothing to commit.
