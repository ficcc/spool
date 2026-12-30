// Spool background service worker: finds media on every tab, keeps the per-tab list,
// and runs downloads (plain files through the browser's download manager, HLS / DASH
// streams through the offscreen engine).

importScripts('config.js', 'sites.js');
const STORE_BUILD = Boolean(self.SPOOL_STORE_BUILD);
const isYouTubeAddress = (u) => /^https?:\/\/([^/]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)(\/|$)/i.test(u || '');

const memoryTabStreams = new Map();
const MAX_STREAMS = 60;
const MAX_JOBS = 25;

const MEDIA_EXT_RE = /\.(mp4|webm|m4v|mov|mkv|avi|flv|m3u8|mpd|mp3|m4a|aac|ogg|opus|flac|wav)(\?|$|#)/i;
const STREAM_HINT_RE = /(videoplayback|mime=video|mime=audio|playlist\.m3u8|master\.m3u8|manifest\.mpd|\/manifest(\?|$))/i;
// Pieces of a stream (HLS / DASH segments). They are fetched by the player in the hundreds
// and are useless on their own, so they never go on the list: the playlist does.
const SEGMENT_EXT_RE = /\.(ts|m4s|m4f|cmfv|cmfa|aac|vtt|webvtt|key)(\?|$|#)/i;
const SEGMENT_PATH_RE = /(\/|[-_.])(seg|segment|chunk|frag|fragment)[-_]?\d+[^/]*$|\/range\/\d+-\d+|Fragments\(|\/segment\.mp4$/i;
// Video adverts, played before or inside a site's own video. Never listed.
const AD_HOST_RE = /(^|\.)(2mdn\.net|doubleclick\.net|googlesyndication\.com|googleadservices\.com|imasdk\.googleapis\.com|adswizz\.com|amazon-adsystem\.com|innovid\.com|springserve\.com|serving-sys\.com|adnxs\.com|tremorhub\.com|spotxchange\.com|spotx\.tv|teads\.tv|moatads\.com|flashtalking\.com|jivox\.com|vidible\.tv|adsrvr\.org)$/i;

function isAdUrl(url) {
  try {
    return AD_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** On the big video sites (sites.js) the page link is listed instead of the files caught there. */
function hiddenOnSite(tabUrl, mediaUrl) {
  return !STORE_BUILD && Boolean(self.spoolVideoSites) && self.spoolVideoSites.hidesCaught(tabUrl, mediaUrl);
}

// ---------- small helpers ----------

function getHeader(headers, name) {
  if (!headers) return '';
  const low = name.toLowerCase();
  const hit = headers.find((h) => h.name && h.name.toLowerCase() === low);
  return hit ? hit.value || '' : '';
}

function inferFormat(url, contentType) {
  const lowUrl = (url || '').toLowerCase();
  const lowType = (contentType || '').toLowerCase();
  // An .mp4 that names a playlist only in its query (Reddit's "…/480p.mp4?m=DASHPlaylist.mpd")
  // is a whole file, picture and sound together.
  let path = lowUrl;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    // keep the raw address
  }
  if (/\.(mp4|m4v)$/.test(path) && !lowType.includes('mpegurl') && !lowType.includes('dash+xml')) return 'MP4';
  if (lowUrl.includes('.m3u8') || lowType.includes('mpegurl')) return 'HLS';
  if (lowUrl.includes('.mpd') || lowType.includes('dash+xml')) return 'DASH';
  if (lowUrl.includes('.webm') || lowType.includes('webm')) return 'WEBM';
  if (/\.(mp3)(\?|$)/.test(lowUrl) || lowType === 'audio/mpeg') return 'MP3';
  if (/\.(m4a)(\?|$)/.test(lowUrl) || lowUrl.includes('mime=audio') || lowType === 'audio/mp4') return 'M4A';
  if (/\.(ogg|opus)(\?|$)/.test(lowUrl) || lowType.includes('ogg')) return 'OGG';
  if (/\.(flac)(\?|$)/.test(lowUrl) || lowType.includes('flac')) return 'FLAC';
  if (/\.(wav)(\?|$)/.test(lowUrl) || lowType.includes('wav')) return 'WAV';
  if (/\.(mkv)(\?|$)/.test(lowUrl) || lowType.includes('matroska')) return 'MKV';
  if (/\.(mov)(\?|$)/.test(lowUrl) || lowType.includes('quicktime')) return 'MOV';
  if (/\.(flv)(\?|$)/.test(lowUrl) || lowType.includes('flv')) return 'FLV';
  if (/\.(avi)(\?|$)/.test(lowUrl)) return 'AVI';
  if (lowType.startsWith('audio/')) return 'AUDIO';
  return 'MP4';
}

const EXT_FOR_FORMAT = {
  HLS: 'mp4',
  DASH: 'mp4',
  WEBM: 'webm',
  MP4: 'mp4',
  YOUTUBE: 'mp4',
  OTHER: 'bin',
  PAGE: 'mp4',
  M4A: 'm4a',
  MP3: 'mp3',
  OGG: 'ogg',
  FLAC: 'flac',
  WAV: 'wav',
  MKV: 'mkv',
  MOV: 'mov',
  FLV: 'flv',
  AVI: 'avi',
  AUDIO: 'm4a',
};

const RETRYABLE = new Set(['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'SERVER_FAILED', 'NETWORK_FAILED']);

const AUDIO_FORMATS = new Set(['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO']);

const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function cleanBaseName(title) {
  let base = String(title || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!base || RESERVED_NAMES.test(base)) base = 'video';
  return base;
}

function fileNameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || 'download';
  } catch {
    return 'download';
  }
}

function buildFilename(title, ext) {
  return `Spool/${cleanBaseName(title)}.${ext || 'mp4'}`;
}

function normalizeStreamUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.pathname.includes('videoplayback')) {
      for (const p of ['range', 'rn', 'rbuf', 'ump', 'srfvp']) u.searchParams.delete(p);
    }
    return u.href.split('#')[0];
  } catch {
    return (rawUrl || '').split('#')[0];
  }
}

function isSegmentUrl(url, contentType) {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mp2t') || ct.includes('iso.segment')) return true;
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // keep raw
  }
  return SEGMENT_EXT_RE.test(path) || SEGMENT_PATH_RE.test(path) || isByteSliceUrl(url);
}

// Instagram's and Facebook's players ask their CDN for a video in slices, by putting the byte
// range in the address (…&bytestart=0&byteend=999), and the CDN sends only that slice, picture
// or sound but never both. Such an address is never a whole video, so it is never listed.
function isByteSliceUrl(url) {
  try {
    const params = new URL(url).searchParams;
    return params.has('bytestart') || params.has('byteend');
  } catch {
    return false;
  }
}

const HELPER_HOST = 'com.streampulse.ytdlp';
const HELPER_FORMATS = new Set(['YOUTUBE', 'PAGE']);
// YouTube's own stream pieces are scrambled and expire: they are never listed, the helper
// downloads YouTube videos instead.
const YOUTUBE_MEDIA_RE = /(^|\.)googlevideo\.com$/i;

function isYouTubeMediaUrl(url) {
  try {
    return YOUTUBE_MEDIA_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function priorityOf(stream) {
  if (HELPER_FORMATS.has(stream.format)) return 4;
  if (stream.format === 'HLS' || stream.format === 'DASH') return 3;
  if (stream.size > 1024 * 1024) return 2;
  return 1;
}

// ---------- per-tab stream list ----------

async function getStoredStreams(tabId) {
  if (memoryTabStreams.has(tabId)) return memoryTabStreams.get(tabId);
  let list = [];
  try {
    const key = `tab_streams_${tabId}`;
    const res = await chrome.storage.session.get(key);
    if (Array.isArray(res[key])) list = res[key];
  } catch {
    // ignore
  }
  // Another call may have filled it while we were waiting.
  if (memoryTabStreams.has(tabId)) return memoryTabStreams.get(tabId);
  memoryTabStreams.set(tabId, list);
  return list;
}

function persistStreams(tabId, list) {
  if (typeof queueTabsToApp === 'function') queueTabsToApp();
  chrome.storage.session.set({ [`tab_streams_${tabId}`]: list }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: list.length ? String(list.length) : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#1d6fe8' }).catch(() => {});
  chrome.tabs.sendMessage(tabId, { type: 'TAB_STREAMS_UPDATED', streams: list }).catch(() => {});
}

async function upsertStream(tabId, stream) {
  if (tabId == null || tabId < 0 || !stream.url) return;
  const cleanUrl = normalizeStreamUrl(stream.url);
  if (!/^https?:/i.test(cleanUrl)) return;
  if (isByteSliceUrl(cleanUrl)) return;
  const list = await getStoredStreams(tabId);

  const existing = list.find((item) => item.url === cleanUrl);
  if (existing) {
    let changed = false;
    if (stream.size && !existing.size) {
      existing.size = stream.size;
      changed = true;
    }
    if (stream.resolution && !existing.resolution) {
      existing.resolution = stream.resolution;
      changed = true;
    }
    if (stream.thumbnail && !existing.thumbnail) {
      existing.thumbnail = stream.thumbnail;
      changed = true;
    }
    if (stream.title && HELPER_FORMATS.has(existing.format) && stream.title !== existing.title) {
      existing.title = stream.title;
      existing.label = stream.title.slice(0, 60);
      changed = true;
    }
    if (changed) persistStreams(tabId, list);
    return;
  }

  const format = stream.format || inferFormat(cleanUrl, '');
  const title = stream.title || '';
  list.push({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    url: cleanUrl,
    pageUrl: stream.pageUrl || '',
    title,
    label: title ? title.slice(0, 60) : cleanUrl.split('/').pop().split('?')[0] || 'Media',
    format,
    size: stream.size || 0,
    resolution: stream.resolution || '',
    thumbnail: stream.thumbnail || '',
    // the site whose page link yt-dlp downloads ("Instagram"), for the list's label
    site: stream.site || '',
    discoveredAt: Date.now(),
  });
  list.sort((a, b) => priorityOf(b) - priorityOf(a) || b.discoveredAt - a.discoveredAt);
  if (list.length > MAX_STREAMS) list.length = MAX_STREAMS;
  persistStreams(tabId, list);
}

function clearTab(tabId) {
  memoryTabStreams.delete(tabId);
  chrome.storage.session.remove(`tab_streams_${tabId}`).catch(() => {});
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode >= 400) return;
    if (isYouTubeMediaUrl(details.url) || isAdUrl(details.url)) return;
    const ct = getHeader(details.responseHeaders, 'content-type').toLowerCase();
    const isMedia =
      ct.startsWith('video/') ||
      ct.startsWith('audio/') ||
      ct.includes('mpegurl') ||
      ct.includes('dash+xml') ||
      MEDIA_EXT_RE.test(details.url) ||
      STREAM_HINT_RE.test(details.url);
    if (!isMedia) return;
    if (ct.startsWith('text/html') || ct.startsWith('image/')) return;
    if (isSegmentUrl(details.url, ct)) return;

    const cl = Number(getHeader(details.responseHeaders, 'content-length') || '0');
    const cr = getHeader(details.responseHeaders, 'content-range');
    let size = Number.isFinite(cl) ? cl : 0;
    const total = cr.match(/\/(\d+)\s*$/);
    if (total) size = Number(total[1]) || size;

    const format = inferFormat(details.url, ct);
    // Tiny plain files are usually beacons, previews or UI sounds.
    if (format !== 'HLS' && format !== 'DASH' && size > 0 && size < 64 * 1024) return;

    chrome.tabs.get(details.tabId, (tab) => {
      if (chrome.runtime.lastError) return;
      if (/^https?:\/\/([^/]+\.)?youtube\.com\//i.test(tab?.url || '')) return;
      if (hiddenOnSite(tab?.url, details.url)) return;
      void upsertStream(details.tabId, {
        url: details.url,
        title: tab?.title || '',
        pageUrl: tab?.url || details.initiator || '',
        format,
        size,
      });
    });
  },
  { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame', 'media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

chrome.tabs.onRemoved.addListener(clearTab);
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Only a real navigation clears the list (not the in-page URL changes of single-page apps).
  if (changeInfo.status === 'loading' && changeInfo.url) {
    clearTab(tabId);
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
});

// ---------- jobs (download progress shown in the popup) ----------

let jobsCache = null;
let jobsWrite = Promise.resolve();

async function loadJobs() {
  if (jobsCache) return jobsCache;
  try {
    const res = await chrome.storage.session.get('sp_jobs');
    jobsCache = Array.isArray(res.sp_jobs) ? res.sp_jobs : [];
  } catch {
    jobsCache = [];
  }
  return jobsCache;
}

function updateJob(jobId, patch) {
  jobsWrite = jobsWrite.then(async () => {
    const jobs = await loadJobs();
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return;
    Object.assign(job, typeof patch === 'function' ? patch(job) : patch);
    await chrome.storage.session.set({ sp_jobs: jobs }).catch(() => {});
    notifyTab(job);
  });
  return jobsWrite;
}

// ---------- live progress for pages (the on-page card and the Spool app) ----------

const RUNNING = new Set(['starting', 'downloading', 'saving']);

// One plain object per job with the numbers a progress bar needs, whichever engine runs it.
async function describeJobs(jobs) {
  return Promise.all(
    jobs.map(async (job) => {
      let downloaded = 0;
      let size = 0;
      let speed = job.speed || 0;
      if (job.engine === 'app') {
        downloaded = job.downloaded || 0;
        size = job.size || 0;
      } else if (job.status === 'done') {
        downloaded = size = job.bytes || 0;
      } else if (job.engine === 'helper') {
        downloaded = job.done || 0;
        size = job.total || 0;
      } else if (job.engine === 'offscreen') {
        downloaded = job.bytes || 0;
        const fraction = job.total ? job.done / job.total : 0;
        size = /Downloading/.test(job.phase || '') && fraction > 0.02 ? Math.round(downloaded / fraction) : 0;
      } else if (job.downloadIds?.length) {
        const [d] = await chrome.downloads.search({ id: job.downloadIds[0] });
        if (d) {
          downloaded = d.bytesReceived || 0;
          size = d.totalBytes > 0 ? d.totalBytes : 0;
        }
      }
      let fraction = size > 0 ? Math.min(1, downloaded / size) : 0;
      if (job.engine === 'offscreen' && job.total) fraction = job.done / job.total;
      if (job.status === 'done') fraction = 1;
      return {
        id: job.id,
        title: job.title,
        url: job.url,
        pageUrl: job.pageUrl,
        tabId: job.tabId ?? null,
        mode: job.mode,
        format: job.format,
        engine: job.engine || 'browser',
        status: job.status,
        phase: job.phase || '',
        detail: job.detail || '',
        error: job.error || '',
        note: job.note || '',
        files: job.files || [],
        paths: job.paths || [],
        downloaded,
        size,
        speed,
        fraction,
        startedAt: job.startedAt,
      };
    })
  );
}

const tabNotifyTimers = new Map();
function notifyTab(job) {
  if (job.tabId == null || job.tabId < 0) return;
  // At most a few updates a second per tab; the final state always goes out.
  const pending = tabNotifyTimers.get(job.tabId);
  if (pending && RUNNING.has(job.status)) return;
  if (pending) clearTimeout(pending);
  tabNotifyTimers.set(
    job.tabId,
    setTimeout(async () => {
      tabNotifyTimers.delete(job.tabId);
      const jobs = (await loadJobs()).filter((j) => j.tabId === job.tabId);
      const described = await describeJobs(jobs.slice(0, 5));
      chrome.tabs.sendMessage(job.tabId, { type: 'TAB_JOBS', jobs: described }).catch(() => {});
    }, RUNNING.has(job.status) ? 350 : 0)
  );
}

// Plain browser downloads report progress through chrome.downloads, not through updateJob,
// so tabs with one running get a refresh every second.
setInterval(async () => {
  const jobs = jobsCache || [];
  const tabs = new Set(jobs.filter((j) => !j.engine && j.status === 'downloading' && j.tabId != null).map((j) => j.tabId));
  for (const tabId of tabs) {
    const job = jobs.find((j) => j.tabId === tabId);
    if (job) notifyTab(job);
  }
}, 1000);

async function showJobFile(jobId) {
  const job = await getJob(jobId);
  if (!job) return;
  if (job.engine === 'app') {
    appSend({ type: 'show', jobId });
    return;
  }
  if (job.paths?.length) {
    chrome.runtime.sendNativeMessage(HELPER_HOST, { type: 'reveal', path: job.paths[0] }, () => void chrome.runtime.lastError);
  } else if (job.downloadIds?.length) {
    chrome.downloads.show(job.downloadIds[job.downloadIds.length - 1]);
  }
}

function addJob(job) {
  jobsWrite = jobsWrite.then(async () => {
    const jobs = await loadJobs();
    jobs.unshift(job);
    if (jobs.length > MAX_JOBS) jobs.length = MAX_JOBS;
    await chrome.storage.session.set({ sp_jobs: jobs }).catch(() => {});
    notifyTab(job);
  });
  return jobsWrite;
}

async function getJob(jobId) {
  await jobsWrite;
  const jobs = await loadJobs();
  return jobs.find((j) => j.id === jobId);
}

// ---------- referer rules ----------
// Many video hosts refuse requests that don't come "from" their page. While a job runs,
// a session rule adds the page as Referer to the extension's own requests to that host.

async function addRefererRule(targetUrl, pageUrl) {
  if (!pageUrl || !/^https?:/i.test(pageUrl) || !chrome.declarativeNetRequest) return null;
  try {
    const host = new URL(targetUrl).hostname;
    const ruleId = 1000 + Math.floor(Math.random() * 1e8);
    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: pageUrl }],
          },
          condition: {
            requestDomains: [host],
            tabIds: [chrome.tabs.TAB_ID_NONE],
          },
        },
      ],
    });
    return ruleId;
  } catch {
    return null;
  }
}

function removeRule(ruleId) {
  if (!ruleId) return;
  chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
}

// ---------- offscreen engine ----------

let creatingOffscreen = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Download HLS/DASH stream segments and join them into one video file',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function sendToOffscreen(msg) {
  await ensureOffscreen();
  for (let i = 0; i < 30; i++) {
    try {
      const res = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
      if (res && res.ok) return true;
    } catch {
      // the page is still starting
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The download engine did not start');
}

// ---------- starting downloads ----------

async function getSettings() {
  const res = await chrome.storage.local.get(['sp_segments', 'sp_audio_format']);
  return { connections: Number(res.sp_segments) || 8, audioFormat: res.sp_audio_format === 'm4a' ? 'm4a' : 'mp3' };
}

function chromeDownload(options) {
  return chrome.downloads.download(options).catch(async (err) => {
    // A name the OS rejects: try again with a plain one.
    if (/filename/i.test(String(err))) {
      const ext = (options.filename.match(/\.([a-z0-9]+)$/i) || [])[1] || 'mp4';
      return chrome.downloads.download({ ...options, filename: `Spool/video_${Date.now()}.${ext}` });
    }
    throw err;
  });
}


// ---------- the Spool Windows app ----------
// When Spool.exe is installed, the extension only spots videos and hands every download
// to the app (which runs them with its own engine, yt-dlp and ffmpeg). Without the app, the
// extension downloads by itself as before.

const APP_HOST = 'com.streampulse.app';
let appPort = null;
let appOnline = false; // Spool is running and answering, not merely installed
let appCatch = null; // its "Catch downloads" setting; null until it has said
let appSkip = []; // the sites it leaves to the browser
const workerStartedAt = Date.now();
let appRetryMs = 5000;
let appRetryTimer = null;
let appSeq = 0;
const appPending = new Map();
let lastAppJobs = new Map();

function connectApp() {
  if (appPort) return;
  clearTimeout(appRetryTimer);
  try {
    appPort = chrome.runtime.connectNative(APP_HOST);
  } catch {
    appPort = null;
    scheduleAppRetry();
    return;
  }
  appPort.onMessage.addListener(onAppMessage);
  appPort.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    appPort = null;
    for (const { resolve } of appPending.values()) resolve(null);
    appPending.clear();
    setAppOnline(false);
    scheduleAppRetry();
  });
  // The version, and how this copy was added ("normal" from a store, "development" from a
  // folder), so the app can say when a folder copy is older than the app.
  const port = appPort;
  const hello = (installType) => {
    try {
      port.postMessage({ type: 'hello', version: chrome.runtime.getManifest().version, installType });
    } catch {
      // the app went away meanwhile
    }
  };
  if (chrome.management?.getSelf) chrome.management.getSelf().then((me) => hello(me.installType), () => hello(''));
  else hello('');
}

function scheduleAppRetry() {
  clearTimeout(appRetryTimer);
  appRetryTimer = setTimeout(connectApp, appRetryMs);
  appRetryMs = Math.min(appRetryMs * 2, 5 * 60 * 1000);
}

// Spool started answering, or went away. When it goes, everything that was waiting for it to
// take over a browser download goes back to the browser at once.
function setAppOnline(online) {
  const quit = appOnline && !online;
  appOnline = online;
  if (!online) appCatch = null;
  syncBrowserPopup();
  if (!quit) return;
  for (const [id, { resolve, handover }] of appPending) {
    // Only caught downloads: one the person asked for waits while Spool starts.
    if (!handover) continue;
    appPending.delete(id);
    resolve(null);
  }
  void giveBackAll();
}

// One popup per download: while Spool is running and catching, its window is the one, so the
// browser's own is hidden. The browser offers this for the whole profile only.
let popupHidden = null; // unknown until set: an earlier run may have left it hidden
let popupQueue = Promise.resolve();
function syncBrowserPopup() {
  popupQueue = popupQueue
    .then(async () => {
      const hide = appOnline && appCatch === true;
      if (hide === popupHidden || !chrome.downloads.setUiOptions) return;
      popupHidden = null;
      await chrome.downloads.setUiOptions({ enabled: !hide });
      popupHidden = hide;
    })
    .catch(() => {}); // another extension may be hiding it too; tried again at the next change
}

function appRequest(msg, timeoutMs = 25000) {
  connectApp();
  if (!appPort) return Promise.resolve(null);
  const requestId = `r${Date.now()}_${appSeq++}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      appPending.delete(requestId);
      resolve(null);
    }, timeoutMs);
    appPending.set(requestId, {
      handover: Boolean(msg.request?.handover),
      resolve: (res) => {
        clearTimeout(timer);
        resolve(res);
      },
    });
    try {
      appPort.postMessage({ ...msg, requestId });
    } catch {
      appPending.delete(requestId);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function appSend(msg) {
  try {
    appPort?.postMessage(msg);
  } catch {
    // disconnected
  }
}

function fromAppJob(a) {
  return {
    id: a.id,
    title: (a.files && a.files[0]) || (a.fileName ? `${a.fileName}` : '') || a.title,
    url: a.url,
    pageUrl: a.pageUrl,
    format: a.format,
    mode: a.mode,
    engine: 'app',
    status: a.status,
    phase: a.phase,
    detail: a.detail,
    error: a.error,
    note: a.note,
    files: a.files || [],
    paths: a.paths || [],
    done: a.downloaded,
    total: a.size,
    bytes: a.downloaded,
    downloaded: a.downloaded,
    size: a.size,
    speed: a.speed,
    fraction: a.fraction,
    startedAt: a.startedAt,
    startAt: a.startAt ?? null,
    thumbnail: a.thumbnail || '',
    tabId: a.tabId ?? null,
    downloadIds: [],
  };
}

async function onAppMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.requestId && appPending.has(msg.requestId)) {
    appPending.get(msg.requestId).resolve(msg);
    appPending.delete(msg.requestId);
  }
  if (msg.type === 'pong') {
    setAppOnline(true);
    appRetryMs = 5000;
  } else if (msg.type === 'offline') {
    // Spool is installed but not running; it starts when the person sends it a download.
    setAppOnline(false);
    appRetryMs = 5000;
  } else if (msg.type === 'settings') {
    appCatch = msg.catchDownloads !== false;
    appSkip = msg.skipSites || [];
    syncBrowserPopup();
    await chrome.storage.local.set({ sp_catch: appCatch, sp_skip_sites: appSkip });
  } else if (msg.type === 'jobs' && Array.isArray(msg.jobs)) {
    if (!appOnline) setAppOnline(true);
    void settleHandovers(msg.jobs);
    const appJobs = msg.jobs.filter((j) => j.status !== 'cancelled' || Date.now() - (j.startedAt || 0) < 60000).map(fromAppJob);
    jobsWrite = jobsWrite.then(async () => {
      const local = (await loadJobs()).filter((j) => j.engine !== 'app');
      jobsCache = [...appJobs, ...local].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, 60);
      await chrome.storage.session.set({ sp_jobs: jobsCache }).catch(() => {});
    });
    await jobsWrite;
    // Refresh the on-page cards of the tabs whose downloads changed.
    const next = new Map();
    for (const job of appJobs) {
      const key = `${job.status}|${job.downloaded}|${job.phase}`;
      next.set(job.id, { key, tabId: job.tabId });
      if (lastAppJobs.get(job.id)?.key !== key) notifyTab(job);
    }
    // Downloads the app dropped (a window closed before Start, removed from the list) leave
    // their tab's cards too.
    for (const [id, old] of lastAppJobs) {
      if (!next.has(id)) notifyTab({ id, tabId: old.tabId, status: 'cancelled' });
    }
    lastAppJobs = next;
  } else if (msg.type === 'want_tabs') {
    queueTabsToApp(0);
  } else if (msg.type === 'focus_tab' && msg.tabId != null) {
    chrome.tabs.update(msg.tabId, { active: true }, (tab) => {
      void chrome.runtime.lastError;
      if (tab) chrome.windows.update(tab.windowId, { focused: true }, () => void chrome.runtime.lastError);
    });
  } else if (msg.type === 'rescan_tab' && msg.tabId != null) {
    chrome.tabs.sendMessage(msg.tabId, { type: 'SCAN_NOW' }).catch(() => {});
  } else if (msg.type === 'grab_tab' && msg.tabId != null) {
    // "Grab links" on a tab in Spool's main window
    chrome.tabs.get(msg.tabId, (tab) => {
      void chrome.runtime.lastError;
      void grabLinks(tab).then((res) => {
        if (!res.ok) appSend({ type: 'grab_failed', tabId: msg.tabId, error: res.error });
      });
    });
  }
}

// Every open web page tab, with the videos found in it (for the Video Grabber screens).
async function collectTabsMedia(skipTabId) {
  const tabs = await chrome.tabs.query({});
  const out = [];
  for (const tab of tabs) {
    if (!tab.url || !/^https?:/i.test(tab.url)) continue;
    if (tab.id === skipTabId) continue;
    out.push({
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || tab.url,
      url: tab.url,
      favIconUrl: /^(https?|data):/i.test(tab.favIconUrl || '') ? tab.favIconUrl : '',
      active: Boolean(tab.active),
      audible: Boolean(tab.audible),
      streams: await getStoredStreams(tab.id),
    });
  }
  return out;
}

let tabsTimer = null;
function queueTabsToApp(delay = 500) {
  if (!appPort || !appOnline) return;
  clearTimeout(tabsTimer);
  tabsTimer = setTimeout(async () => {
    appSend({ type: 'tabs', tabs: await collectTabsMedia(null) });
  }, delay);
}

chrome.tabs.onActivated.addListener(() => queueTabsToApp());
chrome.tabs.onCreated.addListener(() => queueTabsToApp());
chrome.tabs.onRemoved.addListener(() => queueTabsToApp());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.title || info.url || info.audible !== undefined || info.favIconUrl || info.status === 'complete') queueTabsToApp();
});

async function cookieHeaderFor(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}

// Hands a download to the app. Returns the app's job id, or null when the app isn't there.
async function cookiesFor(urls) {
  const seen = new Map();
  for (const url of urls) {
    if (!url || !/^https?:/i.test(url)) continue;
    try {
      for (const c of await chrome.cookies.getAll({ url })) {
        seen.set(`${c.domain}|${c.path}|${c.name}`, {
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          expirationDate: c.expirationDate ?? null,
        });
      }
    } catch {
      // no access to this site's cookies
    }
  }
  return [...seen.values()];
}

// The site's icon and the page's share picture, to show beside a download in the app.
async function tabArtwork(tabId) {
  let siteIcon = '';
  let pagePreview = '';
  if (tabId != null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      siteIcon = /^(https?:\/\/|data:image\/)/i.test(tab?.favIconUrl || '') ? tab.favIconUrl : '';
    } catch {
      // the tab may already be gone
    }
    try {
      // a frozen tab may never answer, and the browser's copy is paused meanwhile: don't wait for it
      const answer = await Promise.race([
        chrome.tabs.sendMessage(tabId, { type: 'PAGE_ART' }, { frameId: 0 }),
        new Promise((r) => setTimeout(r, 400)),
      ]);
      if (answer && typeof answer.preview === 'string' && /^https?:\/\//i.test(answer.preview)) pagePreview = answer.preview;
    } catch {
      // no content script (for example a browser-owned page) means no page preview
    }
  }
  return { siteIcon, pagePreview };
}

// Hands a download to the app (with the site's login, so signed-in downloads work).
// Returns { jobId, pending } or null when the app isn't there.
async function startInApp(stream, mode, tabId, extra = {}) {
  connectApp();
  if (!appPort) return null;
  const { audioFormat } = await getSettings();
  const artwork = await tabArtwork(tabId);
  const isYouTube = stream.format === 'YOUTUBE';
  const urls = [stream.url, stream.pageUrl];
  if (isYouTube) urls.push('https://www.youtube.com/');
  const cookies = await cookiesFor(urls);
  if (extra.handover && !appOnline) return null; // Spool quit meanwhile, and is not started for this
  const res = await appRequest({
    type: 'download',
    request: {
      url: stream.url,
      title: stream.title || '',
      format: stream.format || '',
      pageUrl: stream.pageUrl || '',
      mode,
      tabId: tabId ?? null,
      audioFormat,
      userAgent: navigator.userAgent,
      cookies,
      thumbnail: stream.thumbnail || '',
      siteIcon: artwork.siteIcon,
      pagePreview: artwork.pagePreview,
      size: stream.size || 0,
      fileName: extra.fileName || '',
      handover: Boolean(extra.handover),
    },
  });
  return res && res.ok ? { jobId: res.jobId, pending: Boolean(res.pending) } : null;
}

// ---------- catching the browser's own downloads ----------
// When a site starts a file download, the browser's copy is paused and the file handed to
// Spool. The browser's copy is cancelled only once Spool is receiving data; if
// Spool can't take it, the browser's download carries on. Single-use links are never lost.
// Only a running Spool catches: when it is closed the browser simply downloads.

// The browser's paused copies: browser download id -> { jobId, tabId, name, seen }. Kept for the
// browser session, because the browser may restart this script while Spool's window is open.
const handovers = new Map();
const handoversLoaded = chrome.storage.session.get('sp_handovers').then(
  ({ sp_handovers: kept }) => {
    for (const [id, h] of kept || []) handovers.set(id, { ...h, seen: false, missingSince: null });
    if (handovers.size) setTimeout(() => { if (!appOnline) void giveBackAll(); }, 3000);
  },
  () => {}
);

function saveHandovers() {
  chrome.storage.session.set({ sp_handovers: [...handovers] }).catch(() => {});
}

function resumeInBrowser(id) {
  chrome.downloads.resume(id).catch(() => {});
  letBrowserName(id);
}

// With "Ask where to save each file" on, the browser opens its Save As window as soon as it names
// a file, next to Spool's own. So the naming waits while Spool is taking the file; if the file
// goes back to the browser, it asks then. (Chrome waits 15 seconds at most, then asks anyway.)
const taking = new Set(); // browser downloads Spool is taking
const naming = new Map(); // browser download id -> lets the browser name it
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (!taking.has(item.id)) return;
  naming.set(item.id, suggest);
  return true; // answered later
});

function letBrowserName(id) {
  taking.delete(id);
  const suggest = naming.get(id);
  naming.delete(id);
  try {
    suggest?.();
  } catch {
    // the browser stopped waiting
  }
}

async function giveBackAll() {
  await handoversLoaded;
  if (!handovers.size) return;
  for (const id of handovers.keys()) resumeInBrowser(id);
  handovers.clear();
  saveHandovers();
}

function tellTab(tabId, msg) {
  if (tabId != null) chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

// Whether Spool is running. A download can be what wakes this script, so right after it
// starts, Spool gets a moment to answer (the browser's copy keeps going meanwhile).
async function spoolRunning() {
  connectApp();
  while (appPort && !(appOnline && appCatch !== null) && Date.now() - workerStartedAt < 1500) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return appOnline;
}

let skipCatchUntil = 0;

async function catchState() {
  const s = await chrome.storage.local.get(['sp_catch', 'sp_skip_sites']);
  return { on: s.sp_catch !== false, skip: Array.isArray(s.sp_skip_sites) ? s.sp_skip_sites : [] };
}

function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function siteSkipped(skip, ...urls) {
  return urls.some((u) => {
    const h = siteOf(u);
    return h && skip.some((s) => h === s || h.endsWith('.' + s));
  });
}

chrome.downloads.onCreated.addListener(async (item) => {
  if (item.byExtensionId === chrome.runtime.id) return; // our own fallback downloads
  if (Date.now() < skipCatchUntil) return; // Alt-click: let the browser keep this one
  const url = item.finalUrl || item.url;
  if (!/^https?:/i.test(url) || item.state !== 'in_progress') return;
  // Nothing slow before the pause: a small file is finished in a moment.
  if (!(await spoolRunning()) || !appCatch || siteSkipped(appSkip, url, item.referrer)) return;
  let paused = true;
  taking.add(item.id);
  try {
    await chrome.downloads.pause(item.id);
  } catch {
    paused = false; // already finished (small files) or not pausable: it stays with the browser
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tabId = tab?.id ?? null;
  let name = (item.filename || '').split(/[\\/]/).pop() || url.split('?')[0].split('/').pop() || '';
  try {
    if (!item.filename) name = decodeURIComponent(name);
  } catch {
    // a stray % in the address: use it as it is
  }
  if (!paused) {
    letBrowserName(item.id);
    if (popupHidden) tellTab(tabId, { type: 'BROWSER_SAVED', name });
    return;
  }
  const size = item.totalBytes > 0 ? item.totalBytes : 0;
  const res = await startInApp(
    { url, title: '', format: 'OTHER', pageUrl: item.referrer || tab?.url || '', size },
    'video',
    tabId,
    { handover: true, fileName: name }
  );
  if (!res) {
    resumeInBrowser(item.id);
    if (appOnline) tellTab(tabId, { type: 'HANDBACK', name });
    return;
  }
  handovers.set(item.id, { jobId: res.jobId, tabId, name, seen: lastAppJobs.has(res.jobId) });
  saveHandovers();
  tellTab(tabId, { type: 'CAUGHT', jobId: res.jobId, name, size, pending: res.pending });
});

// Finish a hand-over once Spool is receiving the file (or give it back to the browser).
// A download missing from Spool's list is looked at again a moment later: the list may be from
// just before the hand-over, or Spool may be quitting (then the browser gets its file back).
let missingTimer = null;
let latestJobs = [];
async function settleHandovers(appJobs) {
  latestJobs = appJobs;
  await handoversLoaded;
  clearTimeout(missingTimer);
  let changed = false;
  let missing = false;
  for (const [id, h] of handovers) {
    const j = appJobs.find((x) => x.id === h.jobId);
    if (j) h.missingSince = null;
    else {
      h.missingSince ??= Date.now();
      if (Date.now() - h.missingSince < 1000) {
        missing = true;
        continue;
      }
    }
    // On Spool's list and then gone: its window was closed without starting, or it was removed.
    const declined = j ? j.status === 'cancelled' : h.seen;
    const taken = j && ((j.status === 'downloading' && j.downloaded > 0) || j.status === 'done' || j.status === 'scheduled');
    if (taken || declined) {
      chrome.downloads.cancel(id).then(() => chrome.downloads.erase({ id })).catch(() => {});
      taking.delete(id);
      naming.delete(id);
    } else if (!j || j.status === 'error') {
      resumeInBrowser(id);
      tellTab(h.tabId, { type: 'HANDBACK', name: h.name });
    } else {
      h.seen = true;
      continue;
    }
    handovers.delete(id);
    changed = true;
  }
  if (changed) saveHandovers();
  if (missing) missingTimer = setTimeout(() => { if (appOnline) void settleHandovers(latestJobs); }, 1000);
}

syncBrowserPopup();
connectApp();

async function startDownload(stream, opts = {}) {
  // With the Spool app installed, it does the downloading.
  if (!opts.localOnly) {
    const res = await startInApp(stream, opts.mode === 'audio' ? 'audio' : 'video', opts.tabId ?? null);
    if (res) return res.jobId;
  }
  const format = stream.format && EXT_FOR_FORMAT[stream.format] ? stream.format : inferFormat(stream.url, '');
  const title = stream.title || stream.label || stream.filename || (format === 'OTHER' ? fileNameFromUrl(stream.url) : '');
  // "Audio only" makes no difference for a file that is already audio.
  const mode = opts.mode === 'audio' && !AUDIO_FORMATS.has(format) ? 'audio' : 'video';
  const job = {
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    url: stream.url,
    pageUrl: stream.pageUrl || '',
    title: cleanBaseName(title),
    format,
    status: 'starting',
    phase: 'Starting',
    done: 0,
    total: 0,
    bytes: 0,
    downloadIds: [],
    files: [],
    note: '',
    error: '',
    startedAt: Date.now(),
    saveAs: Boolean(opts.saveAs),
    mode,
    tabId: opts.tabId ?? null,
  };
  await addJob(job);

  const ruleId = await addRefererRule(stream.url, job.pageUrl);
  await updateJob(job.id, { ruleId });

  try {
    if (HELPER_FORMATS.has(format)) {
      removeRule(ruleId);
      await runHelperJob(job);
    } else if (format === 'HLS' || format === 'DASH' || mode === 'audio') {
      // Streams, and the sound of a plain video file, go through the extension's own engine.
      const { connections, audioFormat } = await getSettings();
      const engineFormat = format === 'HLS' || format === 'DASH' ? format : 'FILE';
      await updateJob(job.id, { status: 'downloading', phase: 'Starting', engine: 'offscreen' });
      await sendToOffscreen({
        type: 'START_JOB',
        job: { id: job.id, url: job.url, format: engineFormat, ext: EXT_FOR_FORMAT[format] || 'mp4', connections, mode, audioFormat },
      });
    } else {
      const ext = EXT_FOR_FORMAT[format] || 'mp4';
      // Any other file (zip, exe, pdf…) keeps the name it has on the server.
      const filename = format === 'OTHER' ? `Spool/${cleanBaseName(fileNameFromUrl(stream.url))}` : buildFilename(title, ext);
      const downloadId = await chromeDownload({
        url: stream.url,
        filename,
        conflictAction: 'uniquify',
        saveAs: job.saveAs,
      });
      await updateJob(job.id, { status: 'downloading', phase: 'Downloading', downloadIds: [downloadId] });
    }
  } catch (err) {
    removeRule(ruleId);
    await updateJob(job.id, { status: 'error', error: err && err.message ? err.message : String(err) });
  }
  return job.id;
}

// ---------- the helper program (yt-dlp) ----------

const helperPorts = new Map();

function helperMissing(message) {
  return /not found|forbidden|has exited|Error when communicating/i.test(message || '');
}

const HELPER_MISSING_TEXT =
  'The YouTube helper is not installed. Open the native-host folder and double-click "Install YouTube helper".';

function checkHelper() {
  // The Spool app brings its own up-to-date yt-dlp.
  if (appPort && appOnline) return Promise.resolve({ ok: true, ytdlp: 'app', app: true });
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'The helper did not answer.' }), 25000);
    try {
      chrome.runtime.sendNativeMessage(HELPER_HOST, { type: 'ping' }, (res) => {
        clearTimeout(timer);
        const err = chrome.runtime.lastError;
        if (err || !res) {
          resolve({ ok: false, missing: helperMissing(err?.message), error: err?.message || 'No answer' });
        } else {
          resolve({ ok: Boolean(res.ytdlp), ytdlp: res.ytdlp, outDir: res.outDir, error: res.error });
        }
      });
    } catch (err) {
      clearTimeout(timer);
      resolve({ ok: false, missing: true, error: String(err) });
    }
  });
}

function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function runHelperJob(job) {
  const { audioFormat } = await getSettings();
  await updateJob(job.id, { status: 'downloading', phase: 'Asking the helper', engine: 'helper' });
  let port;
  try {
    port = chrome.runtime.connectNative(HELPER_HOST);
  } catch (err) {
    await updateJob(job.id, { status: 'error', error: HELPER_MISSING_TEXT });
    return;
  }
  helperPorts.set(job.id, port);
  let finished = false;

  port.onMessage.addListener((msg) => {
    if (msg.type === 'progress') {
      const parts = [msg.phase];
      if (msg.total) parts.push(`${formatBytes(msg.done)} of ${formatBytes(msg.total)}`);
      else if (msg.done) parts.push(formatBytes(msg.done));
      if (msg.speed) parts.push(`${formatBytes(msg.speed)}/s`);
      void updateJob(job.id, (j) =>
        j.status === 'cancelled'
          ? {}
          : {
              phase: msg.phase,
              done: msg.total ? msg.done : 0,
              total: msg.total || 0,
              speed: msg.speed || 0,
              detail: parts.join(' • '),
            }
      );
    } else if (msg.type === 'done') {
      finished = true;
      const files = msg.files || [];
      void updateJob(job.id, {
        status: 'done',
        phase: 'Done',
        detail: '',
        bytes: files.reduce((n, f) => n + (f.size || 0), 0),
        files: files.map((f) => f.path.split(/[\\/]/).pop()),
        paths: files.map((f) => f.path),
      });
      port.disconnect();
      helperPorts.delete(job.id);
    } else if (msg.type === 'error') {
      finished = true;
      void updateJob(job.id, (j) => (j.status === 'cancelled' ? {} : { status: 'error', error: msg.error, detail: '' }));
      port.disconnect();
      helperPorts.delete(job.id);
    }
  });
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message || '';
    helperPorts.delete(job.id);
    if (finished) return;
    void updateJob(job.id, (j) =>
      j.status === 'cancelled'
        ? {}
        : { status: 'error', detail: '', error: helperMissing(reason) ? HELPER_MISSING_TEXT : `The helper stopped unexpectedly. ${reason}` }
    );
  });
  port.postMessage({ type: 'download', url: job.url, mode: job.mode, audioFormat });
}

async function cancelJob(jobId) {
  const job = await getJob(jobId);
  if (!job) return;
  if (job.engine === 'app') {
    appSend({ type: 'cancel', jobId });
    return;
  }
  const port = helperPorts.get(jobId);
  if (port) {
    try {
      port.postMessage({ type: 'cancel' });
    } catch {
      // already gone
    }
    setTimeout(() => port.disconnect(), 1500);
  }
  for (const id of job.downloadIds || []) chrome.downloads.cancel(id).catch(() => {});
  if (job.engine === 'offscreen') {
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'CANCEL_JOB', jobId }).catch(() => {});
  }
  removeRule(job.ruleId);
  await updateJob(jobId, { status: 'cancelled', phase: 'Cancelled' });
}

// Messages from the offscreen engine
async function onEngineMessage(msg) {
  if (msg.type === 'JOB_PROGRESS') {
    await updateJob(msg.jobId, (job) =>
      job.status === 'cancelled' ? {} : { status: 'downloading', phase: msg.phase, done: msg.done, total: msg.total, bytes: msg.bytes }
    );
  } else if (msg.type === 'JOB_OUTPUT') {
    const job = await getJob(msg.jobId);
    if (!job || job.status === 'cancelled') {
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE', blobUrl: msg.blobUrl }).catch(() => {});
      return;
    }
    const filename = job.format === 'OTHER' ? `Spool/${job.title}` : `Spool/${job.title}${msg.suffix || ''}.${msg.ext}`;
    try {
      const downloadId = await chromeDownload({
        url: msg.blobUrl,
        filename,
        conflictAction: 'uniquify',
        saveAs: job.saveAs,
      });
      await updateJob(msg.jobId, (j) => ({
        status: msg.last ? 'saving' : j.status,
        phase: msg.last ? 'Saving' : j.phase,
        downloadIds: [...(j.downloadIds || []), downloadId],
        blobs: { ...(j.blobs || {}), [downloadId]: msg.blobUrl },
        files: [...(j.files || []), filename],
        note: [j.note, msg.note].filter(Boolean).join(' '),
      }));
    } catch (err) {
      await updateJob(msg.jobId, { status: 'error', error: String(err && err.message ? err.message : err) });
    }
  } else if (msg.type === 'JOB_ERROR') {
    const job = await getJob(msg.jobId);
    removeRule(job?.ruleId);
    await updateJob(msg.jobId, { status: msg.cancelled ? 'cancelled' : 'error', error: msg.cancelled ? '' : msg.error });
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state && !delta.error) return;
  // A download can fail or finish before its job has recorded the download id, so give
  // the job a moment to catch up before deciding the download isn't ours.
  let job = null;
  for (let attempt = 0; attempt < 10 && !job; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 200));
    await jobsWrite;
    const jobs = await loadJobs();
    job = jobs.find((j) => (j.downloadIds || []).includes(delta.id));
  }
  if (!job) return;

  const state = delta.state?.current;
  if (state === 'complete' || state === 'interrupted') {
    const blobUrl = job.blobs?.[delta.id];
    if (blobUrl) chrome.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE', blobUrl }).catch(() => {});
  }

  if (state === 'interrupted' || delta.error) {
    const reason = delta.error?.current || 'INTERRUPTED';
    if (job.status === 'cancelled') return;
    // The browser's downloader can't send the page as Referer and some sites refuse it.
    // Retry once through the extension's own engine, which can.
    if (!job.engine && RETRYABLE.has(reason)) {
      await updateJob(job.id, { engine: 'offscreen', phase: 'Retrying', downloadIds: [] });
      try {
        const { connections, audioFormat } = await getSettings();
        await sendToOffscreen({
          type: 'START_JOB',
          job: { id: job.id, url: job.url, format: 'FILE', ext: EXT_FOR_FORMAT[job.format] || 'mp4', connections, mode: job.mode, audioFormat },
        });
        return;
      } catch {
        // fall through to the error below
      }
    }
    removeRule(job.ruleId);
    const friendly =
      reason === 'USER_CANCELED'
        ? ''
        : reason === 'SERVER_FORBIDDEN' || reason === 'SERVER_UNAUTHORIZED'
          ? 'The site refused the download (it may need you to be signed in, or it protects its videos).'
          : `Download failed (${reason}).`;
    await updateJob(job.id, { status: reason === 'USER_CANCELED' ? 'cancelled' : 'error', error: friendly });
  } else if (state === 'complete') {
    const results = await chrome.downloads.search({ id: delta.id });
    const item = results[0];
    const isStream = job.engine === 'offscreen';
    if (isStream && job.status !== 'saving') return; // more files still coming
    const allIds = job.downloadIds || [];
    const states = await Promise.all(allIds.map((id) => chrome.downloads.search({ id }).then((r) => r[0]?.state)));
    if (states.every((s) => s === 'complete')) {
      removeRule(job.ruleId);
      await updateJob(job.id, {
        status: 'done',
        phase: 'Done',
        bytes: isStream ? job.bytes : item?.fileSize || job.bytes,
      });
    }
  }
});

// ---------- grab links ----------
// Lists the files on a page and hands the list to Spool, which opens its "Grab links" window.

const GRAB_COOKIE_SITES = 25;

async function grabLinks(tab) {
  if (!tab || tab.id == null || !/^https?:/i.test(tab.url || '')) {
    return { ok: false, error: 'Spool can only grab links from web pages.' };
  }
  let page;
  try {
    page = await chrome.tabs.sendMessage(tab.id, { type: 'COLLECT_LINKS' }, { frameId: 0 });
  } catch {
    page = null;
  }
  if (!page || !page.ok) {
    return { ok: false, error: 'Spool could not read this page. Reload it and try again.' };
  }
  const items = Array.isArray(page.items) ? page.items : [];
  if (!items.length) {
    return { ok: false, error: 'No files on this page to grab.' };
  }
  connectApp();
  if (!appPort) return { ok: false, error: 'Spool is not installed or could not be started.' };
  // The page's and the files' sites' cookies, so signed-in and protected files come through.
  const origins = [];
  const seen = new Set();
  for (const u of [page.url, ...items.map((i) => i.url), ...items.map((i) => i.thumb)]) {
    try {
      const o = new URL(u).origin;
      if (!seen.has(o)) {
        seen.add(o);
        origins.push(o + '/');
      }
    } catch {
      // not an address
    }
    if (origins.length >= GRAB_COOKIE_SITES) break;
  }
  const res = await appRequest({
    type: 'grab',
    request: {
      pageUrl: page.url || tab.url,
      pageTitle: page.title || tab.title || '',
      tabId: tab.id,
      userAgent: navigator.userAgent,
      cookies: await cookiesFor(origins),
      items,
    },
  });
  if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'Spool did not answer. Open Spool and try again.' };
  return { ok: true, count: items.length };
}

// ---------- context menu ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'sp-download-link',
      title: 'Download with Spool',
      contexts: ['link', 'video', 'audio'],
    });
    chrome.contextMenus.create({
      id: 'sp-download-audio',
      title: 'Download audio only with Spool',
      contexts: ['link', 'video', 'audio'],
    });
    chrome.contextMenus.create({
      id: 'sp-grab-links',
      title: 'Grab links with Spool',
      contexts: ['page', 'selection', 'image', 'link'],
    });
    chrome.contextMenus.create({
      id: 'sp-download-all',
      title: 'Download all detected media on this page',
      contexts: ['page'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const targetUrl = info.srcUrl || info.linkUrl;
  if ((info.menuItemId === 'sp-download-link' || info.menuItemId === 'sp-download-audio') && targetUrl) {
    if (/^(blob|data):/i.test(targetUrl)) return;
    void startDownload(
      { url: targetUrl, title: tab?.title, pageUrl: tab?.url, format: inferFormat(targetUrl, '') },
      { mode: info.menuItemId === 'sp-download-audio' ? 'audio' : 'video' }
    );
  } else if (info.menuItemId === 'sp-grab-links' && tab?.id != null) {
    void grabLinks(tab).then((res) => {
      if (!res.ok) chrome.tabs.sendMessage(tab.id, { type: 'GRAB_FLASH', text: res.error }, { frameId: 0 }).catch(() => {});
    });
  } else if (info.menuItemId === 'sp-download-all' && tab?.id != null) {
    void getStoredStreams(tab.id).then((streams) => streams.forEach((s) => void startDownload(s)));
  }
});

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.target === 'offscreen') return;

  if (msg.target === 'background') {
    void onEngineMessage(msg);
    return;
  }

  if (msg.type === 'REPORT_PAGE_VIDEO') {
    // A YouTube video page (or an embedded YouTube player), an Instagram post, reel or story, or
    // a video on one of the sites in sites.js told us which video it shows. Spool downloads it
    // from that page link with yt-dlp.
    const tabId = sender.tab?.id;
    if (tabId == null || STORE_BUILD) return;
    // PAGE: a page link for yt-dlp. MP4: a whole file the page itself found (Instagram stories).
    const format = msg.format === 'PAGE' || msg.format === 'MP4' ? msg.format : 'YOUTUBE';
    void (async () => {
      if (msg.replace) {
        // The page now shows another video: drop what it reported before (for a site, everything
        // listed for that site, so a story's file replaces its page link and the story before).
        const list = await getStoredStreams(tabId);
        const kept = list.filter((s) => (msg.site ? s.site !== msg.site : s.format !== format) || s.url === msg.url);
        if (kept.length !== list.length) {
          list.length = 0;
          list.push(...kept);
          persistStreams(tabId, list);
        }
      }
      if (msg.url) {
        await upsertStream(tabId, {
          url: msg.url,
          title: msg.title || '',
          pageUrl: msg.pageUrl || msg.url,
          format,
          resolution: msg.resolution || '',
          thumbnail: msg.thumbnail || '',
          site: msg.site || '',
        });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'CHECK_HELPER') {
    void checkHelper().then(sendResponse);
    return true;
  }

  if (msg.type === 'REVEAL_FILE' && msg.path) {
    chrome.runtime.sendNativeMessage(HELPER_HOST, { type: 'reveal', path: msg.path }, () => {
      void chrome.runtime.lastError;
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'REPORT_DOM_MEDIA') {
    const tabId = msg.tabId ?? sender.tab?.id;
    if (tabId == null) return;
    if (isYouTubeMediaUrl(msg.url) || isAdUrl(msg.url)) return;
    if (hiddenOnSite(sender.tab?.url, msg.url)) return;
    const format = inferFormat(msg.url, msg.contentType || '');
    if (isSegmentUrl(msg.url, msg.contentType || '')) {
      sendResponse({ ok: false });
      return;
    }
    void upsertStream(tabId, {
      url: msg.url,
      title: msg.title || sender.tab?.title,
      pageUrl: sender.tab?.url || msg.pageUrl || '',
      format,
      resolution: msg.resolution || '',
      thumbnail: msg.thumbnail || '',
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'GET_TAB_STREAMS') {
    const tabId = msg.tabId ?? sender.tab?.id;
    if (tabId == null) {
      sendResponse({ streams: [] });
      return;
    }
    void getStoredStreams(tabId).then((streams) => sendResponse({ streams }));
    return true;
  }

  if (msg.type === 'START_DOWNLOAD' && msg.stream && msg.stream.url) {
    const stream = { ...msg.stream };
    // The store build never hands YouTube to the app (see config.js).
    if (STORE_BUILD && (stream.format === 'YOUTUBE' || isYouTubeAddress(stream.url) || isYouTubeAddress(stream.pageUrl) || isYouTubeAddress(sender.tab?.url))) {
      sendResponse({ started: false, blocked: 'youtube' });
      return;
    }
    // Only the on-page button sends no tabId: then the page is the sender's own tab. The popup
    // and the Spool app say which tab the video belongs to (or -1 for none).
    if (msg.tabId == null) {
      if (!stream.pageUrl && sender.tab?.url) stream.pageUrl = sender.tab.url;
      if (!stream.title && sender.tab?.title) stream.title = sender.tab.title;
    }
    const tabId = msg.tabId ?? sender.tab?.id ?? null;
    void startDownload(stream, { saveAs: Boolean(msg.saveAs), mode: msg.mode === 'audio' ? 'audio' : 'video', tabId }).then((jobId) =>
      sendResponse({ started: true, jobId })
    );
    return true;
  }

  if (msg.type === 'GET_TABS_MEDIA') {
    void collectTabsMedia(sender.tab?.id).then((tabs) => sendResponse({ tabs }));
    return true;
  }

  if (msg.type === 'SKIP_NEXT_CATCH') {
    skipCatchUntil = Date.now() + 4000;
    return;
  }

  if ((msg.type === 'PAUSE_JOB' || msg.type === 'RESUME_JOB' || msg.type === 'OPEN_JOB') && msg.jobId) {
    appSend({ type: msg.type === 'PAUSE_JOB' ? 'pause' : msg.type === 'RESUME_JOB' ? 'resume' : 'open_job', jobId: msg.jobId });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'GET_CATCH_STATE') {
    void catchState().then(({ on, skip }) =>
      sendResponse({ on, siteOn: !siteSkipped(skip, msg.url || ''), site: siteOf(msg.url || ''), installed: Boolean(appPort), online: appOnline })
    );
    return true;
  }

  if (msg.type === 'SET_SITE_CATCH' && msg.site) {
    void (async () => {
      const { skip } = await catchState();
      const next = skip.filter((s) => s !== msg.site);
      if (!msg.on) next.push(msg.site);
      appSkip = next;
      await chrome.storage.local.set({ sp_skip_sites: next });
      appSend({ type: 'skip_site', host: msg.site, skip: !msg.on });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'GRAB_LINKS' && msg.tabId != null) {
    chrome.tabs.get(msg.tabId, (tab) => {
      void chrome.runtime.lastError;
      void grabLinks(tab).then(sendResponse);
    });
    return true;
  }

  if (msg.type === 'OPEN_APP') {
    connectApp();
    appSend({ type: 'open_app' });
    sendResponse({ ok: Boolean(appPort) });
    return;
  }

  if (msg.type === 'APP_STATUS') {
    sendResponse({ installed: Boolean(appPort), online: appOnline });
    return;
  }

  if (msg.type === 'FOCUS_TAB' && msg.tabId != null) {
    chrome.tabs.update(msg.tabId, { active: true }, (tab) => {
      void chrome.runtime.lastError;
      if (tab) chrome.windows.update(tab.windowId, { focused: true }, () => void chrome.runtime.lastError);
      sendResponse({ ok: Boolean(tab) });
    });
    return true;
  }

  if (msg.type === 'RESCAN_TAB' && msg.tabId != null) {
    chrome.tabs.sendMessage(msg.tabId, { type: 'SCAN_NOW' }).catch(() => {});
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'GET_JOBS') {
    void (async () => {
      await jobsWrite;
      let jobs = await loadJobs();
      if (msg.tabId != null) jobs = jobs.filter((j) => j.tabId === msg.tabId);
      sendResponse({ jobs: await describeJobs(jobs) });
    })();
    return true;
  }

  if (msg.type === 'SHOW_JOB' && msg.jobId) {
    void showJobFile(msg.jobId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'REMOVE_JOBS' && Array.isArray(msg.jobIds)) {
    const appIds = (jobsCache || []).filter((j) => j.engine === 'app' && msg.jobIds.includes(j.id)).map((j) => j.id);
    if (appIds.length) appSend({ type: 'remove', jobIds: appIds });
    void (async () => {
      await jobsWrite;
      for (const id of msg.jobIds) {
        const job = (await loadJobs()).find((j) => j.id === id);
        if (job && RUNNING.has(job.status)) await cancelJob(id);
      }
      jobsWrite = jobsWrite.then(async () => {
        jobsCache = (await loadJobs()).filter((j) => !msg.jobIds.includes(j.id));
        await chrome.storage.session.set({ sp_jobs: jobsCache }).catch(() => {});
      });
      await jobsWrite;
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'CANCEL_JOB' && msg.jobId) {
    void cancelJob(msg.jobId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'CLEAR_FINISHED_JOBS') {
    // Finished means saved, failed or cancelled; paused, scheduled and waiting downloads stay.
    const FINISHED = new Set(['done', 'error', 'cancelled']);
    const finishedApp = (jobsCache || []).filter((j) => j.engine === 'app' && FINISHED.has(j.status)).map((j) => j.id);
    if (finishedApp.length) appSend({ type: 'remove', jobIds: finishedApp });
    jobsWrite = jobsWrite.then(async () => {
      const jobs = await loadJobs();
      jobsCache = jobs.filter((j) => !FINISHED.has(j.status));
      await chrome.storage.session.set({ sp_jobs: jobsCache }).catch(() => {});
    });
    void jobsWrite.then(() => sendResponse({ ok: true }));
    return true;
  }
});
