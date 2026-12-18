# Torrents design

**Date:** 2026-12-15

## Why

Spool treats a torrent as a black box: it wraps `aria2c` and scrapes one console line per second,
so there is no way to see trackers, seeders, peers, files or the upload side, no place to set a
proxy, no Torrents screen, and opening a `.torrent` file from Explorer does not start it. This
spec makes torrents a first-class download kind.

## Goals

- A torrent starts as soon as it is opened: a pasted magnet link, a pasted `.torrent` path or URL,
  a dropped `.torrent` file, a `.torrent` picked with a button, or one double-clicked in Explorer
  (Spool running or not).
- A **Torrents** section in the sidebar lists every torrent with live progress, size, download
  speed, seeders and peers.
- Selecting a torrent, or opening its own window, shows its info hash, trackers, files, connected
  peers, upload speed, uploaded bytes and ratio, with Pause/Resume, Start now, Retry, Open, Open
  folder and Remove.
- Live values come from aria2c's JSON-RPC API. No console scraping.
- The proxy configured in Settings applies to torrents (HTTP/HTTPS proxies; aria2c cannot use
  SOCKS), and the Torrents screen shows that setting with the SOCKS limitation spelled out.

## Non-goals

- Seeding after completion. aria2c runs with `seed-time=0`; upload speed and ratio are still shown.
- Picking individual files inside a torrent.
- Torrents in extension/Grab links batches (grab batches stay plain files).
- A separate torrents-only proxy: torrents use `Settings.proxy`.

## Engine

One `aria2c` daemon per app run, started on first use and shared by every torrent job.

- Bind only on `127.0.0.1`; a free port is chosen by binding port 0 and dropping the listener.
- Random `--rpc-secret`; every call sends `token:<secret>` as the first JSON-RPC parameter.
- Flags: `--enable-rpc=true --rpc-listen-port=N --rpc-listen-all=false --rpc-secret=T
  --seed-time=0 --file-allocation=none --continue=true --follow-torrent=mem
  --summary-interval=0 --console-log-level=warn --max-concurrent-downloads=100
  --stop-with-process=<app pid>`.
- `kill_daemon()` is also called from `RunEvent::Exit` as a fallback.
- Per-download options passed at add time: `dir`, `seed-time=0`, `file-allocation=none`,
  `pause=false`, `all-proxy` (the usable HTTP proxy, or `""`).

Adding and driving a torrent:

| Input | aria2 call |
| --- | --- |
| `magnet:` URI, `http(s)://…torrent` URL | `aria2.addUri([url], options)` |
| local `.torrent` path | read file → base64 → `aria2.addTorrent(base64, [], options)` |

- Poll `aria2.tellStatus(gid, keys)` every 400 ms with keys `status, totalLength,
  completedLength, uploadLength, downloadSpeed, uploadSpeed, connections, numSeeders, infoHash,
  bittorrent, files, dir, followedBy`.
- A magnet download first completes as metadata: its status is `complete` and `followedBy` names the
  real torrent gid. The job switches to that gid and keeps going.
- `complete` without `followedBy` = done; saved file paths are the selected entries of `files`.
- `error` → map `errorCode` to plain text, remove the result, clear the gid.
- `aria2.pause(gid)` on Pause; `aria2.unpause(gid)` on resume. A gid unknown to a restarted daemon
  (app restart) falls back to adding the source again; aria2c verifies existing pieces on disk.
- Cancel → `aria2.remove(gid)` then `aria2.removeDownloadResult(gid)`.
- A completed download keeps its gid and result so the panel can still show its files until it is
  removed. Removing a job cleans the result.

## Model

`Job` gains `torrent: TorrentInfo` (camelCase on the wire, `default` so old `jobs.json` loads):

| field | type | meaning |
| --- | --- | --- |
| `gid` | string | aria2's id while the daemon knows it |
| `infoHash` | string | lower-case hex from aria2 or a magnet's `xt` |
| `name` | string | torrent name from `bittorrent.info.name` |
| `seeders` | number | connected seeders (`numSeeders`) |
| `peers` | number | connected peers (`connections`) |
| `uploaded` | number | bytes uploaded (`uploadLength`) |
| `uploadSpeed` | number | bytes/second (`uploadSpeed`) |
| `ratio` | number | uploaded / downloaded (0 while nothing is downloaded) |
| `trackers` | string[] | announce list, flattened and de-duplicated |
| `fetchingMetadata` | boolean | no `bittorrent.info` and no size yet |

The live list stays small: files and peers are **not** in `Job`; they are returned by the
`torrent_details(id)` command (files: name, length, done, selected; peers: ip, port, seeder,
downloadSpeed, uploadSpeed; trackers), which the UI polls only while a torrent panel is open.

## UI

- Sidebar: **Torrents** after Saved. View key `torrents`. Torrents also remain in Downloads,
  Downloading, Paused, Failed and Saved, but are left out of Files/Music/Videos.
- Title row: **Add .torrent file** button (dialog plugin file picker) when the Torrents section is
  open.
- List columns: Name (name, phase, progress bar), Size (done of total), Download speed, Seeders,
  Peers, action button (Pause/Resume/Start now/Retry/Open). Double-click opens the torrent's own
  window.
- Detail panel (right rail in the section; the body of the torrent window):
  - progress bar, downloaded of total;
  - rows: download speed, upload speed, uploaded, ratio, seeders, peers, info hash, saved folder,
    added time, proxy (editable; saves `Settings.proxy`, with a note when it is `socks5://` that
    aria2c cannot use it);
  - Trackers list (URLs; "no trackers yet" while metadata is pending);
  - Files list (name, done of length) in a bounded scroller;
  - Peers list (`ip:port`, seeder/peer, down/up speed) in a bounded scroller;
  - buttons: Pause/Resume/Start now/Retry/Open, Open folder, Remove.
- Empty Torrents view: explain the four ways to add one.
- "Ask before every download" does not apply to torrents: they start at once and no "New download"
  window opens. Its Settings description says so.

## Opening a `.torrent`

- Windows registers `HKCU\Software\Classes\Spool.torrent` and points `.torrent` at it on every
  start (already in `register.rs`); the uninstaller clears it only if it still points at Spool.
- `Spool.exe <path.torrent>` is handled in two places: the first launch reads `std::env::args()`
  in setup; a second launch while Spool runs goes through the single-instance callback. Both call
  `core::request` with the path.
- The request switches the main window to `torrents`. Because the first-launch webview may not be
  listening yet, `want_view("torrents")` is also stored and returned once by the `take_view`
  command when the window mounts; `show-view` events cover the already-running case.

## Edge cases

- Magnet without `dn`: the row shows "Fetching metadata…" until `bittorrent.info.name` arrives.
  Fractions are 0 until a real total exists (never NaN).
- `socks5://` proxy: aria2c gets `all-proxy: ""`; the panel says it cannot use SOCKS. A bad HTTP
  proxy makes aria2c report an error, which shows as a failed job, not a hang.
- aria2c missing: first torrent downloads aria2c (existing `ensure_aria2c`), then starts.
- Daemon gone: the job errors; retry calls `shared()` which detects the dead daemon, restarts it
  and re-adds the torrent.
- Offline / unreachable tracker: aria2c stays active with 0 seeders and 0 peers; that is shown,
  not an error.
