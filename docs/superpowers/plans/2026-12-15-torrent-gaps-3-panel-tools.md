# Torrent gaps 3: panel tools — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Offline country codes in the peer rows, per-file selection checkboxes, and the engine workarounds (force recheck, force reannounce, edit trackers) — the Plan 3 chunk of the approved A/B/D design, built on Plans 1–2.

**Architecture:** A new `geoip.rs` reads a bundled DB-IP Lite `.mmdb` (CC BY 4.0) with `maxminddb`; `TorrentDetails.files` carry librqbit's real file indices and a truthful `selected` flag, driven by `Session::update_only_files`; one reload helper (delete from session keeping files, re-add from bytes) powers Recheck, a pause/unpause pair powers Reannounce, and `with_trackers` (hand-written bencode rewrite, `info` bytes copied verbatim) powers the tracker editor.

**Tech Stack:** Tauri 2, Rust (edition 2021), librqbit 9.1.0, `maxminddb = "0.34"`, DB-IP Lite country MMDB, React + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-15-torrent-gaps-design.md` (Plan 3 of three). Plans 1 (`2026-12-15-torrent-gaps-1-engine-session.md`) and 2 (`2026-12-15-torrent-gaps-2-seeding-queue.md`) must be complete first.

## Global Constraints

- librqbit 9.1.0 stays, unforked; no group-C features. One new crate: `maxminddb = "0.34"` (ISC).
- The DB-IP Lite database is bundled under CC BY 4.0 with the attribution "IP Geolocation by DB-IP — https://db-ip.com"; the file is committed with the app (the project rule about commits applies to it like any other file).
- `settings.json`/`jobs.json` from earlier builds keep loading (new fields serde-defaulted/camelCase); the 300 ms broadcast stays small (`selectedFiles` is one small optional list).
- No secrets; app version stays **1.0.6**; no visual redesign (existing styles and copy voice).
- Project rule: no commit, push, tag, publish or install without the user's explicit go-ahead. Commit steps are deferred; completion is recorded in the SDD ledger with test evidence.
- Paths are relative to the `app/` repo (`G:\idman\app`); Rust commands run in `src-tauri/`, frontend commands in `app/`.

## Review Focus

1. A peer whose IP is private, loopback, unparseable (e.g. IPv6 with brackets) or a missing/corrupt GeoIP database: peer rows keep every other column and show no code/error; a public IP gets a 2-letter code. Pinned by Task 1's GeoIP lookup tests and manual check 1.
2. A torrent with padding files or a partial selection: file rows use librqbit's real indices (not row positions), `selected` reflects `only_files`, selection survives pause/resume/restart, only selected files are fetched, and unchecking the last file is refused. Pinned by Task 3's `files_keep_librqbit_indices_and_selection` and manual check 2.
3. Editing trackers never changes the info hash, keeps other top-level values (e.g. `comment`), omits the announce keys when the list is empty, writes the cache atomically, reloads a paused station or a seeding torrent as decided, and refuses running/fetching jobs with "Pause first."; invalid tracker lines are rejected. Pinned by Task 4's `editing_trackers_keeps_the_info_hash` / `tracker_lines_are_validated_and_cleaned` and manual check 3.
4. Force recheck on a paused or done torrent when the cache file is missing (fall back to handle metadata), when the recheck ends, and when the job is removed mid-check: phase ends Paused/Saved/Seeding or the watcher stops; no job stays on "Checking…". Pinned by manual check 4 (watcher has no session-free seam).
5. Clicking Recheck/Reannounce/Edit trackers twice or during a session rebuild: refused cleanly or harmless, never a second handle or a corrupted cache. Pinned by Task 5's guards (`RECONFIGURING`, running/fetching checks) and manual check 5.

---

### Task 1: GeoIP database, fetch script and reader module

**Files:**
- Create: `src-tauri/resources/geoip/dbip-country-lite.mmdb` (downloaded by the script), `src-tauri/resources/geoip/README.md`, `scripts/fetch-geoip.mjs`, `src-tauri/src/geoip.rs`
- Modify: `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`

**Interfaces:**
- Consumes: nothing.
- Produces: `geoip::init(path: PathBuf)` (called once at setup), `pub fn geoip::country_of(ip: &str) -> String` (upper-case ISO alpha-2 or ""); bundled DB resource `geoip/dbip-country-lite.mmdb` in the installer.

- [ ] **Step 1: Add the database, script, attribution and dependency**

Create `app/scripts/fetch-geoip.mjs`:

```js
import { mkdirSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(root, 'src-tauri/resources/geoip/dbip-country-lite.mmdb');
const now = new Date();
const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;

function fetchBytes(url, redirects = 5) {
  return new Promise((resolvePromise, reject) => {
    get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolvePromise(fetchBytes(new URL(res.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        res.resume();
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolvePromise(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

const gz = await fetchBytes(url);
const db = gunzipSync(gz);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, db);
console.log(`wrote ${target} (${db.length} bytes) from ${url}`);
```

Run in `app/`: `node scripts/fetch-geoip.mjs`
Expected: writes `src-tauri/resources/geoip/dbip-country-lite.mmdb` (several MB) and prints the size.

Create `src-tauri/resources/geoip/README.md`:

```markdown
# GeoIP data

The torrent peers list shows an ISO country code for each peer IP using the
DB-IP Lite Country database (https://db-ip.com), licensed under CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/).

- `dbip-country-lite.mmdb` is the free monthly country database.
- Refresh it from `app/` with `node scripts/fetch-geoip.mjs` (downloads the
  current UTC month's `.mmdb.gz` from download.db-ip.com and gunzips it here).
- The database is read offline with the `maxminddb` crate; no IP is sent to a
  third party. If the file is missing or corrupt the country codes are empty.
```

In `src-tauri/Cargo.toml` add `maxminddb = "0.34"` under `sha2 = "0.10"`.

In `src-tauri/tauri.conf.json` `bundle.resources` add `"resources/geoip/": "geoip/",` beside the extension mapping.

In `src-tauri/src/lib.rs` add `mod geoip;` beside the other module declarations.

- [ ] **Step 2: Write the failing geoip tests**

Create `src-tauri/src/geoip.rs` containing only the test module for now:

```rust
//! Offline country lookup for peer IPs (DB-IP Lite Country, CC BY 4.0).

#[cfg(test)]
mod tests {
    use maxminddb::Reader;
    use std::net::IpAddr;
    use std::path::Path;

    fn test_reader() -> Reader<Vec<u8>> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geoip/dbip-country-lite.mmdb");
        Reader::open_readfile(path).expect("bundled geoip database")
    }

    #[test]
    fn bundled_database_finds_a_country_for_a_public_address() {
        let reader = test_reader();
        assert_eq!(super::lookup(&reader, "8.8.8.8".parse().unwrap()), "US");
        assert_eq!(super::lookup(&reader, "127.0.0.1".parse().unwrap()), "");
        assert_eq!(super::lookup(&reader, "::1".parse().unwrap()), "");
    }

    #[test]
    fn bad_addresses_are_empty() {
        assert_eq!(super::country_of("not an ip"), "");
        let _: IpAddr = "8.8.8.8".parse().unwrap();
    }
}
```

- [ ] **Step 3: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked geoip`
Expected: FAIL to compile — `cannot find function lookup`, `cannot find function country_of`.

- [ ] **Step 4: Implement `geoip.rs` and call `init` at setup**

Write `src-tauri/src/geoip.rs`:

```rust
//! Offline country lookup for peer IPs (DB-IP Lite Country, CC BY 4.0).

use maxminddb::{path, Reader};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::OnceLock;

static DB_PATH: OnceLock<PathBuf> = OnceLock::new();
static READER: OnceLock<Option<Reader<Vec<u8>>>> = OnceLock::new();

/// Remember where the bundled database lives (called once from the app setup).
pub fn init(path: PathBuf) {
    let _ = DB_PATH.set(path);
}

fn reader() -> Option<&'static Reader<Vec<u8>>> {
    READER
        .get_or_init(|| {
            let path = DB_PATH.get()?;
            Reader::open_readfile(path).ok()
        })
        .as_ref()
}

/// ISO 3166-1 alpha-2 country code for a peer IP, upper-case; "" when unknown or no database.
pub fn country_of(ip: &str) -> String {
    let Ok(addr) = ip.parse::<IpAddr>() else { return String::new() };
    let Some(reader) = reader() else { return String::new() };
    lookup(reader, addr)
}

fn lookup(reader: &Reader<Vec<u8>>, addr: IpAddr) -> String {
    let Ok(result) = reader.lookup(addr) else { return String::new() };
    let country: Option<&str> = result.decode_path(&path!["country", "iso_code"]).ok().flatten();
    country.map(|c| c.to_ascii_uppercase()).unwrap_or_default()
}
```

Keep the test module from Step 2 at the bottom.

In `src-tauri/src/lib.rs`, in the setup closure where the app handle is available (next to the extension resource lookup or before the first startup spawn), add:

```rust
            if let Ok(dir) = app.path().resource_dir() {
                crate::geoip::init(dir.join("geoip").join("dbip-country-lite.mmdb"));
            }
```

(If the setup closure's handle has a different name, use that handle; `tauri::Manager` is already in scope for `resource_dir`.)

- [ ] **Step 5: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked geoip` then `cargo test --locked`
Expected: geoip tests pass (including the US lookup); full suite 0 failed. (`Cargo.lock` is updated by `cargo check`/`cargo test` without `--locked` if needed; run `cargo test --locked` afterwards to confirm the lock is settled.)

- [ ] **Step 6: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json src-tauri/src/geoip.rs src-tauri/src/lib.rs src-tauri/resources/geoip scripts/fetch-geoip.mjs
git commit -m "feat: bundle the DB-IP Lite country database for peer country codes"
```

---

### Task 2: Country codes in the peers list and docs

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`, `src-tauri/src/engine_torrent.rs`, `src/desktop/api.ts`, `src/desktop/TorrentsView.tsx`, `src/desktop/SettingsView.tsx`, `docs/torrent-engine.md`

**Interfaces:**
- Consumes: Task 1's `geoip::country_of`.
- Produces: `torrent_map::TorrentPeer.country: String`; TS `TorrentPeer.country: string`; peer rows show `· XX` with the country name on hover; Settings attribution; docs section.

- [ ] **Step 1: Add the DTO field and the engine fill**

In `src-tauri/src/torrent_map.rs`, add `pub country: String,` to `TorrentPeer`; in `peers_from_json` add `country: String::new(),` to the built row; update every expected `TorrentPeer { … }` literal in the tests to include `country: String::new(),`.

In `src-tauri/src/engine_torrent.rs` `details`, after building `torrent_map::details_from(...)`, fill:

```rust
    let mut details = torrent_map::details_from(&stats, &files, &peers, &trackers);
    for peer in &mut details.peers {
        peer.country = crate::geoip::country_of(&peer.ip);
    }
    details
```

- [ ] **Step 2: Update the TS type and the panel row**

In `src/desktop/api.ts` `TorrentPeer` add `country: string;` after `uploaded`.

In `src/desktop/TorrentsView.tsx` add a helper above `proxyNote`:

```ts
function countryName(code: string): string {
  if (!code) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}
```

In the peer row (the first `<span>`), append `{p.country ? ` · ${p.country}` : ''}` after the connection part, and add `title={p.country ? countryName(p.country) : undefined}` to that span.

In `src/desktop/SettingsView.tsx`, at the end of the Torrents section add:

```tsx
        <div className="setrow">
          <div className="l">
            <span>Peer country codes use the DB-IP Lite database (https://db-ip.com), CC BY 4.0.</span>
          </div>
        </div>
```

- [ ] **Step 3: Add the GeoIP section to `docs/torrent-engine.md`**

Append:

```markdown
## Country codes (GeoIP)

The peers list shows an ISO 3166-1 alpha-2 country code from a bundled
DB-IP Lite Country database (CC BY 4.0, https://db-ip.com) at
`src-tauri/resources/geoip/dbip-country-lite.mmdb`. It is read offline with
`maxminddb`; no IP leaves the machine. Refresh the file from `app/` with
`node scripts/fetch-geoip.mjs` (current UTC month). If the file is missing or
corrupt, codes are empty and everything else keeps working.
```

- [ ] **Step 4: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets` → all pass, exit 0, no warnings.
Run in `app/`: `npx tsc -b` then `npm run build` → exit 0 for both.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs src/desktop/api.ts src/desktop/TorrentsView.tsx src/desktop/SettingsView.tsx docs/torrent-engine.md
git commit -m "feat: show peer country codes from the bundled GeoIP database"
```

---

### Task 3: Per-file selection

**Files:**
- Modify: `src-tauri/src/jobs.rs`, `src-tauri/src/torrent_map.rs`, `src-tauri/src/engine_torrent.rs`, `src-tauri/src/lib.rs`, `src/desktop/api.ts`, `src/desktop/TorrentsView.tsx`

**Interfaces:**
- Consumes: Plan 1's `attach_or_add`/`add_options`, Plan 2's `start_seeding`, `details`, `metadata_files`.
- Produces: `TorrentInfo.selected_files: Option<Vec<usize>>` (`selectedFiles`); `TorrentFile.index: usize`; `details_from(stats, files: &[(usize, String, u64)], peers, trackers, only_files: Option<&[usize]>)`; `add_options(folder, only_files)` / `add_with` / `attach_or_add` take `only_files: Option<&[usize]>`; `engine_torrent::set_files(gid, only)`; lib command `torrent_set_files`; TS `api.setTorrentFiles`, `TorrentFile.index`, `TorrentInfo.selectedFiles`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/jobs.rs`, extend `torrent_info_uses_camel_case_and_defaults`: add `selected_files: None,` to the `TorrentInfo { … }` literal and:

```rust
        assert!(v["selectedFiles"].is_null());
        let picked = crate::jobs::TorrentInfo { selected_files: Some(vec![0, 2]), ..Default::default() };
        assert_eq!(serde_json::to_value(&picked).unwrap()["selectedFiles"], serde_json::json!([0, 2]));
```

In `src-tauri/src/torrent_map.rs` `mod tests`, add:

```rust
    #[test]
    fn files_keep_librqbit_indices_and_selection() {
        let stats = serde_json::json!({ "state": "live", "file_progress": [10, 20, 30] });
        let files = vec![(0usize, "a.txt".to_string(), 100u64), (2usize, "c.txt".to_string(), 50u64)];
        let none = serde_json::json!({});
        let d = details_from(&stats, &files, &none, &[], Some(&[2]));
        assert_eq!(d.files.len(), 2);
        assert_eq!(d.files[0].index, 0);
        assert_eq!(d.files[0].done, 10);
        assert!(!d.files[0].selected);
        assert_eq!(d.files[1].index, 2);
        assert_eq!(d.files[1].done, 30);
        assert!(d.files[1].selected);
        let all = details_from(&stats, &files, &none, &[], None);
        assert!(all.files.iter().all(|f| f.selected));
    }
```

Update every existing test call of `details_from` to the new signature: the files list becomes `(index, name, len)` items and the last argument is `None`; expected `TorrentFile` values need their `index` (the position in the passed files). Update tests that build files for details accordingly.

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked files_keep_librqbit`
Expected: FAIL to compile — `no field selected_files`, missing `index`, wrong `details_from` argument count.

- [ ] **Step 3: Implement the types and mapping**

In `src-tauri/src/jobs.rs` add to `TorrentInfo` after `seeding`:

```rust
    /// Files to fetch (librqbit file indices); None = all files.
    pub selected_files: Option<Vec<usize>>,
```

In `src-tauri/src/torrent_map.rs`:
1. `TorrentFile` gains `pub index: usize,` as its first field.
2. `Resolved.files` becomes `Vec<(usize, String, u64)>` (the librqbit file index, name, length). In `resolved_from`, enumerate `iter_file_details()` before filtering padding:

```rust
        files: list
            .info
            .iter_file_details()
            .enumerate()
            .filter(|(_, d)| !d.attrs().padding)
            .map(|(i, d)| (i, d.filename.to_pathbuf().to_string_lossy().to_string(), d.len))
            .collect(),
```

3. `metadata_files` returns `Option<Vec<(usize, String, u64)>>`:

```rust
    handle.with_metadata(|m| {
        m.file_infos
            .iter()
            .enumerate()
            .filter(|(_, f)| !f.attrs.padding)
            .map(|(i, f)| (i, f.relative_filename.to_string_lossy().to_string(), f.len))
            .collect()
    }).ok()
```

4. `details_from` signature and body:

```rust
pub(crate) fn details_from(
    stats: &Value,
    files: &[(usize, String, u64)],
    peers_snapshot: &Value,
    trackers: &[String],
    only_files: Option<&[usize]>,
) -> TorrentDetails {
    let progress: Vec<u64> = stats
        .get("file_progress")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| v.as_u64().unwrap_or(0)).collect())
        .unwrap_or_default();
    let files = files
        .iter()
        .map(|(index, name, length)| TorrentFile {
            index: *index,
            name: name.clone(),
            length: *length,
            done: progress.get(*index).copied().unwrap_or(0).min(*length),
            selected: only_files.map_or(true, |s| s.contains(index)),
        })
        .collect();
    TorrentDetails { files, peers: peers_from_json(peers_snapshot), trackers: trackers.to_vec() }
}
```

Run `cargo test --locked torrent_map` → the new test passes.

Then update the engine (`src-tauri/src/engine_torrent.rs`):
- Every destructuring of `Resolved.files`/`metadata_files` `(name, len)` becomes `(index, name, len)` / `(_, name, _)`: folders (`resolved.files.len() >= 2` unchanged), completion names (`map(|(_, name, _)| name)`), `torrent_files_present` name lists in `startup` and `start_seeding`.
- `add_options(folder: &Path, only_files: Option<&[usize]>)` sets `only_files: only_files.map(|s| s.to_vec()),`; `add_with(engine, bytes, folder, only_files)` and `attach_or_add(engine, run, resolved, only_files)` pass it through; `reload` (Plan 3 Task 5) likewise.
- `download`: read `let only = jobs.get(job_id).and_then(|j| j.torrent.selected_files);` and call `attach_or_add(&engine, run, &resolved, only.as_deref())`.
- `startup`'s cache-restore loop calls `attach_or_add(&engine, &run, &resolved, job.torrent.selected_files.as_deref())`.
- `start_seeding` (Plan 2) calls `attach_or_add(&engine, &run, &resolved, only.as_deref())`.
- `details`: `let only = handle.only_files();` then `details_from(&stats, &files, &peers, &trackers, only.as_deref())` (then the country fill).
- Add:

```rust
/// Saves the file selection on a live handle (librqbit file indices; None = every file).
pub async fn set_files(gid: &str, only: Option<Vec<usize>>) -> Result<(), String> {
    let gid = gid.trim().to_ascii_lowercase();
    let Some(engine) = existing_engine().await else { return Ok(()) };
    let handle = engine.torrents.lock().unwrap().get(&gid).cloned();
    let Some(handle) = handle else { return Ok(()) };
    let all: Vec<usize> = metadata_files(&handle).unwrap_or_default().into_iter().map(|(i, _, _)| i).collect();
    if all.is_empty() {
        return Ok(());
    }
    let wanted: Vec<usize> = match only {
        None => all,
        Some(mut list) => {
            list.sort_unstable();
            list.dedup();
            if list.is_empty() {
                return Err("Select at least one file.".into());
            }
            if list.iter().any(|i| !all.contains(i)) {
                return Err("That file is not in this torrent.".into());
            }
            list
        }
    };
    let set: std::collections::HashSet<usize> = wanted.into_iter().collect();
    engine.session.update_only_files(&handle, &set).await.map_err(|e| format!("{e:#}"))?;
    Ok(())
}
```

In `src-tauri/src/lib.rs` add:

```rust
#[tauri::command]
async fn torrent_set_files(id: String, only_files: Option<Vec<usize>>) -> Result<(), String> {
    let c = core();
    let job = c.jobs.get(&id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    if let Some(list) = &only_files {
        if list.is_empty() {
            return Err("Select at least one file.".into());
        }
    }
    let gid = job.torrent.gid.clone();
    if !gid.is_empty() {
        engine_torrent::set_files(&gid, only_files.clone()).await?;
    }
    c.jobs.update(&id, |j| j.torrent.selected_files = only_files);
    Ok(())
}
```

and register `torrent_set_files` in the `generate_handler!` list.

- [ ] **Step 4: Add the TS types, the API call and the checkboxes**

In `src/desktop/api.ts`: `TorrentFile` gains `index: number;`; `TorrentInfo` gains `selectedFiles: number[] | null;`; add to the `api` object:

```ts
  setTorrentFiles: (id: string, onlyFiles: number[] | null) => call<void>('torrent_set_files', { id, onlyFiles }),
```

In `src/desktop/TorrentsView.tsx`:
1. `useTorrentDetails` also returns an updater:

```ts
  const setFileSelected = (index: number, selected: boolean) => {
    setDetails((d) => (d ? { ...d, files: d.files.map((f) => (f.index === index ? { ...f, selected } : f)) } : d));
  };
  ...
  return { details, speeds, setFileSelected };
```

(add `setFileSelected` to the return type annotation).
2. In `TorrentPanel` destructure `setFileSelected`; add `const [fileError, setFileError] = useState('');` and:

```tsx
  const toggleFile = (index: number, on: boolean) => {
    if (!details) return;
    const next = details.files.map((f) => (f.index === index ? { ...f, selected: on } : f));
    const picked = next.filter((f) => f.selected).map((f) => f.index);
    if (picked.length === 0) {
      setFileError('Keep at least one file selected.');
      return;
    }
    setFileError('');
    const all = picked.length === next.length;
    setFileSelected(index, on);
    void api.setTorrentFiles(job.id, all ? null : picked).catch((e) => {
      setFileSelected(index, !on);
      setFileError(typeof e === 'string' ? e : 'That file selection did not save.');
    });
  };
```

3. Replace the Files rows with checkbox rows (`key={f.index}`, `disabled={job.status === 'done' || job.torrent.fetchingMetadata}`, `aria-label={`Download ${f.name}`}`, `checked={f.selected}`, `onChange={(e) => toggleFile(f.index, e.target.checked)}`) and show `{fileError && <div className="tnote" role="alert">{fileError}</div>}` in the Files section.

- [ ] **Step 5: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets` → all pass, no warnings.
Run in `app/`: `npx tsc -b` then `npm run build` → exit 0.

- [ ] **Step 6: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/jobs.rs src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs src-tauri/src/lib.rs src/desktop/api.ts src/desktop/TorrentsView.tsx
git commit -m "feat: per-file selection checkboxes backed by update_only_files"
```

---

### Task 4: Tracker rewrite and tracker validation helpers

**Files:**
- Modify: `src-tauri/src/torrent_map.rs`, `src-tauri/src/engine_torrent.rs` (tests)

**Interfaces:**
- Consumes: `has_scheme` (Plan 1), `trackers_from_bytes`/`torrent_from_bytes` (engine).
- Produces: `pub(crate) fn torrent_map::with_trackers(bytes: &[u8], trackers: &[String]) -> anyhow::Result<Vec<u8>>`; `pub(crate) fn tracker_is_valid(line: &str) -> bool`; `pub(crate) fn normalize_trackers(lines: &[String]) -> Result<Vec<String>, String>`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/engine_torrent.rs` `mod tests` add:

```rust
    #[test]
    fn editing_trackers_keeps_the_info_hash() {
        let original: &[u8] = b"d8:announce15:http://a.test/A7:comment5:hello4:infod6:lengthi3e4:name5:a.txt12:piece lengthi16384e6:pieces20:abcdefghijklmnopqrstee";
        let before = librqbit::torrent_from_bytes(original).unwrap().info_hash.as_string();
        let edited = torrent_map::with_trackers(original, &["udp://x.test:80/announce".into(), "https://y.test/announce".into()]).unwrap();
        let parsed = librqbit::torrent_from_bytes(&edited).unwrap();
        assert_eq!(parsed.info_hash.as_string(), before);
        assert_eq!(parsed.comment.as_ref().map(|c| c.as_ref()), Some(&b"hello"[..]));
        assert_eq!(trackers_from_bytes(&edited), vec!["udp://x.test:80/announce".to_string(), "https://y.test/announce".to_string()]);
        let cleared = torrent_map::with_trackers(original, &[]).unwrap();
        assert!(trackers_from_bytes(&cleared).is_empty());
        assert_eq!(librqbit::torrent_from_bytes(&cleared).unwrap().info_hash.as_string(), before);
        assert!(torrent_map::with_trackers(b"not bencode", &["http://a.test/A".into()]).is_err());
    }
```

In `src-tauri/src/torrent_map.rs` `mod tests` add:

```rust
    #[test]
    fn tracker_lines_are_validated_and_cleaned() {
        assert!(tracker_is_valid("http://tracker.test/announce"));
        assert!(tracker_is_valid("https://tracker.test:443/announce"));
        assert!(tracker_is_valid("udp://tracker.test:6969/announce"));
        assert!(!tracker_is_valid("ftp://tracker.test/announce"));
        assert!(!tracker_is_valid("tracker.test/announce"));
        assert!(!tracker_is_valid("udp://"));
        let input = vec![" http://a.test/A ".to_string(), "http://a.test/A".to_string(), "udp://b.test:80/B".to_string(), String::new()];
        assert_eq!(normalize_trackers(&input).unwrap(), vec!["http://a.test/A".to_string(), "udp://b.test:80/B".to_string()]);
        assert!(normalize_trackers(&["nope".to_string()]).is_err());
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run in `src-tauri/`: `cargo test --locked editing_trackers` and `cargo test --locked tracker_lines`
Expected: FAIL to compile — `with_trackers`, `tracker_is_valid`, `normalize_trackers` missing.

- [ ] **Step 3: Implement the bencode rewrite and validators**

Add to `src-tauri/src/torrent_map.rs`:

```rust
/// One tracker line is usable when it parses as an http, https or udp URL with a host.
pub(crate) fn tracker_is_valid(line: &str) -> bool {
    let line = line.trim();
    if line.chars().any(char::is_whitespace) {
        return false;
    }
    if !(has_scheme(line, "http://") || has_scheme(line, "https://") || has_scheme(line, "udp://")) {
        return false;
    }
    match reqwest::Url::parse(line) {
        Ok(u) => u.host_str().map(|h| !h.is_empty()).unwrap_or(false),
        Err(_) => false,
    }
}

/// Trim, validate and de-duplicate the editor's lines, keeping their order.
pub(crate) fn normalize_trackers(lines: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for raw in lines {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if !tracker_is_valid(line) {
            return Err(format!("Not a tracker address: {line}"));
        }
        if !out.iter().any(|t| t == line) {
            out.push(line.to_string());
        }
    }
    Ok(out)
}

/// Rewrite the top-level `announce` (first tracker) and `announce-list` keys of a `.torrent`,
/// keeping every other top-level value — including the whole `info` dict — byte-for-byte, so
/// the info hash never changes. An empty list removes both keys.
pub(crate) fn with_trackers(bytes: &[u8], trackers: &[String]) -> anyhow::Result<Vec<u8>> {
    fn bad(msg: &str) -> anyhow::Error {
        anyhow::anyhow!("not a valid .torrent: {msg}")
    }
    fn skip(b: &[u8], i: usize) -> anyhow::Result<usize> {
        match *b.get(i).ok_or_else(|| bad("short value"))? {
            b'i' => {
                let mut p = i + 1;
                while p < b.len() && b[p] != b'e' {
                    p += 1;
                }
                if p >= b.len() {
                    return Err(bad("unterminated number"));
                }
                Ok(p + 1)
            }
            b'l' => {
                let mut p = i + 1;
                while *b.get(p).ok_or_else(|| bad("unterminated list"))? != b'e' {
                    p = skip(b, p)?;
                }
                Ok(p + 1)
            }
            b'd' => {
                let mut p = i + 1;
                while *b.get(p).ok_or_else(|| bad("unterminated dictionary"))? != b'e' {
                    p = skip(b, p)?;
                    p = skip(b, p)?;
                }
                Ok(p + 1)
            }
            b'0'..=b'9' => {
                let mut p = i;
                while p < b.len() && b[p].is_ascii_digit() {
                    p += 1;
                }
                if b.get(p) != Some(&b':') {
                    return Err(bad("bad string length"));
                }
                let len: usize = std::str::from_utf8(&b[i..p]).map_err(|_| bad("bad string length"))?.parse().map_err(|_| bad("bad string length"))?;
                let end = (p + 1).checked_add(len).ok_or_else(|| bad("string too long"))?;
                if end > b.len() {
                    return Err(bad("short string"));
                }
                Ok(end)
            }
            _ => Err(bad("bad bencode value")),
        }
    }
    fn put_bytes(out: &mut Vec<u8>, s: &[u8]) {
        out.extend_from_slice(s.len().to_string().as_bytes());
        out.push(b':');
        out.extend_from_slice(s);
    }
    fn bytes_value(s: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        put_bytes(&mut v, s);
        v
    }
    if bytes.first() != Some(&b'd') {
        return Err(bad("not a dictionary"));
    }
    let mut p = 1usize;
    let mut kept: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let mut has_info = false;
    while *bytes.get(p).ok_or_else(|| bad("unterminated dictionary"))? != b'e' {
        let key_end = skip(bytes, p)?;
        let colon = bytes[p..key_end].iter().position(|&c| c == b':').ok_or_else(|| bad("bad key"))? + p;
        if !bytes[p].is_ascii_digit() {
            return Err(bad("non-string key"));
        }
        let key = bytes[colon + 1..key_end].to_vec();
        let value_start = key_end;
        let value_end = skip(bytes, value_start)?;
        if key == b"info" {
            has_info = true;
        }
        if key != b"announce" && key != b"announce-list" {
            kept.push((key, bytes[value_start..value_end].to_vec()));
        }
        p = value_end;
    }
    if p + 1 != bytes.len() {
        return Err(bad("trailing bytes"));
    }
    if !has_info {
        return Err(bad("missing info"));
    }
    if let Some(first) = trackers.first() {
        kept.push((b"announce".to_vec(), bytes_value(first.as_bytes())));
        let mut list = vec![b'l'];
        for t in trackers {
            list.push(b'l');
            put_bytes(&mut list, t.as_bytes());
            list.push(b'e');
        }
        list.push(b'e');
        kept.push((b"announce-list".to_vec(), list));
    }
    kept.sort_by(|a, b| a.0.cmp(&b.0));
    let mut out = vec![b'd'];
    for (key, value) in kept {
        put_bytes(&mut out, &key);
        out.extend_from_slice(&value);
    }
    out.push(b'e');
    Ok(out)
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets`
Expected: all pass, exit 0, no warnings.

- [ ] **Step 5: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/torrent_map.rs src-tauri/src/engine_torrent.rs
git commit -m "feat: rewrite torrent trackers without touching the info dictionary"
```

---

### Task 5: Reload, Recheck, Reannounce, tracker editor and panel actions

**Files:**
- Modify: `src-tauri/src/engine_torrent.rs`, `src-tauri/src/lib.rs`, `src/desktop/api.ts`, `src/desktop/TorrentsView.tsx`

**Interfaces:**
- Consumes: Task 4's `with_trackers`/`normalize_trackers`, Task 3's selection-aware `attach_or_add`/`add_with`, Plan 1's `ensure_engine`/`RECONFIGURING`, Plan 2's poller.
- Produces: `pub async fn engine_torrent::recheck(job_id: &str) -> Result<(), String>`; `pub async fn engine_torrent::reannounce(job_id: &str) -> Result<(), String>`; `pub async fn engine_torrent::set_trackers(job_id: &str, trackers: Vec<String>) -> Result<(), String>`; lib commands `torrent_recheck`, `torrent_reannounce`, `torrent_set_trackers`; TS `api.torrentRecheck`, `api.torrentReannounce`, `api.setTorrentTrackers`, `trackerLines`.

- [ ] **Step 1: Write the engine helpers**

In `src-tauri/src/engine_torrent.rs`:

1. `add_options`/`add_with` gain `paused: bool` (Plan 3 Task 3 added `only_files`); `attach_or_add` keeps its signature and uses `paused: false`. Then add:

```rust
fn downloading_or_fetching(job: &Job) -> bool {
    job.is_running() || job.torrent.fetching_metadata
}

fn reload_guard(job: &Job) -> Result<(), String> {
    if RECONFIGURING.load(Ordering::SeqCst) {
        return Err("Torrents are reconnecting — try again in a moment.".into());
    }
    if downloading_or_fetching(job) {
        return Err("Pause first.".into());
    }
    Ok(())
}

fn cached_bytes(job: &Job, engine: Option<&Engine>) -> Option<Vec<u8>> {
    if let Some(bytes) = torrent_map::torrent_cache_path(&job.torrent.gid).and_then(|p| std::fs::read(p).ok()) {
        return Some(bytes);
    }
    let handle = engine?.torrents.lock().unwrap().get(&job.torrent.gid).cloned()?;
    handle.with_metadata(|m| m.torrent_bytes.to_vec()).ok().filter(|b| !b.is_empty())
}

/// Delete the session handle (keep files) and add it again from `bytes`, paused or not,
/// keeping the job's folder and file selection. Registers the handle and rebases uploads.
async fn reload_job(job_id: &str, bytes: &[u8], paused: bool) -> Result<Arc<ManagedTorrent>, String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    let dir = PathBuf::from(&job.dir);
    let hash = if job.torrent.info_hash.is_empty() { job.torrent.gid.clone() } else { job.torrent.info_hash.clone() };
    let hash = hash.trim().to_ascii_lowercase();
    if hash.is_empty() {
        return Err("That torrent has no metadata yet.".into());
    }
    let engine = ensure_engine(&dir).await.map_err(|e| format!("{e:#}"))?;
    delete_from_session(&engine, &hash).await;
    let run = TorrentRun { url: job.url.clone(), dir: dir.clone() };
    let resolved = parse_bytes(&engine.session, &dir, bytes.to_vec()).await.map_err(|e| format!("{e:#}"))?;
    let folder = torrent_map::torrent_folder(&dir, &resolved.name, resolved.files.len() >= 2);
    let handle = add_with(&engine, bytes, &folder, job.torrent.selected_files.as_deref(), paused).await.map_err(|e| format!("{e:#}"))?;
    if !paused {
        ensure_running(&engine, &handle).await.map_err(|e| format!("{e:#}"))?;
    }
    engine.torrents.lock().unwrap().insert(resolved.hash.clone(), handle.clone());
    let trackers = trackers_of(&handle);
    let new_hash = resolved.hash.clone();
    let name = resolved.name.clone();
    jobs.update(job_id, |j| {
        j.torrent.gid = new_hash.clone();
        j.torrent.info_hash = new_hash;
        j.torrent.name = name;
        j.torrent.trackers = trackers;
        j.torrent.fetching_metadata = false;
    });
    rebase_job_uploaded(&jobs, job_id, &handle);
    Ok(handle)
}

/// Watch a reloaded paused/saved torrent until librqbit stops initializing and show its phase.
fn spawn_reload_watcher(job_id: String) {
    tauri::async_runtime::spawn(async move {
        let jobs = crate::core::core().jobs.clone();
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Some(job) = jobs.get(&job_id) else { break };
            if job.phase != "Checking…" {
                break;
            }
            let Some(engine) = existing_engine().await else { break };
            let handle = engine.torrents.lock().unwrap().get(&job.torrent.gid).cloned();
            let Some(handle) = handle else { break };
            let state = state_of(&handle);
            if state == "initializing" {
                continue;
            }
            let phase = match (job.status, job.torrent.seeding) {
                (Status::Done, true) => "Seeding",
                (Status::Done, false) => "Saved",
                (Status::Paused, _) => "Paused",
                (Status::Error, _) => "Failed",
                _ => continue,
            };
            jobs.update(&job_id, |j| {
                if j.phase == "Checking…" {
                    j.phase = phase.into();
                }
            });
            break;
        }
    });
}
```

2. Add commands:

```rust
/// Force a recheck of a paused or finished torrent by reloading it from its cached bytes.
pub async fn recheck(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    if job.status != Status::Paused && job.status != Status::Done {
        return Err("Pause the torrent first.".into());
    }
    let engine = existing_engine().await;
    let bytes = cached_bytes(&job, engine.as_deref()).ok_or_else(|| "No .torrent metadata is available for this torrent.".to_string())?;
    let paused = !(job.status == Status::Done && job.torrent.seeding);
    jobs.update(job_id, |j| j.phase = "Checking…".into());
    if let Err(e) = reload_job(job_id, &bytes, paused).await {
        let fallback = if job.status == Status::Paused { "Paused" } else if job.torrent.seeding { "Seeding" } else { "Saved" };
        jobs.update(job_id, |j| j.phase = fallback.into());
        return Err(e);
    }
    spawn_reload_watcher(job_id.to_string());
    Ok(())
}

/// Re-announce a seeding torrent (pause + unpause builds a fresh peer stream with announce).
pub async fn reannounce(job_id: &str) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    if job.status != Status::Done || !job.torrent.seeding {
        return Err("Only a seeding torrent can be re-announced.".into());
    }
    let engine = existing_engine().await.ok_or_else(|| "Start seeding first.".to_string())?;
    let handle = engine.torrents.lock().unwrap().get(&job.torrent.gid.to_ascii_lowercase()).cloned().ok_or_else(|| "Start seeding first.".to_string())?;
    engine.session.pause(&handle).await.map_err(|e| format!("{e:#}"))?;
    engine.session.unpause(&handle).await.map_err(|e| format!("{e:#}"))?;
    Ok(())
}

/// Replace a paused/finished torrent's trackers: rewrite the cached .torrent (info bytes kept),
/// update the job, and reload a live handle from the new bytes.
pub async fn set_trackers(job_id: &str, trackers: Vec<String>) -> Result<(), String> {
    let jobs = crate::core::core().jobs.clone();
    let job = jobs.get(job_id).ok_or_else(|| "That torrent is gone.".to_string())?;
    if job.engine != "torrent" {
        return Err("That is not a torrent.".into());
    }
    reload_guard(&job)?;
    let trackers = torrent_map::normalize_trackers(&trackers)?;
    let engine = existing_engine().await;
    let bytes = cached_bytes(&job, engine.as_deref()).ok_or_else(|| "No .torrent metadata to edit yet.".to_string())?;
    let new_bytes = torrent_map::with_trackers(&bytes, &trackers).map_err(|e| format!("{e:#}"))?;
    if let Some(cache) = torrent_map::torrent_cache_path(&job.torrent.gid) {
        if let Some(parent) = cache.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = cache.with_extension("torrent.tmp");
        std::fs::write(&tmp, &new_bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &cache).map_err(|e| e.to_string())?;
    }
    jobs.update(job_id, |j| j.torrent.trackers = trackers.clone());
    let has_handle = engine.as_ref().map(|e| e.torrents.lock().unwrap().contains_key(&job.torrent.gid.to_ascii_lowercase())).unwrap_or(false);
    if has_handle {
        if job.status == Status::Done && job.torrent.seeding {
            jobs.update(job_id, |j| j.phase = "Checking…".into());
            reload_job(job_id, &new_bytes, false).await?;
            spawn_reload_watcher(job_id.to_string());
        } else if job.status == Status::Paused {
            reload_job(job_id, &new_bytes, true).await?;
        }
    }
    Ok(())
}
```

3. In `src-tauri/src/lib.rs` add the three commands (`torrent_recheck`, `torrent_reannounce`, `torrent_set_trackers` taking `id: String`, `trackers: Vec<String>` and returning `Result<(), String>` via the engine functions) and register them in `generate_handler!`.

- [ ] **Step 2: Add the API helpers, panel actions and tracker editor**

In `src/desktop/api.ts` add to the `api` object:

```ts
  torrentRecheck: (id: string) => call<void>('torrent_recheck', { id }),
  torrentReannounce: (id: string) => call<void>('torrent_reannounce', { id }),
  setTorrentTrackers: (id: string, trackers: string[]) => call<void>('torrent_set_trackers', { id, trackers }),
```

and above `export function on`:

```ts
/** Editor text → cleaned tracker list, or an error message for the first bad line. */
export function trackerLines(text: string): { trackers: string[]; error: string } {
  const seen = new Set<string>();
  const trackers: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (!lower.startsWith('http://') && !lower.startsWith('https://') && !lower.startsWith('udp://')) {
      return { trackers: [], error: `Not a tracker address: ${line}` };
    }
    try {
      if (!new URL(line).hostname) return { trackers: [], error: `Not a tracker address: ${line}` };
    } catch {
      return { trackers: [], error: `Not a tracker address: ${line}` };
    }
    if (!seen.has(line)) {
      seen.add(line);
      trackers.push(line);
    }
  }
  return { trackers, error: '' };
}
```

In `src/desktop/TorrentsView.tsx` `TorrentPanel`:
1. State: `const [editingTrackers, setEditingTrackers] = useState(false); const [trackerDraft, setTrackerDraft] = useState(''); const [trackerError, setTrackerError] = useState('');`
2. Trackers section: when not editing, show the existing list plus an **Edit** button (`disabled={isRunning(job) || job.torrent.fetchingMetadata}`; onClick sets draft to `trackers.join('\n')` and opens the editor). While editing show a `<textarea aria-label="Trackers" rows={5} style={{ width: '100%' }} value={trackerDraft} onChange={(e) => setTrackerDraft(e.target.value)} />`, inline `trackerError`, and Save/Cancel buttons; Save:

```tsx
const saveTrackers = () => {
  const { trackers: next, error } = trackerLines(trackerDraft);
  if (error) {
    setTrackerError(error);
    return;
  }
  setTrackerError('');
  void api
    .setTorrentTrackers(job.id, next)
    .then(() => setEditingTrackers(false))
    .catch((e) => setTrackerError(typeof e === 'string' ? e : 'The trackers did not save.'));
};
```

3. Actions row: add **Recheck** (shown when `job.status === 'paused' || job.status === 'done'`, disabled while fetching), **Reannounce** (shown when `job.status === 'done' && job.torrent.seeding`), using the same `setActionError` pattern as Stop/Start seeding:

```tsx
{job.engine === 'torrent' && (job.status === 'paused' || job.status === 'done') && (
  <button className="btn" disabled={job.torrent.fetchingMetadata} onClick={() => { setActionError(''); void api.torrentRecheck(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not recheck.')); }}>
    Recheck
  </button>
)}
{job.engine === 'torrent' && job.status === 'done' && job.torrent.seeding && (
  <button className="btn" onClick={() => { setActionError(''); void api.torrentReannounce(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not re-announce.')); }}>
    Reannounce
  </button>
)}
```

- [ ] **Step 3: Run the checks**

Run in `src-tauri/`: `cargo test --locked` then `cargo check --locked --all-targets` → all pass, no warnings.
Run in `app/`: `npx tsc -b` then `npm run build` → exit 0.

- [ ] **Step 4: Commit (only after the user's go-ahead)**

```bash
git add src-tauri/src/engine_torrent.rs src-tauri/src/lib.rs src/desktop/api.ts src/desktop/TorrentsView.tsx
git commit -m "feat: recheck, reannounce and edit trackers from the torrent panel"
```

---

### Task 6: Verification, installer and manual handover

**Files:** none (checks only); installer output `src-tauri/target/release/bundle/nsis/Spool_1.0.6_x64-setup.exe`.

- [ ] **Step 1: Run the checks**

In `src-tauri/`: `cargo test --locked`; `cargo check --locked --all-targets` → tests 0 failed; check exit 0, no warnings.
In `app/`: `npm run build`; `node scripts/check-version.mjs` → four `ok 1.0.6`; case-insensitive search for `aria2` under `src-tauri/src` and `src` → no output.
In `app/`: `npx tauri build` → exit 0; installer includes the GeoIP database (size grows by the mmdb's compressed share). Do not install, commit or publish.

- [ ] **Step 2: Record the manual-check handover**

1. GeoIP: peer rows show 2-letter country codes offline; hovering shows the country name; rename the bundled mmdb temporarily → codes are empty and nothing errors; Settings shows the DB-IP attribution.
2. Per-file selection: uncheck a file in a multi-file torrent → its progress stops and others continue; re-check → it resumes; selection survives pause/resume/restart; all checked sends null; unchecking the last file is refused; checkboxes disabled on finished torrents.
3. Edit trackers: on a paused torrent, change the list → same info hash in the panel, tracker list updates; on a seeding torrent the reload shows "Checking…" then "Seeding"; on a stopped/saved torrent the new cache is used by Start seeding/Retry; invalid lines show the inline error; running/fetching torrents see "Pause first."
4. Recheck: on a paused torrent corrupt a piece → Recheck → "Checking…" → "Paused"; Resume repairs it; on a seeding torrent → "Checking…" → "Seeding"; on a saved torrent → "Saved"; a missing cache falls back to handle metadata or shows a clear error.
5. Reannounce: on a seeding torrent → peers refresh without a recheck; phase stays "Seeding"; on a paused/stopped torrent the button is absent.
6. Regression: pause/resume/cancel/remove, duplicate focus, multi-file folders, hooks/checksum/MotW, seeding limits and buttons, live settings changes.

- [ ] **Step 3: Commit (only after the user's go-ahead)**

No source files to add for this task; the previous tasks' commits cover the work (deferred by the project rule).
