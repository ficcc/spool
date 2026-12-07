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

export interface Job {
  id: string;
  title: string;
  url: string;
  pageUrl: string;
  mode: 'video' | 'audio';
  format: string;
  engine: 'http' | 'ytdlp';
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
}

export type GrabKind = 'document' | 'archive' | 'image' | 'video' | 'audio' | 'program' | 'other';

/** One file found on a page, in a "Grab links" window. */
export interface GrabItem {
  id: string;
  url: string;
  name: string;
  ext: string;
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

export interface Settings {
  askBeforeDownload: boolean;
  connections: number;
  audioFormat: 'mp3' | 'm4a';
  downloadDir: string;
  startWithWindows: boolean;
  catchDownloads: boolean;
  skipSites: string[];
  closeWindowWhenDone: boolean;
  hideWindowAfterStart: boolean;
  checkUpdatesOnOpen: boolean;
  speedLimitKbps: number;
  skippedYtdlpVersion: string;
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
  if (format === 'HLS' || format === 'DASH') return `${format} stream`;
  return format;
}

export function displayName(j: Job): string {
  if (j.files[0]) return j.files[0];
  const name = j.fileName || j.title || host(j.url);
  return `${name}.${extOf(j)}`;
}

export function kindOf(j: Job): 'video' | 'audio' | 'file' {
  const opt = j.options.find((o) => o.id === j.optionId);
  if (opt) return opt.kind;
  if (j.mode === 'audio' || ['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO'].includes(j.format)) return 'audio';
  if (['OTHER'].includes(j.format) || j.handover) return 'file';
  return 'video';
}
