# Torrent connectivity speed (UPnP, listening port, peers) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make torrent downloads faster by default and tunable: UPnP on by default, a stable configurable listening port with safe fallback and status, and a Maximum peers per torrent setting.

**Architecture:** Extend the existing settings/session-plan/engine-status path: two new settings fields plus a flipped UPnP default flow through `Settings::sanitize_torrent_fields` and `torrent_session_plan` into `SessionOptions` (listen address, peer limit). A fixed listening port that cannot be opened falls back to a random port and is reported through `EngineStatus`. The Settings Torrents panel gets the new inputs and a listening-port status line. No new commands or crates.

**Tech Stack:** Tauri 2, Rust (edition 2021), librqbit 9.1.0 (`ListenerOptions`, `SessionOptions.peer_limit`, `Session::listen_addr()`), React + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-15-download-speed-design.md` (Part 1 — torrents; the connections part is `docs/superpowers/plans/2026-12-15-download-speed-connections.md`)

## Global Constraints

- App version stays **1.0.6**; no new crates; librqbit stays `=9.1.0` unforked.
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with test evidence.
- `settings.json` from earlier builds keeps loading: missing fields get the new defaults; an explicit `"torrentUpnp": false` must stay false (only the *default* changes).
- Never hard-code an engine failure when a port is busy: fall back to a random port and show the warning.
- Paths are relative to `app/`; Rust commands run in `src-tauri/`, frontend commands in `app/`.
- UI copy/style follows existing Settings rows (draft inputs with onBlur/Enter commit, `.setrow`/`.input` layout; no redesign).

## Review Focus

1. **Old settings files and explicit choices** — a file without the new fields loads UPnP on, 128 peers, port 6881; a file with `"torrentUpnp": false` or a saved peer/port value keeps it. Pinned by Task 1's updated `torrent_session_settings_default_and_load`.
2. **Clamping and port validity** — peer counts below 10/above 1000 clamp; ports 1–1023 normalize to 0 (automatic) while 0 and 1024–65535 survive. Pinned by Task 1's `torrent_session_settings_clamp_and_trim`.
3. **Session rebuild triggers** — changing UPnP, max peers or listen port triggers a session sync; Rate limit-only changes still compare session-equal so they apply live without rebuild. Pinned by Task 1's updated `torrent_sync_needed_covers_session_and_rate_settings` and `session_option_comparison_ignores_rate_limits`.
4. **Status JSON shape** — the engine status JSON exposes `listenPort` and `listenWarning` in camelCase with defaults. Pinned by Task 2's `engine_status_serializes_listening_fields`.
5. **A busy configured port** — the engine still starts on a random port and reports the warning; downloads/restore continue. Pinned by manual check 3 in Task 4 (no session-free seam; ledger ruling).

---

### Task 1: Settings fields, session plan, sync triggers

**Files:**
- Modify: `src-tauri/src/settings.rs`
- Modify: `src-tauri/src/torrent_map.rs`

**Interfaces:**
- Consumes: existing `Settings`, `sanitize_torrent_fields`, `torrent_sync_needed`, `SessionPlan`, `torrent_session_plan`, `same_session_options`.
- Produces: `Settings.{torrent_upnp, torrent_max_peers, torrent_listen_port}` (JSON `torrentUpnp`/`torrentMaxPeers`/`torrentListenPort`); `SessionPlan.{max_peers: usize, listen_port: u16}`.

- [ ] **Step 1: Update the settings tests and write the new assertions**

In `src-tauri/src/settings.rs` `mod tests`, replace the bodies of the three existing tests and keep their names:

```rust
    #[test]
    fn torrent_session_settings_default_and_load() {
        let d = Settings::default();
        assert_eq!((d.torrent_download_limit_kbps, d.torrent_upload_limit_kbps), (0, 0));
        assert!(d.torrent_upnp);
        assert_eq!((d.torrent_max_peers, d.torrent_listen_port), (128, 6881));
        assert_eq!(d.torrent_blocklist_url, "");
        let old: Settings = serde_json::from_str(r#"{"connections":8}"#).unwrap();
        assert_eq!(old.torrent_download_limit_kbps, 0);
        assert!(old.torrent_upnp);
        assert_eq!((old.torrent_max_peers, old.torrent_listen_port), (128, 6881));
        assert_eq!(old.torrent_blocklist_url, "");
        let on: Settings = serde_json::from_str(
            r#"{"torrentUpnp":false,"torrentMaxPeers":400,"torrentListenPort":7000,"torrentBlocklistUrl":"https://b.test/list.gz","torrentDownloadLimitKbps":512}"#,
        )
        .unwrap();
        assert!(!on.torrent_upnp);
        assert_eq!((on.torrent_max_peers, on.torrent_listen_port), (400, 7000));
        assert_eq!(on.torrent_blocklist_url, "https://b.test/list.gz");
        assert_eq!(on.torrent_download_limit_kbps, 512);
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["torrentDownloadLimitKbps"], 0);
        assert_eq!(v["torrentUploadLimitKbps"], 0);
        assert_eq!(v["torrentUpnp"], true);
        assert_eq!(v["torrentMaxPeers"], 128);
        assert_eq!(v["torrentListenPort"], 6881);
        assert_eq!(v["torrentBlocklistUrl"], "");
    }

    #[test]
    fn torrent_session_settings_clamp_and_trim() {
        let s = Settings {
            torrent_download_limit_kbps: 5_000_000,
            torrent_upload_limit_kbps: 2_000_000,
            torrent_max_peers: 5_000,
            torrent_listen_port: 80,
            torrent_blocklist_url: "  https://b.test/list.gz  ".into(),
            ..Default::default()
        }
        .sanitize_torrent_fields();
        assert_eq!(s.torrent_download_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_upload_limit_kbps, 1_000_000);
        assert_eq!(s.torrent_max_peers, 1_000);
        assert_eq!(s.torrent_listen_port, 0);
        assert_eq!(s.torrent_blocklist_url, "https://b.test/list.gz");
        let low = Settings { torrent_max_peers: 1, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(low.torrent_max_peers, 10);
        let fixed = Settings { torrent_listen_port: 65_535, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(fixed.torrent_listen_port, 65_535);
        let auto = Settings { torrent_listen_port: 0, ..Default::default() }.sanitize_torrent_fields();
        assert_eq!(auto.torrent_listen_port, 0);
    }

    #[test]
    fn torrent_sync_needed_covers_session_and_rate_settings() {
        let base = Settings::default();
        let mut s = base.clone();
        s.proxy = "socks5://127.0.0.1:9050".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upnp = false;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_max_peers = 400;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_listen_port = 7000;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_blocklist_url = "https://b.test/list.gz".into();
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_download_limit_kbps = 300;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.torrent_upload_limit_kbps = 100;
        assert!(torrent_sync_needed(&base, &s));
        let mut s = base.clone();
        s.stop_seeding_after_download = true;
        s.max_concurrent = 2;
        s.download_dir = "C:/dl".into();
        assert!(!torrent_sync_needed(&base, &s));
    }
```

In `src-tauri/src/torrent_map.rs` `mod tests`, update `session_plan_reads_the_torrent_settings` and `session_option_comparison_ignores_rate_limits`:

```rust
    #[test]
    fn session_plan_reads_the_torrent_settings() {
        let settings = Settings {
            proxy: " socks5h://127.0.0.1:9050 ".into(),
            torrent_upnp: true,
            torrent_max_peers: 300,
            torrent_listen_port: 7000,
            torrent_blocklist_url: " https://b.test/block.gz ".into(),
            torrent_download_limit_kbps: 300,
            torrent_upload_limit_kbps: 0,
            ..Default::default()
        };
        let plan = torrent_session_plan(&settings).unwrap();
        assert_eq!(plan.proxy.as_deref(), Some("socks5h://127.0.0.1:9050"));
        assert!(plan.upnp);
        assert_eq!((plan.max_peers, plan.listen_port), (300, 7000));
        assert_eq!(plan.blocklist_url.as_deref(), Some("https://b.test/block.gz"));
        assert_eq!(plan.download_bps, Some(300 * 1024));
        assert_eq!(plan.upload_bps, None);
        let empty = torrent_session_plan(&Settings::default()).unwrap();
        assert_eq!(empty.proxy, None);
        assert!(empty.upnp);
        assert_eq!((empty.max_peers, empty.listen_port), (128, 6881));
        assert_eq!(empty.blocklist_url, None);
    }

    #[test]
    fn session_option_comparison_ignores_rate_limits() {
        let a = SessionPlan {
            proxy: Some("socks5://p:1".into()),
            upnp: false,
            blocklist_url: None,
            max_peers: 128,
            listen_port: 6881,
            download_bps: None,
            upload_bps: None,
        };
        let mut b = a.clone();
        b.download_bps = Some(1024);
        assert!(same_session_options(&a, &b));
        b.upnp = true;
        assert!(!same_session_options(&a, &b));
        let mut c = a.clone();
        c.proxy = None;
        assert!(!same_session_options(&a, &c));
        let mut d = a.clone();
        d.blocklist_url = Some("https://b.test/l".into());
        assert!(!same_session_options(&a, &d));
        let mut e = a.clone();
        e.max_peers = 200;
        assert!(!same_session_options(&a, &e));
        let mut f = a.clone();
        f.listen_port = 7000;
        assert!(!same_session_options(&a, &f));
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked torrent_`
Expected: FAIL to compile — `Settings` has no `torrent_max_peers`/`torrent_listen_port`; `SessionPlan` has no `max_peers`/`listen_port`.

- [ ] **Step 3: Implement the fields, defaults, clamping and plan**

In `src-tauri/src/settings.rs`:

```rust
    /// Forward the torrent listen port with UPnP (on by default; applies when the session starts or rebuilds).
    pub torrent_upnp: bool,
    /// How many peers one torrent may connect to (10–1000).
    pub torrent_max_peers: u32,
    /// Port peers use to reach this computer (1024–65535; 0 = pick a free port). Applies when the session starts or rebuilds.
    pub torrent_listen_port: u16,
    /// HTTP(S) URL of an IP blocklist for torrent peers (empty = none).
    pub torrent_blocklist_url: String,
```

In `Default for Settings`: `torrent_upnp: true, torrent_max_peers: 128, torrent_listen_port: 6881,` (replacing `torrent_upnp: false,`).

In `sanitize_torrent_fields` add:

```rust
        self.torrent_max_peers = self.torrent_max_peers.clamp(10, 1000);
        if self.torrent_listen_port != 0 && self.torrent_listen_port < 1024 {
            self.torrent_listen_port = 0;
        }
```

In `torrent_sync_needed` add:

```rust
        || old.torrent_max_peers != new.torrent_max_peers
        || old.torrent_listen_port != new.torrent_listen_port
```

In `src-tauri/src/torrent_map.rs`:

```rust
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SessionPlan {
    pub proxy: Option<String>,
    pub upnp: bool,
    pub blocklist_url: Option<String>,
    pub max_peers: usize,
    pub listen_port: u16,
    pub download_bps: Option<u32>,
    pub upload_bps: Option<u32>,
}
```

In `torrent_session_plan` add `max_peers: settings.torrent_max_peers as usize, listen_port: settings.torrent_listen_port,`. In `same_session_options` add `&& a.max_peers == b.max_peers && a.listen_port == b.listen_port`. Fix any remaining `SessionPlan { .. }` literal (the compiler will point at them).

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass, 0 failed; check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — record completion in the ledger)**

```bash
git add src-tauri/src/settings.rs src-tauri/src/torrent_map.rs
git commit -m "feat: add torrent port, peer limit and UPnP-default settings"
```

---

### Task 2: Engine wiring, busy-port fallback and engine status

**Files:**
- Modify: `src-tauri/src/engine_torrent.rs`

**Interfaces:**
- Consumes: Task 1's `SessionPlan.{max_peers, listen_port}` and `Settings.torrent_upnp`; existing `open_session`, `session_options`, `ensure_engine_locked`, `Engine`, `EngineStatus`, `engine_status`.
- Produces: `EngineStatus.{listen_port: u16, listen_warning: String}` (JSON `listenPort`/`listenWarning`); listener bound to `plan.listen_port`; `SessionOptions.peer_limit = Some(plan.max_peers)`; fallback to port 0 with warning.

- [ ] **Step 1: Write the failing status test**

In `src-tauri/src/engine_torrent.rs` `mod tests`, add:

```rust
    #[test]
    fn engine_status_serializes_listening_fields() {
        let s = EngineStatus {
            blocklist_error: "blocked".into(),
            engine_error: "failed".into(),
            listen_port: 6881,
            listen_warning: "Port 6881 could not be opened; using a random listening port.".into(),
        };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["blocklistError"], "blocked");
        assert_eq!(v["engineError"], "failed");
        assert_eq!(v["listenPort"], 6881);
        assert_eq!(v["listenWarning"], "Port 6881 could not be opened; using a random listening port.");
    }
```

- [ ] **Step 2: Run the test to verify it fails**

Run in `src-tauri/`: `cargo test --locked engine_status_serializes`
Expected: FAIL to compile — `EngineStatus` has no `listen_port`/`listen_warning`.

- [ ] **Step 3: Implement the session options, fallback and status**

In `EngineStatus` add:

```rust
    /// The port the current session listens on, or 0 when no engine exists yet.
    pub listen_port: u16,
    /// Why the configured listening port was replaced by a random one, or "".
    pub listen_warning: String,
```

In `Engine` add `listen_warning: Option<String>,`.

In `engine_status`:

```rust
pub async fn engine_status() -> EngineStatus {
    let engine = existing_engine().await;
    let blocklist_error = engine.as_ref().map(|e| e.blocklist_error.clone().unwrap_or_default()).unwrap_or_default();
    let engine_error = ENGINE_ERROR.lock().unwrap().clone().unwrap_or_default();
    let listen_port = engine.as_ref().and_then(|e| e.session.listen_addr()).map(|a| a.port()).unwrap_or(0);
    let listen_warning = engine.as_ref().and_then(|e| e.listen_warning.clone()).unwrap_or_default();
    EngineStatus { blocklist_error, engine_error, listen_port, listen_warning }
}
```

In `session_options` use the plan's port and peer limit:

```rust
        listen: Some(ListenerOptions {
            mode: ListenerMode::TcpAndUtp,
            listen_addr: (Ipv6Addr::UNSPECIFIED, plan.listen_port).into(),
            enable_upnp_port_forwarding: plan.upnp,
            ..Default::default()
        }),
        ...
        peer_limit: Some(plan.max_peers),
        ..Default::default()
```

In `ensure_engine_locked`, replace the plan/open block with (keep the desired plan for `Engine.plan` so later rate-limit syncs don't treat a fallback as a permanent mismatch):

```rust
        let plan = torrent_map::torrent_session_plan(&settings).map_err(anyhow::Error::msg)?;
        let requested_port = plan.listen_port;
        let desired_plan = plan.clone();
        let persistence_dir = data_dir().join("torrents").join("session");
        let first = open_session(default_dir, &plan, &persistence_dir, |blocklist, persist| {
            session_options(&plan, blocklist, persist)
        })
        .await;
        let (session, blocklist_error, listen_warning) = match first {
            Ok((session, blocklist_error)) => (session, blocklist_error, None),
            Err(_) if requested_port != 0 => {
                let mut fallback = desired_plan.clone();
                fallback.listen_port = 0;
                let (session, blocklist_error) = open_session(default_dir, &fallback, &persistence_dir, |blocklist, persist| {
                    session_options(&fallback, blocklist, persist)
                })
                .await?;
                (
                    session,
                    blocklist_error,
                    Some(format!("Port {requested_port} could not be opened; using a random listening port.")),
                )
            }
            Err(e) => return Err(e),
        };
        let engine = Arc::new(Engine {
            session,
            torrents: StdMutex::new(HashMap::new()),
            plan: desired_plan,
            blocklist_error,
            listen_warning,
        });
```

(`open_session` stays unchanged; if no fixed port is configured, the first error is returned as before. If a fixed port is busy, only the listener retry happens with port 0; blocklist/persistence retries already happen inside `open_session`.)

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all tests pass, 0 failed; check exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src-tauri/src/engine_torrent.rs
git commit -m "feat: bind torrents to the chosen port/peer limit with fallback status"
```

---

### Task 3: Settings UI for port, max peers and listening status

**Files:**
- Modify: `src/desktop/api.ts`
- Modify: `src/desktop/SettingsView.tsx`

**Interfaces:**
- Consumes: Task 1's `Settings.{torrentMaxPeers, torrentListenPort}`; Task 2's `TorrentEngineStatus.{listenPort, listenWarning}`.
- Produces: Settings Torrents rows (Listening port, Maximum peers per torrent), draft validation, status line and warning.

- [ ] **Step 1: Add the TS fields and settings UI**

In `src/desktop/api.ts`:

- Add to `Settings`: `torrentMaxPeers: number; torrentListenPort: number;`.
- Add to `TorrentEngineStatus`: `listenPort: number; listenWarning: string;`.

In `src/desktop/SettingsView.tsx`:

- Add state (next to the other drafts):

```tsx
  const [maxPeersDraft, setMaxPeersDraft] = useState(String(settings.torrentMaxPeers));
  const [listenPortDraft, setListenPortDraft] = useState(String(settings.torrentListenPort));
  const [listenPortError, setListenPortError] = useState('');
  const [listenPort, setListenPort] = useState(0);
  const [listenWarning, setListenWarning] = useState('');
```

- Add sync effects for the two drafts (keys `settings.torrentMaxPeers`, `settings.torrentListenPort`).
- Extend the existing engine-status effect: its dependency array becomes
  `[settings.torrentBlocklistUrl, settings.torrentUpnp, settings.torrentMaxPeers, settings.torrentListenPort]`, and the success handler also sets `setListenPort(s.listenPort)` and `setListenWarning(s.listenWarning)`.
- Add commit handlers:

```tsx
  const commitMaxPeers = () => {
    const n = Math.max(10, Math.min(1000, Math.floor(Number(maxPeersDraft) || 0)));
    setMaxPeersDraft(String(n));
    save({ torrentMaxPeers: n });
  };
  const commitListenPort = () => {
    const n = Math.floor(Number(listenPortDraft));
    if (!(n === 0 || (n >= 1024 && n <= 65535))) {
      setListenPortError('Use 1024–65535, or 0 for automatic.');
      return;
    }
    setListenPortError('');
    setListenPortDraft(String(n));
    save({ torrentListenPort: n });
  };
```

- Update the UPnP row description to: `Asks your router to open the torrent port, so more peers can connect. On by default. Applies straight away.`
- Add rows in the Torrents section after the UPnP row:

```tsx
        <div className="setrow">
          <div className="l">
            <b>Listening port</b>
            <span>Port other peers use to reach you (1024–65535). 0 picks a free port. Forward it on your router or leave UPnP on. Applies when the torrent session restarts.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Torrent listening port"
              inputMode="numeric"
              value={listenPortDraft}
              onChange={(e) => setListenPortDraft(e.target.value)}
              onBlur={commitListenPort}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
        {listenPortError && (
          <div className="setrow" style={{ display: 'block' }}>
            <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
              {listenPortError}
            </span>
          </div>
        )}
        <div className="setrow">
          <div className="l">
            <b>Maximum peers per torrent</b>
            <span>How many peers one torrent may connect to (10–1000). More peers can speed up a popular torrent; the session reconnects briefly when this changes.</span>
          </div>
          <div className="input" style={{ maxWidth: 140 }}>
            <input
              aria-label="Maximum peers per torrent"
              inputMode="numeric"
              value={maxPeersDraft}
              onChange={(e) => setMaxPeersDraft(e.target.value)}
              onBlur={commitMaxPeers}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </div>
        </div>
```

- Near the existing `engineError` / blocklist warning area (inside the Torrents section), add:

```tsx
        {listenWarning && (
          <div className="setrow" style={{ display: 'block' }}>
            <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
              {listenWarning}
            </span>
          </div>
        )}
        {listenPort > 0 && (
          <div className="setrow" style={{ display: 'block' }}>
            <span className="num" style={{ fontSize: 12 }}>
              Listening on port {listenPort}
              {settings.torrentUpnp ? ' · UPnP on' : ''}.
            </span>
          </div>
        )}
```

- [ ] **Step 2: Run the checks**

Run in `app/`: `npx tsc -b` then `npm run build`
Expected: both exit 0.

- [ ] **Step 3: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add src/desktop/api.ts src/desktop/SettingsView.tsx
git commit -m "feat: edit torrent listening port and peer limit, show listening status"
```

---

### Task 4: Verification, docs, installer and manual handover

**Files:**
- Modify: `docs/torrent-engine.md`

**Interfaces:** none.

- [ ] **Step 1: Update the engine doc**

In `docs/torrent-engine.md` "How torrents live in Spool", add a bullet/paragraph covering:
- UPnP is on by default; the listener uses the configured port (default 6881, 0 = random); if the
  configured port cannot be opened the session retries with a random port and Settings shows the
  warning; the current listening port is reported through `torrent_engine_status`.
- Maximum peers per torrent defaults to 128 (10–1000); changing UPnP, the port or the peer limit
  rebuilds the torrent session (running downloads pause and resume).
- Old settings files without the new fields get the new defaults; an explicit UPnP off stays off.

- [ ] **Step 2: Run the full checks**

In `src-tauri/`: `cargo test --locked` → all tests pass, 0 failed (record the actual count; the suite was 78 before this plan plus the new/updated tests); `cargo check --locked --all-targets` → exit 0, no warnings.
In `app/`: `npx tsc -b` → exit 0; `npm run build` → exit 0; `node scripts/check-version.mjs` → four `ok 1.0.6`; search `aria2` under `src` and `src-tauri/src` → no output.

- [ ] **Step 3: Build the installer**

Run in `app/`: `npx tauri build`
Expected: exit 0 → `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`. Do not install, commit or publish.

- [ ] **Step 4: Record the manual-check handover in the ledger (and final message)**

1. **Defaults/old files:** fresh or old settings without the new fields show UPnP on, port 6881 and 128 peers; an explicit saved UPnP off stays off.
2. **Validation:** port 0 saves; 6881 saves; 80/70000 show the inline error and do not save; max peers 1→10 / 5000→1000 normalize in the field and save; editing either triggers a brief torrent reconnect without losing downloads.
3. **Status/fallback:** with a torrent active, Settings shows "Listening on port 6881 · UPnP on" (or the configured port); setting the port to 0 shows a random port after the rebuild; setting it to a port another program is using still starts the engine, shows the "Port N could not be opened; using a random listening port." warning, and torrents keep working; changing back to a free port clears the warning.
4. **Speed:** on a popular public torrent, compare speed/connected peers with UPnP on vs off and with 128 vs a higher peer limit (e.g. 400); more inbound connections/peers and faster throughput where the network allows.
5. **Regressions:** blocklist/proxy/limits/seed controls still work; pause/resume; seeding restart; old settings keep loading; panel UI/row menu unaffected.

- [ ] **Step 5: Commit (only after the user's go-ahead; deferred — ledger)**

```bash
git add docs/torrent-engine.md
git commit -m "docs: describe torrent listening port, UPnP default and peer limit"
```
