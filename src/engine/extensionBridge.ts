// The link from these screens to the real download engine.
//
// - Inside the StreamPulse Windows app (Tauri), it calls the Rust engine directly.
// - In a normal browser tab on localhost, it talks to the StreamPulse browser extension
//   through window.postMessage (the extension's content script relays to its engine).

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface ExtJob {
  id: string;
  title: string;
  url: string;
  pageUrl: string;
  mode: 'video' | 'audio';
  format: string;
  engine: string;
  status: 'starting' | 'downloading' | 'saving' | 'done' | 'error' | 'cancelled';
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
  connections?: number;
}

export interface ExtStream {
  id: string;
  url: string;
  pageUrl: string;
  title: string;
  label: string;
  format: string;
  size: number;
  resolution: string;
  discoveredAt: number;
}

export interface ExtTab {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  favIconUrl: string;
  active: boolean;
  audible: boolean;
  streams: ExtStream[];
}

export interface ToolsStatus {
  ready: boolean;
  busy: boolean;
  message: string;
  ytdlpVersion: string;
  ffmpeg: boolean;
  jsRuntime: string;
  lastUpdate: number;
}

/** True inside the StreamPulse Windows app. */
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

type JobsListener = (jobs: ExtJob[]) => void;
type TabsListener = (tabs: ExtTab[]) => void;
type ReplyHandler = (data: Record<string, unknown>) => void;

const listeners = new Set<JobsListener>();
const tabListeners = new Set<TabsListener>();
const pending = new Map<string, ReplyHandler>();
let seq = 0;

// ---------- browser-tab transport (postMessage to the extension) ----------

if (!isDesktop && typeof window !== 'undefined') {
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'STREAMPULSE_EXT') return;
    const data = ev.data as Record<string, unknown>;
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    if (requestId && pending.has(requestId)) {
      pending.get(requestId)!(data);
      pending.delete(requestId);
    }
    if (data.type === 'JOBS' && Array.isArray(data.jobs)) {
      listeners.forEach((fn) => fn(data.jobs as ExtJob[]));
    }
    if (data.type === 'TABS' && Array.isArray(data.tabs)) {
      tabListeners.forEach((fn) => fn(data.tabs as ExtTab[]));
    }
  });
}

function post(payload: Record<string, unknown>, onReply?: ReplyHandler) {
  const requestId = `req_${Date.now()}_${seq++}`;
  if (onReply) pending.set(requestId, onReply);
  window.postMessage({ source: 'STREAMPULSE_APP', requestId, ...payload }, '*');
}

// ---------- desktop transport (Rust engine) ----------

if (isDesktop) {
  void listen<ExtJob[]>('jobs', (e) => listeners.forEach((fn) => fn(e.payload)));
  void listen<ExtTab[]>('tabs', (e) => tabListeners.forEach((fn) => fn(e.payload)));
}

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  return invoke<T>(cmd, args).catch((err) => {
    console.warn(`[StreamPulse] ${cmd}:`, err);
    return null;
  });
}

// ---------- shared API ----------

export function onExtensionJobs(fn: JobsListener): () => void {
  listeners.add(fn);
  if (isDesktop) void call<ExtJob[]>('get_jobs').then((jobs) => jobs && fn(jobs));
  return () => listeners.delete(fn);
}

/** The open browser tabs and the videos found in each, kept up to date. */
export function onExtensionTabs(fn: TabsListener): () => void {
  tabListeners.add(fn);
  if (isDesktop) void call<ExtTab[] | null>('get_tabs').then((tabs) => tabs && fn(tabs));
  return () => tabListeners.delete(fn);
}

/** Desktop only: whether the browser extension is connected right now. */
export function onBrowserExtensionStatus(fn: (connected: boolean) => void): () => void {
  if (!isDesktop) return () => {};
  let stop: (() => void) | null = null;
  let cancelled = false;
  void call<boolean>('extension_connected').then((v) => !cancelled && fn(Boolean(v)));
  void listen<{ connected: boolean }>('ext', (e) => fn(e.payload.connected)).then((un) => {
    if (cancelled) un();
    else stop = un;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

/** Desktop only: state of yt-dlp / ffmpeg. */
export function onToolsStatus(fn: (s: ToolsStatus) => void): () => void {
  if (!isDesktop) return () => {};
  let stop: (() => void) | null = null;
  let cancelled = false;
  void call<ToolsStatus>('tools_status').then((s) => s && !cancelled && fn(s));
  void listen<ToolsStatus>('tools', (e) => fn(e.payload)).then((un) => {
    if (cancelled) un();
    else stop = un;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

export function updateTools(): Promise<string | null> {
  return call<string>('update_tools');
}

export function openDownloadFolder() {
  if (isDesktop) void call('open_download_folder');
}

export function openExtensionFolder() {
  if (isDesktop) void call('open_extension_folder');
}

export function focusExtensionTab(tabId: number) {
  if (isDesktop) void call('focus_tab', { tabId });
  else post({ type: 'FOCUS_TAB', tabId });
}

export function rescanExtensionTab(tabId: number) {
  if (isDesktop) void call('rescan_tab', { tabId });
  else post({ type: 'RESCAN_TAB', tabId });
}

const MEDIA_RE = /\.(mp4|webm|m4v|mov|mkv|avi|flv|m3u8|mpd|mp3|m4a|aac|ogg|opus|flac|wav)(\?|#|$)/i;
const FILE_RE = /\.[a-z0-9]{2,5}(\?|#|$)/i;
const PAGE_RE = /\.(html?|php|aspx?|jsp)(\?|#|$)/i;

/** How the engine should treat a pasted address. */
export function guessFormat(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(u.hostname)) return 'YOUTUBE';
    if (MEDIA_RE.test(u.pathname)) return undefined; // the engine works out the exact type
    if (FILE_RE.test(u.pathname) && !PAGE_RE.test(u.pathname)) return 'OTHER'; // zip, exe, pdf…
  } catch {
    return undefined;
  }
  return 'PAGE'; // a web page: yt-dlp finds the video on it
}

export interface StartOptions {
  title?: string;
  mode?: 'video' | 'audio';
  format?: string;
  pageUrl?: string;
  tabId?: number;
  connections?: number;
  audioFormat?: 'mp3' | 'm4a';
}

export function startExtensionDownload(url: string, opts: StartOptions = {}): Promise<{ ok: boolean; jobId?: string }> {
  if (isDesktop) {
    return call<string>('start_download', {
      request: {
        url,
        title: opts.title || '',
        format: opts.format ?? guessFormat(url) ?? '',
        pageUrl: opts.pageUrl || '',
        mode: opts.mode || 'video',
        tabId: opts.tabId != null && opts.tabId >= 0 ? opts.tabId : null,
        connections: opts.connections || 8,
        audioFormat: opts.audioFormat || 'mp3',
      },
    }).then((jobId) => ({ ok: Boolean(jobId), jobId: jobId || undefined }));
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve({ ok: false }), 10000);
    post(
      {
        type: 'START_DOWNLOAD',
        mode: opts.mode || 'video',
        tabId: opts.tabId,
        stream: { url, title: opts.title || '', format: opts.format ?? guessFormat(url), pageUrl: opts.pageUrl || '' },
      },
      (data) => {
        window.clearTimeout(timer);
        resolve({ ok: Boolean(data.ok), jobId: typeof data.jobId === 'string' ? data.jobId : undefined });
      }
    );
  });
}

export function cancelExtensionJob(jobId: string) {
  if (isDesktop) void call('cancel_job', { id: jobId });
  else post({ type: 'CANCEL_JOB', jobId });
}

export function removeExtensionJobs(jobIds: string[]) {
  if (!jobIds.length) return;
  if (isDesktop) void call('remove_jobs', { ids: jobIds });
  else post({ type: 'REMOVE_JOBS', jobIds });
}

export function showExtensionJob(jobId: string) {
  if (isDesktop) void call('show_job', { id: jobId });
  else post({ type: 'SHOW_JOB', jobId });
}
