# Torrent engine notes

## Engine and boundary

Spool's torrents run on **librqbit 9.1.0** (Apache-2.0), embedded in the Spool process.
`src-tauri/Cargo.toml` pins the exact version (`=9.1.0`) with only the `default-tls`
feature (the HTTP API client feature is not used). Only `src-tauri/src/engine_torrent.rs`
imports librqbit; `src-tauri/src/torrent_map.rs` holds the pure mapping and planning helpers
beside it. Everything else (core, jobs, lib, the windows) talks to those two. The design and the group A/B/D work
around it live in `docs/superpowers/specs/2026-12-15-torrent-gaps-design.md` and the
three `docs/superpowers/plans/2026-12-15-torrent-gaps-*.md` plans.

## How torrents live in Spool

- `jobs.json` is the source of truth for which torrent jobs exist and their state.
- The `.torrent` metadata is cached at `data_dir()/torrents/<info-hash>.torrent`; it is
  kept through Cancel and deleted only when the job is removed from the list.
- librqbit's JSON session persistence + fastresume lives at `data_dir()/torrents/session`.
  Right after a session is created, Spool reconciles the handles librqbit restored against
  `jobs.json` (`restore_plan` in `torrent_map.rs`): finished seeds keep seeding (unless the
  Stop-seeding switch is on), paused jobs get a paused handle that Resume reuses, and
  anything removed, cancelled, failed or waiting leaves the session. The same reconciliation
  runs after a live settings rebuild.
- `Job.torrent.gid` is the 40-character lower-case info hash.
- SOCKS5/SOCKS5h is the only proxy for torrents; it is a session option, so changing the
  Proxy, UPnP, the listening port, the maximum peers per torrent or the blocklist URL
  rebuilds the session in place: running downloads pause and resume, paused jobs stay
  paused, seeding continues. Torrent download/upload limits are session rate limits and
  apply live. A malformed `socks5://` URL is rejected and never silently becomes a direct
  connection.
- UPnP is on by default. The listener uses the configured port (default 6881; 0 picks a
  random port). If the configured port cannot be opened, the session is retried with a
  random port and Settings shows the warning "Port N could not be opened; using a random
  listening port." The current listening port (and any such warning) is reported through
  the `torrent_engine_status` command.
- The maximum number of peers per torrent defaults to 128 and accepts 10–1000. Changing
  UPnP, the listening port or the peer limit rebuilds the torrent session as above.
- Settings files written before these fields existed load with the new defaults (UPnP on,
  port 6881, 128 peers); an explicit saved UPnP off stays off.
- The blocklist URL must be http/https (librqbit loads it when the session starts). If it
  cannot be loaded, the session is retried without a blocklist and the reason is shown in
  Settings (the `torrent_engine_status` command). Allowlists are not exposed.
- Opening a torrent creates a pending job. The confirm window previews its metadata list-only
  (no handle, no pieces) and fills the hash, name, trackers and size while writing the cached
  `.torrent`. Confirming applies the chosen folder and file selection and starts it; Cancel or
  closing the window removes the pending job and any preview cache. With "Ask before every
  download" off, torrents start immediately as before.
- Remove and delete files stops the torrent's handle first, deletes only the files listed by
  the torrent's metadata and the folders left empty (never the configured download folder or
  unrelated files), removes the job and cache, and reports any files that could not be deleted.
  When the file list cannot be read, no files are deleted and the notice says so.

## Known engine limits (group C, not fixed)

These are librqbit's limits, kept out of Spool by decision. They are documented here so
the gap is visible, not forgotten.

| Limit | What a person gets |
|---|---|
| Sequential-only piece order (no rarest-first, no first-and-last pieces) | Downloads proceed in order; "download rarest first" and "first/last pieces first" are unavailable. |
| No MSE/PE protocol encryption | Peers or private trackers that require encrypted connections cannot connect; public torrents work. |
| No BitTorrent v2 (BEP 52) | v1 and hybrid torrents work; v2-only torrents and magnets do not. |
| No web seeds (BEP 19/17) or super-seeding | A torrent that relies on web seeds finds no data; super-seeding is unavailable. |
| No per-peer progress/relevance/files/seeder data | The peers list shows IP, client, connection, state, bytes and derived speeds (country codes arrive with the panel-tools plan); aggregate seeders/peers live on the job. |
| No per-file priority levels | Files can be selected/deselected (the file checkboxes arrive with the panel-tools plan); there are no High/Low priority levels. |
| No HTTP/HTTPS proxy for torrent peer connections | SOCKS5 only; HTTP(S) proxies stay for web downloads. |
| DHT and UDP trackers are not proxied by the SOCKS proxy | A SOCKS proxy with torrents still sends those datagrams directly; Spool makes no anonymity claim. |

If any of these becomes a hard requirement (private trackers needing encryption, v2-only
sources, true per-file priorities, anonymous proxying), the fallback is libtorrent through
its Rust bindings behind the same `engine_torrent.rs` boundary — not a librqbit fork.

## Upgrade checklist

1. Bump the exact version in `src-tauri/Cargo.toml` (and `cargo update -p librqbit --precise <version>` if needed); commit `Cargo.lock` with the rest.
2. `cargo check --locked --all-targets` and `cargo test --locked` in `src-tauri/` (0 failed, no warnings).
3. `npm run build` in `app/`; `node scripts/check-version.mjs` (four `ok`).
4. `npx tauri build` → `Spool_1.0.6_x64-setup.exe`.
5. Manual smoke: a magnet, a paused-at-close restart, a seeding restart, a live proxy change.
6. Re-read the API the boundary depends on: `SessionOptions`, `AddTorrentOptions`, `TorrentStats`, the per-peer snapshot, and the session persistence format (the restore plan and the reconciliation assume librqbit restores torrents inside `Session::new_with_opts`).

## Country codes (GeoIP)

The peers list shows an ISO 3166-1 alpha-2 country code from a bundled
DB-IP Lite Country database (CC BY 4.0, https://db-ip.com) at
`src-tauri/resources/geoip/dbip-country-lite.mmdb`. It is read offline with
`maxminddb`; no IP leaves the machine. Refresh the file from `app/` with
`node scripts/fetch-geoip.mjs` (current UTC month). If the file is missing or
corrupt, codes are empty and everything else keeps working.

IP Geolocation by DB-IP — https://db-ip.com (DB-IP Lite Country, CC BY 4.0).
