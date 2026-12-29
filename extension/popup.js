// The toolbar popup: this page's videos, what's downloading, and the per-site catch switch.
const $ = (id) => document.getElementById(id);
const AUDIO_FORMATS = new Set(['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO']);
const RUNNING = new Set(['starting', 'downloading', 'saving']);
let tab = null;
let streams = [];

// The same drawn tiles as the app, for videos without a picture: their kind, not a word.
const KIND_ART = {
  video: 'M3.5 5.5h17v13h-17zM10 9.4v5.2l4.4-2.6z',
  audio: 'M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM19 15.5a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5',
};
function fileTile(format) {
  const f = String(format || '').toUpperCase();
  const kind = ['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO', 'OPUS', 'AAC'].includes(f) ? 'audio' : f === 'OTHER' ? 'file' : 'video';
  const div = document.createElement('div');
  div.className = 'ft';
  div.title = f === 'YOUTUBE' ? 'YouTube video' : f;
  div.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${KIND_ART[kind]}"/></svg>`;
  return div;
}

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      void chrome.runtime.lastError;
      resolve(res || null);
    });
  });
}

function size(b) {
  if (!b || b <= 0) return '';
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function start(stream, mode, btn) {
  btn.disabled = true;
  void send({ type: 'START_DOWNLOAD', stream: { ...stream, pageUrl: stream.pageUrl || tab?.url || '' }, mode, tabId: tab?.id }).then((res) => {
    btn.textContent = res?.started ? 'Sent' : 'Failed';
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = mode === 'audio' ? 'Audio' : AUDIO_FORMATS.has(stream.format) ? 'Save' : 'Video';
    }, 1500);
  });
}

function renderStreams(note) {
  const list = $('streamList');
  list.textContent = '';
  if (!streams.length) {
    list.appendChild(el('div', 'empty', note || 'No video found yet. Press play on the video, then Scan again.'));
    return;
  }
  for (const s of streams.slice(0, 6)) {
    const row = el('div', 'vid');
    if (s.thumbnail) {
      const img = el('img');
      img.src = s.thumbnail;
      img.alt = '';
      img.onerror = () => img.replaceWith(fileTile(s.format));
      row.appendChild(img);
    } else {
      row.appendChild(fileTile(s.format));
    }
    const info = el('div');
    info.style.minWidth = '0';
    info.appendChild(el('div', 't', s.label || s.title || 'Video'));
    const meta = el('div', 's');
    const kind = s.format === 'YOUTUBE' ? 'YouTube · best quality' : s.site ? `${s.site} · best quality` : s.format === 'HLS' || s.format === 'DASH' ? `${s.format} stream` : s.format;
    meta.appendChild(el('span', 'num', [kind, s.resolution, size(s.size)].filter(Boolean).join(' · ')));
    const chips = el('span', 'chips');
    if (AUDIO_FORMATS.has(s.format)) {
      const b = el('button', 'chip solid', 'Save');
      b.onclick = () => start(s, 'video', b);
      chips.appendChild(b);
    } else {
      const v = el('button', 'chip solid', 'Video');
      v.onclick = () => start(s, 'video', v);
      const a = el('button', 'chip', 'Audio');
      a.onclick = () => start(s, 'audio', a);
      chips.append(v, a);
    }
    meta.appendChild(chips);
    info.appendChild(meta);
    row.appendChild(info);
    list.appendChild(row);
  }
}

function jobLine(j) {
  if (j.status === 'pending') return 'Waiting for you in Spool';
  if (j.status === 'queued') return 'Waiting its turn';
  if (j.status === 'paused') return 'Paused';
  if (j.status === 'scheduled') return j.startAt ? `Starts ${new Date(j.startAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Scheduled';
  if (j.status === 'error') return j.error || 'Failed';
  if (j.status === 'done') return `Saved ${size(j.bytes || j.size)}`;
  if (j.status === 'cancelled') return 'Cancelled';
  return j.detail || j.phase || 'Starting…';
}

async function renderJobs() {
  const { sp_jobs: all = [] } = await chrome.storage.session.get('sp_jobs');
  const jobs = all
    .filter((j) => j.status !== 'cancelled')
    .sort((a, b) => Number(RUNNING.has(b.status) || b.status === 'pending') - Number(RUNNING.has(a.status) || a.status === 'pending') || (b.startedAt || 0) - (a.startedAt || 0))
    .slice(0, 4);
  $('jobsSection').hidden = jobs.length === 0;
  const running = all.filter((j) => RUNNING.has(j.status));
  const rate = running.reduce((n, j) => n + (j.speed || 0), 0);
  $('jobsMeta').textContent = running.length ? `${running.length} running${rate ? ` · ${(rate / 1024 / 1024).toFixed(1)} MB/s` : ''}` : '';
  $('btnClear').hidden = !all.some((j) => j.status === 'done' || j.status === 'error');
  const list = $('jobList');
  list.textContent = '';
  for (const j of jobs) {
    const row = el('div', `job ${j.status}`);
    const top = el('div', 't num');
    top.appendChild(el('b', '', j.title || 'Download'));
    const app = j.engine === 'app';
    let action = null;
    if (RUNNING.has(j.status) && app) action = ['Pause', () => send({ type: 'PAUSE_JOB', jobId: j.id })];
    else if (j.status === 'paused' && app) action = ['Resume', () => send({ type: 'RESUME_JOB', jobId: j.id })];
    else if ((j.status === 'pending' || j.status === 'scheduled') && app) action = ['Open', () => send({ type: 'OPEN_JOB', jobId: j.id })];
    else if (j.status === 'done') action = ['Show', () => send({ type: 'SHOW_JOB', jobId: j.id })];
    else if (RUNNING.has(j.status)) action = ['Cancel', () => send({ type: 'CANCEL_JOB', jobId: j.id })];
    if (RUNNING.has(j.status) && j.size) top.appendChild(el('span', '', `${Math.floor((j.downloaded / j.size) * 100)}%`));
    if (action) {
      const b = el('button', '', action[0]);
      b.onclick = () => void action[1]().then(renderJobs);
      top.appendChild(b);
    }
    row.appendChild(top);
    row.appendChild(el('div', 'm num', jobLine(j)));
    // A bar only while there is progress to show; a finished download just says Saved.
    if (RUNNING.has(j.status) || j.status === 'paused') {
      const tr = el('div', 'track');
      const fill = el('i');
      const frac = j.size ? j.downloaded / j.size : 0;
      fill.style.width = `${Math.min(100, frac * 100).toFixed(1)}%`;
      tr.appendChild(fill);
      row.appendChild(tr);
    }
    list.appendChild(row);
  }
}

async function renderApp() {
  const st = await send({ type: 'APP_STATUS' });
  const state = $('appState');
  state.className = `st ${st?.online ? 'on' : ''}`;
  state.lastChild.textContent = st?.online ? 'App connected' : st?.installed ? 'App starts when you download' : 'App not installed';
  $('btnOpenApp').hidden = !st?.installed;
  if (tab?.url && /^https?:/i.test(tab.url) && st?.installed) {
    const c = await send({ type: 'GET_CATCH_STATE', url: tab.url });
    $('catchRow').hidden = !c;
    if (c) {
      const sw = $('catchSwitch');
      sw.setAttribute('aria-checked', String(c.on && c.siteOn));
      sw.disabled = !c.on;
      $('catchHint').textContent = !c.on
        ? 'Catching is switched off in Spool settings'
        : !c.online
        ? 'Spool is closed, so the browser downloads files itself'
        : c.siteOn
          ? `Files you download on ${c.site} open in Spool`
          : `The browser keeps its downloads on ${c.site}`;
      sw.onclick = async () => {
        const next = sw.getAttribute('aria-checked') !== 'true';
        await send({ type: 'SET_SITE_CATCH', site: c.site, on: next });
        void renderApp();
      };
    }
  }
  // Pages with nothing found: Spool can still try the page with yt-dlp.
  const box = $('helperBox');
  box.hidden = true;
  if (st?.installed && tab?.url && /^https?:/i.test(tab.url) && !streams.some((s) => s.format === 'YOUTUBE' || s.site)) {
    box.textContent = '';
    box.className = 'helper';
    if (self.SPOOL_STORE_BUILD && /^https?:\/\/([^/]+\.)?(youtube\.com|youtu\.be)\//i.test(tab.url || '')) {
      box.hidden = true;
      return;
    }
    box.appendChild(el('div', '', streams.length ? 'Not listed, or not working?' : 'Let Spool try this page'));
    const chips = el('span', 'chips');
    for (const [label, mode] of [['Video', 'video'], ['Audio', 'audio']]) {
      const b = el('button', mode === 'video' ? 'chip solid' : 'chip', label);
      b.onclick = () => start({ url: tab.url, title: tab.title, format: 'PAGE', pageUrl: tab.url }, mode, b);
      chips.appendChild(b);
    }
    box.appendChild(chips);
    box.hidden = false;
  } else if (!st?.installed) {
    box.className = 'helper warn';
    box.textContent = self.SPOOL_STORE_BUILD
      ? 'For pause and resume, and catching downloads, install Spool for Windows. Without it the extension downloads plain videos by itself.'
      : 'For YouTube, pause and resume, and catching downloads, install Spool for Windows. Without it the extension downloads plain videos by itself.';
    box.hidden = false;
  }
}

async function load(rescan) {
  // ?tab=<id> opens the popup for a given tab (used when testing it in a page of its own).
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  [tab] = forced ? [await chrome.tabs.get(forced)] : await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  let host = '';
  try {
    host = new URL(tab.url).hostname.replace(/^www\./, '');
  } catch {
    host = '';
  }
  $('site').textContent = host;
  if (!tab.url || !/^(https?|file):/i.test(tab.url)) {
    streams = [];
    renderStreams('Browser pages can’t be scanned. Open a page with a video.');
    void renderApp();
    return;
  }
  if (rescan) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'SCAN_NOW' });
    } catch {
      // the page was open before the extension: nothing to ask
    }
  }
  const res = await send({ type: 'GET_TAB_STREAMS', tabId: tab.id });
  streams = res?.streams || [];
  renderStreams();
  void renderApp();
}

chrome.storage.local.get(['sp_enabled'], (r) => {
  $('toggleEnabled').checked = r.sp_enabled !== false;
});
$('toggleEnabled').addEventListener('change', (e) => chrome.storage.local.set({ sp_enabled: e.target.checked }));
$('btnClear').onclick = () => {
  // Takes finished downloads off the list here and in the app; the files stay where they are.
  chrome.runtime.sendMessage({ type: 'CLEAR_FINISHED_JOBS' }, () => {
    void chrome.runtime.lastError;
    void renderJobs();
  });
};
$('btnRefresh').addEventListener('click', () => void load(true));
$('btnGrab').addEventListener('click', async () => {
  if (!tab) return;
  const btn = $('btnGrab');
  btn.disabled = true;
  btn.textContent = 'Opening…';
  const res = await send({ type: 'GRAB_LINKS', tabId: tab.id });
  if (res && res.ok) {
    window.close();
    return;
  }
  btn.disabled = false;
  btn.textContent = 'Grab links';
  const box = $('helperBox');
  box.className = 'helper warn';
  // No answer at all: this copy of the extension is still running its old background script
  // (the popup's files are read fresh, the background only updates on reload).
  box.textContent = (res && res.error) || 'The Spool extension needs reloading: open chrome://extensions and press the reload arrow on Spool, then try again.';
  box.hidden = false;
});
$('btnOpenApp').addEventListener('click', () => void send({ type: 'OPEN_APP' }).then(() => window.close()));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.sp_jobs) void renderJobs();
  if (area === 'session' && tab && changes[`tab_streams_${tab.id}`]) {
    streams = changes[`tab_streams_${tab.id}`].newValue || [];
    renderStreams();
  }
});
setInterval(renderJobs, 1000);
void load(true);
void renderJobs();
