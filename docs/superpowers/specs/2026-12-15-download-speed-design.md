# Download speed across Spool — design

**Date:** 2026-12-15
**Status:** short design written from the user's "increase download speed for the entire project" request; plans:
`docs/superpowers/plans/2026-12-15-download-speed-torrent.md` and
`docs/superpowers/plans/2026-12-15-download-speed-connections.md`.
**Builds on:** the current uncommitted working tree on `feature/download-engine`.

## Intent and why

Spool can pull faster with a few safe, user-visible settings rather than protocol tricks:

- **Torrents.** Today the engine listens on a random port every session (`port 0`) and UPnP is off by
  default, so most people only get outgoing peer connections and never receive inbound ones (often
  the fast seeders). librqbit's peer limit defaults to 128 per torrent and is not exposed. There is no
  way to set a stable port for a router rule, and no status showing what port the engine actually got.
- **HTTP and video.** Spool's "Connections per download" defaults to 8 and is capped at 16; the same
  number feeds the HTTP downloader's parallel ranges and yt-dlp's `--concurrent-fragments`. A 32
  ceiling and a 16 default can speed up big ranged HTTP files and fragmented video downloads on servers
  that allow it.

## Goals

1. **Torrent connectivity:** UPnP on by default; a configurable listening port (default 6881, 0 =
   automatic), with automatic fallback to a random port if the chosen port cannot be opened; a
   "Maximum peers per torrent" setting (default 128, allowed 10–1000); a status line in Settings showing
   the actual listening port and any fallback warning.
2. **HTTP / video connections:** raise the ceiling from 16 to 32, raise the default from 8 to 16, offer
   `1 / 4 / 8 / 16 / 32` in Settings, allow the confirm-window stepper up to 32, and pass up to 32
   concurrent fragments to yt-dlp.
3. Preserve existing explicit user choices; old `settings.json` files keep loading.

## Non-goals

- No group C/protocol changes (encryption, ordering, v2, web seeds, etc.), no tracker injection, no
  upload-limit auto-tuning, no QoS/OS network tweaks, no VPN/proxy changes, no engine replacement.
- No change to the default torrent download/upload limits (0 = unlimited) or the global concurrency
  cap (0 = any).
- No backend/engine changes for HTTP content itself beyond the connection count; no new dependencies;
  app version stays **1.0.6**; no commit/push/tag/publish/install without the user's go-ahead.

## Approaches

- **Torrent network tuning (chosen):** extend `SessionPlan`/`SessionOptions` with listen port and peer
  limit, surface them and UPnP's new default through Settings, and report the bound port/warning through
  `torrent_engine_status`. Session-level changes rebuild the session as the existing settings sync
  already does (running downloads briefly pause/resume).
  Rejected: adding trackers automatically (privacy/consent), changing engine defaults silently, or
  hiding port/status (the person needs to know whether a router rule can work).
- **HTTP/video connections (chosen):** one shared clamp helper/default in Settings, used by the HTTP
  downloader, yt-dlp fragments, the confirm window and the HTTP job fields; no new UI concepts.
  Rejected: per-site heuristics or forcing a high count (some servers throttle or reject; the user can
  lower it).

## Decisions and calls

1. **New settings fields:** `torrentUpnp` default **true** (missing fields in old files get true;
   an explicit `"torrentUpnp": false` stays false); `torrentMaxPeers` default **128**, clamped
   **10–1000**; `torrentListenPort` default **6881**, valid values **0** (automatic) or **1024–65535**
   (other values normalize to 0 in `sanitize_torrent_fields`; the UI refuses them with an inline
   message before saving).
2. **Session plan:** `SessionPlan` gains `max_peers: usize` and `listen_port: u16`.
   `same_session_options` compares both; `torrent_sync_needed` includes both
   (plus the existing UPnP/proxy/blocklist and rate-limit sync triggers). Changing any of them rebuilds
   the session via the existing `sync_settings`.
3. **Engine:** `session_options` sets `listen_addr: (IPv6 UNSPECIFIED, plan.listen_port)` and
   `peer_limit: Some(plan.max_peers)`. If session creation fails while a fixed port is configured,
   retry once with `listen_port = 0`; record a warning string. `EngineStatus` gains
   `listen_port: u16` (actual bound port from `Session::listen_addr()`, 0 when no engine) and
   `listen_warning: String`; the warning is cleared when the engine starts cleanly.
4. **Settings UI:** Torrents panel gets **Listening port** (numeric draft, inline validation, 0 =
   automatic) and **Maximum peers per torrent** (numeric draft, clamp 10–1000) rows near UPnP; the
   engine-status fetch re-runs when any of UPnP/port/max peers/blocklist changes, and shows
   `Listening on port N · UPnP on/off` when an engine is active plus the fallback warning as an alert.
   UPnP copy notes it is on by default.
5. **Connections:** `connections` default **16**; a shared `clamp_connections(n) = n.clamp(1, 32)` and
   `MAX_CONNECTIONS = 32` live in `settings.rs`, used by `SettingsStore::load`/`set`, `core::request`
   (resolved default when 0, clamp for explicit values), `core::confirm` and `engine_ytdlp`
   (`--concurrent-fragments`). Settings options become `1 / 4 / 8 / 16 / 32`; the confirm-window
   stepper allows 1–32 and defaults to 16. Saved values such as 8 stay 8; out-of-range saved values
   clamp to 32 on load/save.
6. **No new API commands:** existing `settings`, `torrent_engine_status` and `confirm_download`
   commands carry the new fields; TS types mirror them.

## Risks and expectations

- UPnP works only on routers that enable it; when it fails, downloads still work and the port status
  explains the chosen port.
- More peers/connections use more memory and bandwidth and some servers rate-limit high connection
  counts; every value is user-adjustable and defaults remain sane.
- Changing port/max peers/UPnP briefly rebuilds the torrent session (existing behavior for session
  options): running downloads pause and resume; paused jobs stay paused; seeding continues.
- Manual GUI checks are still required (no UI automation): defaults/old settings, port validation and
  busy-port fallback warning, session rebuild, speed comparison on a public torrent, HTTP 32-connection
  download, yt-dlp fragment count, regressions.
