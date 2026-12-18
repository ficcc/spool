// The Windows app's screens talk to the Rust engine through these calls and events.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface FormatOption {
  id: string;
  label: string;
  selector: string;
  ext: string;
  kind: 'video' | 'audio' | 'file';
  size: number;
}

export interface Part {
  start: number;
  end: number;
  done: number;
}

export type Status =
  | 'pending'
  | 'queued'
  | 'starting'
  | 'downloading'
  | 'saving'
  | 'paused'
  | 'scheduled'
  | 'done'
  | 'error'
  | 'cancelled';

export interface TorrentInfo {
  /** info-hash hex while the engine knows the torrent */
  gid: string;
  infoHash: string;
  name: string;
  seeders: number;
  peers: number;
  uploaded: number;
  uploadSpeed: number;
  ratio: number;
  trackers: string[];
  fetchingMetadata: boolean;
  seeding: boolean;
  selectedFiles: number[] | null;
  seedTimeMs: number;
  seedOverride: boolean;
  uploadedBase: number;
}

/** One file inside a torrent, from the detail panel command. */
export interface TorrentFile {
  /** librqbit's file index (padding files are hidden but keep their indices) */
  index: number;
  name: string;
  length: number;
  done: number;
  selected: boolean;
}

/** One connected peer of a torrent. */
export interface TorrentPeer {
  ip: string;
  port: number;
  client: string;
  connection: string;
  state: string;
  downloaded: number;
  uploaded: number;
  country: string;
}

export interface TorrentDetails {
  files: TorrentFile[];
  peers: TorrentPeer[];
  trackers: string[];
}

export interface TorrentPreviewFile {
  index: number;
  name: string;
  length: number;
}

export interface TorrentPreview {
  name: string;
  infoHash: string;
  totalBytes: number;
  files: TorrentPreviewFile[];
}

export interface TorrentEngineStatus {
  /** why the blocklist was not applied in the current session, or '' */
  blocklistError: string;
  /** why the last session start or rebuild failed, or '' */
  engineError: string;
  /** the port the current session listens on, or 0 when no engine exists yet */
  listenPort: number;
  /** why the configured listening port was replaced by a random one, or '' */
  listenWarning: string;
}

export interface Job {
  id: string;
  title: string;
  url: string;
  pageUrl: string;
  mode: 'video' | 'audio';
  format: string;
  engine: 'http' | 'ytdlp' | 'torrent';
  status: Status;
  phase: string;
  detail: string;
  error: string;
  note: string;
  files: string[];
  paths: string[];
  downloaded: number;
  size: number;
  speed: number;
  fraction: number;
  startedAt: number;
  finishedAt: number;
  tabId: number | null;
  connections: number;
  fileName: string;
  dir: string;
  optionId: string;
  options: FormatOption[];
  probe: '' | 'probing' | 'ready' | 'failed';
  probeError: string;
  thumbnail: string;
  duration: number;
  resumable: boolean;
  startAt: number | null;
  limitKbps: number;
  audioFormat: string;
  needsUpdate: boolean;
  handover: boolean;
  parts: Part[];
  /** picked together in a "Grab links" window: at most batchLimit of them run at once */
  batch: string;
  batchLimit: number;
  /** '' | 'ok' | 'mismatch: …' | 'error: …' */
  checksumResult: string;
  torrent: TorrentInfo;
}

export type GrabKind = 'document' | 'archive' | 'image' | 'video' | 'audio' | 'program' | 'other';

/** One file found on a page, in a "Grab links" window. */
export interface GrabItem {
  id: string;
  url: string;
  name: string;
  ext: string;
  /** Display label for this file's format (JPG, MP4, Unknown…) */
  format: string;
  kind: GrabKind;
  source: 'link' | 'image' | 'video' | 'audio';
  text: string;
  thumb: string;
  width: number;
  height: number;
  duration: number;
  partOfPage: boolean;
  checkType: boolean;
  size: number;
  mime: string;
  state: 'checking' | 'ready' | 'failed';
  error: string;
  picture: string;
  pictureState: '' | 'loading' | 'done' | 'none';
}

export interface GrabSession {
  id: string;
  pageUrl: string;
  pageTitle: string;
  site: string;
  items: GrabItem[];
  created: number;
  checked: boolean;
  frames: boolean;
}

export interface RoutingRule {
  /** 'ext' (extension, no dot) or 'domain' (source site) */
  match: 'ext' | 'domain';
  pattern: string;
  dir: string;
}

export interface Settings {
  askBeforeDownload: boolean;
  connections: number;
  audioFormat: 'mp3' | 'm4a';
  downloadDir: string;
  /** http://, https:// or socks5:// URL, or '' for none */
  proxy: string;
  stopSeedingAfterDownload: boolean;
  /** stop seeding when uploaded/downloaded reaches this ratio; 0 = no limit */
  seedRatioLimit: number;
  /** stop seeding after this many minutes of sharing; 0 = no limit */
  seedTimeLimitMinutes: number;
  startWithWindows: boolean;
  catchDownloads: boolean;
  skipSites: string[];
  closeWindowWhenDone: boolean;
  hideWindowAfterStart: boolean;
  checkUpdatesOnOpen: boolean;
  speedLimitKbps: number;
  /** max downloads running at once (0 = no limit) */
  maxConcurrent: number;
  skippedYtdlpVersion: string;
  /** auto-route downloads by extension or source domain to these folders */
  routingRules: RoutingRule[];
  /** shell command run after each download (DL_FILE_PATH / DL_URL in env) */
  postDownloadCommand: string;
  /** torrent download limit in KB/s (0 = unlimited) */
  torrentDownloadLimitKbps: number;
  /** torrent upload limit in KB/s (0 = unlimited) */
  torrentUploadLimitKbps: number;
  /** forward the torrent listen port with UPnP (applies to new sessions) */
  torrentUpnp: boolean;
  /** http(s) URL of an IP blocklist for torrent peers, or '' for none */
  torrentBlocklistUrl: string;
  /** how many peers one torrent may connect to (10–1000) */
  torrentMaxPeers: number;
  /** port peers use to reach this computer (1024–65535; 0 = pick a free port) */
  torrentListenPort: number;
}

export interface ToolsStatus {
  ready: boolean;
  busy: boolean;
  message: string;
  ytdlpVersion: string;
  ffmpeg: boolean;
  jsRuntime: string;
  missing: string[];
  checking: boolean;
  latestYtdlp: string;
  updateAvailable: boolean;
  lastCheck: number;
  checkFailed: boolean;
}

export interface TabStream {
  id: string;
  url: string;
  pageUrl: string;
  title: string;
  label: string;
  format: string;
  size: number;
  resolution: string;
  thumbnail?: string;
  discoveredAt: number;
}

export interface Tab {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  favIconUrl: string;
  active: boolean;
  audible: boolean;
  streams: TabStream[];
}

export interface StartRequest {
  url: string;
  title?: string;
  format?: string;
  pageUrl?: string;
  mode?: 'video' | 'audio';
  tabId?: number | null;
  thumbnail?: string;
  confirm?: boolean;
}

export interface ConfirmRequest {
  fileName: string;
  optionId: string;
  dir: string;
  connections: number;
  startAt: number | null;
  limit: boolean;
  /** optional expected SHA-256 hex, '' = skip */
  checksum: string;
  onlyFiles?: number[] | null;
}

/** Spool's own updates (src-tauri/src/update.rs). */
export interface AppUpdate {
  current: string;
  /** the newer version on offer, or '' */
  available: string;
  notes: string;
  /** false for a Linux .deb install: offer the releases page instead */
  canInstall: boolean;
  state: '' | 'checking' | 'uptodate' | 'downloading' | 'installing' | 'error';
  downloaded: number;
  total: number;
  error: string;
  checkedAt: number;
  justUpdated: boolean;
}

/** What the browser extension said about itself: installType "normal" (a store) or "development" (a folder). */
export interface ExtensionInfo {
  version: string;
  installType: string;
}

/** True when version a is older than b ("1.0.4" < "1.0.5"). */
export function olderVersion(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  }
  return false;
}

const call = <T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);

export const api = {
  jobs: () => call<Job[]>('get_jobs'),
  job: (id: string) => call<Job | null>('get_job', { id }),
  request: (request: StartRequest) => call<string>('request_download', { request }),
  confirm: (id: string, request: ConfirmRequest) => call<void>('confirm_download', { id, request }),
  pause: (id: string) => call<void>('pause_job', { id }),
  resume: (id: string) => call<void>('resume_job', { id }),
  cancel: (id: string) => call<void>('cancel_job', { id }),
  remove: (ids: string[]) => call<void>('remove_jobs', { ids }),
  setLimit: (id: string, on: boolean) => call<void>('set_job_limit', { id, on }),
  showInMain: (id: string) => call<void>('show_in_main', { id }),
  show: (id: string) => call<void>('show_job', { id }),
  open: (id: string) => call<void>('open_job_file', { id }),
  openWindow: (id: string) => call<void>('open_job_window', { id }),
  openFolder: () => call<void>('open_download_folder'),
  openExtensionFolder: () => call<void>('open_extension_folder'),
  pickFolder: (start: string) => call<string | null>('pick_folder', { start }),
  tabs: () => call<Tab[] | null>('get_tabs'),
  extensionConnected: () => call<boolean>('extension_connected'),
  focusTab: (tabId: number) => call<void>('focus_tab', { tabId }),
  rescanTab: (tabId: number) => call<void>('rescan_tab', { tabId }),
  tools: () => call<ToolsStatus>('tools_status'),
  setupTools: () => call<void>('setup_tools'),
  checkUpdates: () => call<ToolsStatus>('check_updates'),
  updateTools: () => call<string>('update_tools'),
  updateAndRetry: (id: string) => call<void>('update_and_retry', { id }),
  reprobe: (id: string) => call<void>('reprobe', { id }),
  updateJobUrl: (id: string, url: string) => call<void>('update_job_url', { id, url }),
  torrentDetails: (id: string) => call<TorrentDetails>('torrent_details', { id }),
  torrentEngineStatus: () => call<TorrentEngineStatus>('torrent_engine_status'),
  torrentPreview: (id: string) => call<TorrentPreview>('torrent_preview', { id }),
  removeTorrentWithFiles: (id: string) => call<void>('remove_torrent_with_files', { id }),
  torrentExport: (id: string) => call<string | null>('torrent_export', { id }),
  stopSeeding: (id: string) => call<void>('torrent_stop_seeding', { id }),
  startSeeding: (id: string) => call<void>('torrent_start_seeding', { id }),
  setTorrentFiles: (id: string, onlyFiles: number[] | null) => call<void>('torrent_set_files', { id, onlyFiles }),
  torrentRecheck: (id: string) => call<void>('torrent_recheck', { id }),
  torrentReannounce: (id: string) => call<void>('torrent_reannounce', { id }),
  setTorrentTrackers: (id: string, trackers: string[]) => call<void>('torrent_set_trackers', { id, trackers }),
  takeView: () => call<string | null>('take_view'),
  settings: () => call<Settings>('get_settings'),
  setSettings: (settings: Settings) => call<Settings>('set_settings', { settings }),
  info: () => call<{ version: string; downloadDir: string }>('app_info'),
  grab: (id: string) => call<GrabSession | null>('get_grab', { id }),
  grabDownload: (id: string, request: { items: string[]; dir: string; atOnce: number }) => call<number>('grab_download', { id, request }),
  startNow: (id: string) => call<void>('start_now', { id }),
  /** Asks the browser extension to list the files on that tab's page (Spool opens Grab links). */
  grabTab: (tabId: number) => call<void>('grab_tab', { tabId }),
  appUpdate: () => call<AppUpdate>('app_update_status'),
  checkAppUpdate: () => call<AppUpdate>('check_app_update'),
  installAppUpdate: () => call<void>('install_app_update'),
  openReleases: () => call<void>('open_releases_page'),
  openStore: () => call<void>('open_store_page'),
  extensionInfo: () => call<ExtensionInfo | null>('extension_info'),
};

/** '' when the proxy can be saved, else a short message for the person. */
export function proxyProblem(value: string): string {
  const v = value.trim();
  if (!v) return '';
  const lower = v.toLowerCase();
  if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) {
    const rest = v.slice(v.indexOf('://') + 3).split('/')[0];
    const hostPort = rest.split('@').pop() ?? '';
    const m = hostPort.match(/^(\[[0-9a-f:.]+\]|[^:\s]+):(\d+)$/i);
    const port = m ? Number(m[2]) : 0;
    if (!m || port < 1 || port > 65535) return 'Use socks5://host:port (for example socks5://127.0.0.1:1080).';
    return '';
  }
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return 'Use an http://, https:// or socks5:// proxy address.';
  try {
    return new URL(v).hostname ? '' : 'That proxy address has no host.';
  } catch {
    return 'That proxy address is not valid.';
  }
}

/** '' when the blocklist URL can be saved, else a short message. */
export function blocklistProblem(value: string): string {
  const v = value.trim();
  if (!v) return '';
  const lower = v.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return 'Use an http:// or https:// address for the blocklist.';
  try {
    return new URL(v).hostname ? '' : 'That blocklist address has no host.';
  } catch {
    return 'That blocklist address is not valid.';
  }
}

/** Editor text → cleaned tracker list, or an error message for the first bad line. */
export function trackerLines(text: string): { trackers: string[]; error: string } {
  const seen = new Set<string>();
  const trackers: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/\s/.test(line)) return { trackers: [], error: `Not a tracker address: ${line}` };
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

export function on<T>(event: string, fn: (payload: T) => void): () => void {
  let stop: (() => void) | null = null;
  let dead = false;
  void listen<T>(event, (e) => fn(e.payload)).then((un) => {
    if (dead) un();
    else stop = un;
  });
  return () => {
    dead = true;
    stop?.();
  };
}

// ---- formatting ----

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

export function bytes(b: number): string {
  if (!b || b < 0) return '0 KB';
  if (b < MB) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < GB) return `${(b / MB).toFixed(1)} MB`;
  return `${(b / GB).toFixed(2)} GB`;
}

export function speed(bps: number): string {
  return `${(bps / MB).toFixed(1)} MB/s`;
}

export function duration(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return '—';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s} s`;
  return `${s} s`;
}

export function timeLeft(j: Job): number {
  return j.speed > 0 && j.size > j.downloaded ? (j.size - j.downloaded) / j.speed : NaN;
}

export function clock(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86400000);
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today ${t}`;
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${t}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${t}`;
}

export function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const RUNNING: Status[] = ['starting', 'downloading', 'saving'];
export const isRunning = (j: Job) => RUNNING.includes(j.status);

export function extOf(j: Job): string {
  const opt = j.options.find((o) => o.id === j.optionId);
  if (opt?.ext) return opt.ext;
  const f = j.files[0] || '';
  const m = f.match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  if (j.engine === 'torrent') {
    const t = (j.torrent.name || '').match(/\.([a-z0-9]{2,5})$/i);
    return t ? t[1].toLowerCase() : '';
  }
  if (j.mode === 'audio') return j.audioFormat || 'mp3';
  // a plain file not finished yet: the type its address ends in (.iso, .zip, .exe)
  if (j.engine === 'http' || j.format === 'OTHER') {
    try {
      const u = new URL(j.url).pathname.match(/\.([a-z0-9]{2,5})$/i);
      if (u) return u[1].toLowerCase();
    } catch {
      // not a full address
    }
  }
  return 'mp4';
}

/** What kind of download this is, in words: "File", "Video page", "HLS stream", "MP4". */
export function formatLabel(format: string): string {
  if (format === 'OTHER') return 'File';
  if (format === 'PAGE') return 'Video page';
  if (format === 'YOUTUBE') return 'YouTube video';
  if (format === 'TORRENT') return 'Torrent';
  if (format === 'HLS' || format === 'DASH') return `${format} stream`;
  return format;
}

export function displayName(j: Job): string {
  if (j.engine === 'torrent') return j.torrent.name || j.files[0] || j.title || 'torrent';
  if (j.files[0]) return j.files[0];
  const name = j.fileName || j.title || host(j.url);
  return `${name}.${extOf(j)}`;
}

export function kindOf(j: Job): 'video' | 'audio' | 'file' {
  const opt = j.options.find((o) => o.id === j.optionId);
  if (opt) return opt.kind;
  if (j.mode === 'audio' || ['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO'].includes(j.format)) return 'audio';
  if (['OTHER', 'TORRENT'].includes(j.format) || j.handover) return 'file';
  return 'video';
}
