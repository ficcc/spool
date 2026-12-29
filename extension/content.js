// Spool content script: finds <video>/<audio> on the page, relays what the page hook
// sees, and draws the floating "Download this video" panel over the main player.
(() => {
  if (window.__streamPulseContentInit) return;
  window.__streamPulseContentInit = true;

  const ext = chrome;
  const isTop = window.self === window.top;
  const reported = new Set();
  const AUDIO_FORMATS = new Set(['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO']);

  let detectedStreams = [];
  const panelSettings = { enabled: true, panelMode: 'full', dismissed: false };
  // The floating bubble: collapsed to the Spool logo until clicked; dragged anywhere, and the spot
  // is remembered for every site ({ side: 'left' | 'right', dx, top } in pixels from that edge).
  let bubbleOpen = false;
  let bubblePos = null;
  let dragging = null;
  let activeVideo = null;
  let hostEl = null;
  let shadowRoot = null;
  let dropdownOpen = false;
  let lastRenderKey = '';
  let flash = '';
  let flashTimer = null;

  function alive() {
    try {
      return Boolean(ext.runtime && ext.runtime.id);
    } catch {
      return false;
    }
  }

  function safeSendMessage(payload, cb) {
    if (!alive()) return cb && cb(null);
    try {
      ext.runtime.sendMessage(payload, (res) => {
        void ext.runtime.lastError;
        if (cb) cb(res || null);
      });
    } catch {
      if (cb) cb(null);
    }
  }

  // On YouTube itself only the video page entry is listed; its stream pieces and interface
  // sounds are not useful downloads.
  const onYouTubeSite = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i.test(location.hostname);

  function report(url, extra = {}) {
    if (onYouTubeSite) return;
    if (!url || typeof url !== 'string') return;
    if (/^(blob|data|about|javascript):/i.test(url)) return;
    let abs;
    try {
      abs = new URL(url, location.href).href;
    } catch {
      return;
    }
    const key = abs + '|' + (extra.resolution || '');
    if (reported.has(key)) return;
    reported.add(key);
    safeSendMessage({
      type: 'REPORT_DOM_MEDIA',
      url: abs,
      title: (isTop ? document.title : '') || '',
      contentType: extra.contentType || '',
      resolution: extra.resolution || '',
      thumbnail: extra.thumbnail || pageThumb(activeVideo),
    });
  }

  // Media the page loads with fetch/XHR, seen passively through the browser's resource
  // timeline. The page's own fetch is never wrapped, so Spool stays out of the
  // page's call stacks and its console errors. (The background worker also watches the
  // network and sees content types; this only adds what a frame loads itself.)
  const MEDIA_URL_RE = /\.(mp4|webm|m4v|mov|mkv|m3u8|mpd|mp3|m4a|aac|ogg|opus|flac|wav)(\?|$|#)/i;
  const STREAM_PARAM_RE = /(mime=video|mime=audio|\/hls\/|\/dash\/|playlist\.m3u8|master\.m3u8|manifest\.mpd)/i;
  function watchResource(entry) {
    if (entry.initiatorType !== 'fetch' && entry.initiatorType !== 'xmlhttprequest') return;
    if (MEDIA_URL_RE.test(entry.name) || STREAM_PARAM_RE.test(entry.name)) report(entry.name);
  }
  try {
    new PerformanceObserver((list) => list.getEntries().forEach(watchResource)).observe({ type: 'resource', buffered: true });
  } catch {
    // Resource timing not available in this frame.
  }

  const validPos = (p) => (p && (p.side === 'left' || p.side === 'right') && isFinite(p.dx) && isFinite(p.top) ? p : null);

  ext.storage.local.get(['sp_enabled', 'sp_panel_mode', 'sp_bubble_pos'], (res) => {
    panelSettings.enabled = res.sp_enabled !== false;
    panelSettings.panelMode = res.sp_panel_mode === 'mini' ? 'mini' : 'full';
    bubblePos = validPos(res.sp_bubble_pos);
    renderOverlay(true);
  });

  ext.storage.onChanged.addListener((changes) => {
    if (changes.sp_enabled) panelSettings.enabled = changes.sp_enabled.newValue !== false;
    if (changes.sp_panel_mode) panelSettings.panelMode = changes.sp_panel_mode.newValue || 'full';
    if (changes.sp_bubble_pos) bubblePos = validPos(changes.sp_bubble_pos.newValue);
    renderOverlay(true);
  });

  // ---- bridge with the page hook (MAIN world) and the Spool web app ----
  const isAppOrigin = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === 'file:';

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || typeof event.data !== 'object') return;
    const data = event.data;
    if (data.source === 'STREAMPULSE_PAGE_HOOK' && data.type === 'MEDIA_URL') {
      report(data.url, { contentType: data.contentType });
    } else if (data.source === 'STREAMPULSE_APP' && isAppOrigin) {
      // Only the Spool web app running on this computer may hand downloads to the
      // extension; ordinary websites can't use this to start downloads on their own.
      const reply = (payload) => window.postMessage({ source: 'STREAMPULSE_EXT', requestId: data.requestId, ...payload }, '*');
      if (data.type === 'PING') {
        reply({ type: 'PONG', version: ext.runtime.getManifest().version });
        startAppFeed();
      } else if (data.type === 'START_DOWNLOAD' && data.stream && /^https?:/i.test(data.stream.url || '')) {
        const s = data.stream;
        const stream = {
          url: String(s.url),
          title: typeof s.title === 'string' ? s.title : '',
          format: typeof s.format === 'string' ? s.format : undefined,
          pageUrl: typeof s.pageUrl === 'string' ? s.pageUrl : '',
          size: Number(s.size) || 0,
        };
        safeSendMessage(
          {
            type: 'START_DOWNLOAD',
            stream,
            mode: data.mode === 'audio' ? 'audio' : 'video',
            tabId: Number.isInteger(data.tabId) ? data.tabId : -1,
          },
          (res) => reply({ type: 'STARTED', ok: Boolean(res && res.started), jobId: res && res.jobId })
        );
      } else if (data.type === 'CANCEL_JOB' && data.jobId) {
        safeSendMessage({ type: 'CANCEL_JOB', jobId: String(data.jobId) }, () => pushJobsToApp());
      } else if (data.type === 'REMOVE_JOBS' && Array.isArray(data.jobIds)) {
        safeSendMessage({ type: 'REMOVE_JOBS', jobIds: data.jobIds.map(String) }, () => pushJobsToApp());
      } else if (data.type === 'FOCUS_TAB' && Number.isInteger(data.tabId)) {
        safeSendMessage({ type: 'FOCUS_TAB', tabId: data.tabId });
      } else if (data.type === 'RESCAN_TAB' && Number.isInteger(data.tabId)) {
        safeSendMessage({ type: 'RESCAN_TAB', tabId: data.tabId }, () => setTimeout(pushJobsToApp, 800));
      } else if (data.type === 'SHOW_JOB' && data.jobId) {
        safeSendMessage({ type: 'SHOW_JOB', jobId: String(data.jobId) });
      }
    }
  });

  // The app's download list mirrors the extension's real downloads, refreshed every second.
  let appFeedTimer = null;
  function pushJobsToApp() {
    safeSendMessage({ type: 'GET_JOBS' }, (res) => {
      if (res && Array.isArray(res.jobs)) window.postMessage({ source: 'STREAMPULSE_EXT', type: 'JOBS', jobs: res.jobs }, '*');
    });
    safeSendMessage({ type: 'GET_TABS_MEDIA' }, (res) => {
      if (res && Array.isArray(res.tabs)) window.postMessage({ source: 'STREAMPULSE_EXT', type: 'TABS', tabs: res.tabs }, '*');
    });
  }
  function startAppFeed() {
    if (appFeedTimer) return;
    pushJobsToApp();
    appFeedTimer = setInterval(() => {
      if (!alive()) return clearInterval(appFeedTimer);
      pushJobsToApp();
    }, 1000);
  }

  function showFlash(text, ms) {
    flash = text;
    renderOverlay(true);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flash = '';
      renderOverlay(true);
    }, ms);
  }

  // Alt + click on a link: the browser keeps that download instead of Spool.
  document.addEventListener(
    'click',
    (e) => {
      if (e.altKey && e.target && e.target.closest && e.target.closest('a[href]')) safeSendMessage({ type: 'SKIP_NEXT_CATCH' });
    },
    true
  );

  // A picture for the page's video: the player's poster, or the page's share image.
  function pageThumb(video) {
    try {
      if (video && video.poster && /^https?:/i.test(video.poster)) return new URL(video.poster, location.href).href;
      const meta = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
      const v = meta && meta.getAttribute('content');
      return v ? new URL(v, location.href).href : '';
    } catch {
      return '';
    }
  }

  // ---- scanning ----
  function scanResourceEntries() {
    try {
      const mediaRe = /\.(mp4|webm|m4v|mov|mkv|m3u8|mpd|mp3|m4a|ogg|opus|flac|wav)(\?|$)/i;
      for (const entry of performance.getEntriesByType('resource')) {
        if (entry && entry.name && mediaRe.test(entry.name)) report(entry.name);
      }
    } catch {
      // ignore
    }
  }

  function scanMediaElements() {
    let bestVideo = null;
    let bestArea = 0;
    document.querySelectorAll('video, audio').forEach((el) => {
      if (el.tagName === 'VIDEO') {
        const rect = el.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (rect.width >= 160 && rect.height >= 90 && area > bestArea) {
          bestArea = area;
          bestVideo = el;
        }
      }
      const resolution = el.videoWidth && el.videoHeight ? `${el.videoWidth}x${el.videoHeight}` : '';
      report(el.currentSrc, { resolution });
      report(el.getAttribute('src') ? el.src : '', { resolution });
      el.querySelectorAll('source').forEach((s) => report(s.src, { resolution }));
    });
    activeVideo = bestVideo;
    scanResourceEntries();
    renderOverlay(false);
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanMediaElements();
    }, 700);
  }

  // ---- floating panel ----
  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return 'Stream';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const PANEL_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
    svg { display: block; flex: none; }
    .mark { display: inline-flex; padding: 0 6px 0 7px; }
    .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    /* on the left half of the screen everything opens to the right, low down it opens upwards */
    .wrap.left { align-items: flex-start; }
    .wrap.up { flex-direction: column-reverse; }
    #pill-area { display: flex; flex-direction: column; align-items: inherit; gap: 4px; }
    .wrap.up #pill-area { flex-direction: column-reverse; }
    /* only the visible parts take clicks; the empty frame around them lets clicks reach the page */
    .pill, .menu, .job, .flash, .bubble { pointer-events: auto; }
    /* the logo: the whole bubble when collapsed, the bar's handle when open */
    .bubble {
      position: relative; width: 36px; height: 36px; border-radius: 50%; border: 0; padding: 0;
      background: #111; outline: 1px solid #2a2a2a; display: grid; place-items: center;
      cursor: grab; touch-action: none; flex: none;
    }
    .bubble:hover { background: #1c1c1c; }
    .bubble.drag { cursor: grabbing; }
    .pill .bubble { width: 30px; height: 30px; outline: 0; background: transparent; }
    .pill .bubble:hover { background: #222; }
    .ring { position: absolute; inset: -3px; border-radius: 50%; pointer-events: none;
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px)); }
    .count { position: absolute; right: -4px; top: -4px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px;
      background: #fff; color: #000; font-size: 11px; font-weight: 700; line-height: 17px; text-align: center; }
    .pill {
      display: inline-flex; align-items: center; gap: 2px; padding: 3px;
      background: #111; color: #fff; border-radius: 999px; outline: 1px solid #2a2a2a;
      font-size: 13px; font-weight: 500;
    }
    button { font: inherit; }
    .btn {
      height: 30px; border: 0; background: transparent; color: inherit; cursor: pointer;
      border-radius: 999px; padding: 0 12px; display: inline-flex; align-items: center; gap: 7px;
      font-size: 13px; font-weight: 500; line-height: 1;
    }
    .mini .btn { padding: 0 9px; }
    /* on the right side the logo sits at the bar's right end, so it stays put when the bar opens */
    .wrap:not(.left) .pill { flex-direction: row-reverse; }
    .btn:hover { background: #222; }
    .btn.main { background: #fff; color: #000; font-weight: 600; }
    .btn.main:hover { background: #e6e6e6; }
    .sep { display: none; }
    .close { padding: 0 10px; color: #b4b4b4; }
    .flash {
      background: #111; color: #fff; outline: 1px solid #2a2a2a;
      border-radius: 12px; padding: 9px 12px; font-size: 12px; max-width: 330px;
    }
    .menu {
      width: 340px; max-height: 300px; overflow-y: auto;
      background: #161616; color: #fff; outline: 1px solid #2a2a2a;
      border-radius: 14px; box-shadow: 0 12px 28px rgba(0,0,0,0.5); /* taste-skill-ignore: the menu floats over the video */
      padding: 6px; font-size: 12px;
    }
    .item { padding: 8px 10px; border-radius: 9px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .item:hover { background: #222; }
    .info { min-width: 0; flex: 1; }
    .meta { color: #949494; font-size: 11px; white-space: nowrap; margin-top: 2px; }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .acts { display: flex; gap: 4px; flex-shrink: 0; }
    .act { height: 26px; background: #fff; color: #000; border: none; border-radius: 999px; padding: 0 11px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .act.audio { background: #2a2a2a; color: #fff; }
    .act:hover { background: #e6e6e6; } .act.audio:hover { background: #333; }
    .jobs { display: flex; flex-direction: column; gap: 6px; width: 330px; }
    .job {
      background: #111; color: #fff; outline: 1px solid #2a2a2a; border-radius: 14px;
      padding: 10px 14px; font-size: 12px;
    }
    .job-top { display: flex; align-items: center; gap: 6px; }
    .job-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .tag { font-size: 11px; font-weight: 700; color: #000; background: #fff; border-radius: 4px; padding: 1px 5px; }
    .job-btn { background: none; border: none; color: #b4b4b4; cursor: pointer; font-size: 12px; font-weight: 600; padding: 0 3px; }
    .job-btn.x { color: #949494; font-size: 14px; line-height: 1; }
    .job-btn:hover { color: #fff; }
    .bar { height: 4px; background: #2a2a2a; border-radius: 2px; margin: 8px 0 6px; overflow: hidden; }
    .fill { height: 100%; width: 0; background: #ff7a33; transition: width .3s; }
    .bar.busy .fill { width: 35% !important; animation: slide 1.2s ease-in-out infinite; }
    @keyframes slide { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
    .job.done .fill { background: #3fc07a; } .job.paused .fill { background: #6b6b6b; }
    .job.error .fill { background: #e5566f; }
    .job-meta { font-size: 12px; color: #949494; }
    .job.error .job-meta { color: #f07d90; }
    .job.done .job-meta { color: #3fc07a; }
  `;

  let pillEl = null;
  let jobsEl = null;
  let tabJobs = [];
  const dismissedJobs = new Set();
  const finishedSeen = new Map(); // job id -> when we first saw it finished

  function ensureOverlay() {
    if (hostEl && hostEl.isConnected) return;
    if (!document.documentElement) return;
    hostEl = document.createElement('div');
    hostEl.id = '__streampulse_video_panel_host';
    hostEl.style.cssText = 'position:fixed;z-index:2147483646;top:16px;right:16px;display:none;pointer-events:none;';
    shadowRoot = hostEl.attachShadow({ mode: 'closed' });
    shadowRoot.innerHTML = `<style>${PANEL_CSS}</style><div class="wrap"><div id="pill-area"></div><div class="jobs" id="jobs"></div></div>`;
    pillEl = shadowRoot.getElementById('pill-area');
    jobsEl = shadowRoot.getElementById('jobs');
    (document.body || document.documentElement).appendChild(hostEl);
    lastRenderKey = '';
  }

  function positionOverlay() {
    if (!hostEl || dragging) return;
    const wrap = shadowRoot && shadowRoot.querySelector('.wrap');
    if (bubblePos) {
      // where it was dragged to, kept inside the window
      const top = Math.min(Math.max(8, bubblePos.top), Math.max(8, window.innerHeight - 44));
      const dx = Math.min(Math.max(8, bubblePos.dx), Math.max(8, window.innerWidth - 44));
      hostEl.style.top = `${top}px`;
      hostEl.style.left = bubblePos.side === 'left' ? `${dx}px` : '';
      hostEl.style.right = bubblePos.side === 'right' ? `${dx}px` : '';
      if (wrap) {
        wrap.classList.toggle('left', bubblePos.side === 'left');
        wrap.classList.toggle('up', top > window.innerHeight * 0.55);
      }
      return;
    }
    if (wrap) wrap.classList.remove('left', 'up');
    hostEl.style.left = '';
    let top = 16;
    let right = 16;
    if (activeVideo && activeVideo.isConnected) {
      const rect = activeVideo.getBoundingClientRect();
      if (rect.width >= 120 && rect.height >= 80 && rect.bottom > 40 && rect.top < window.innerHeight - 40) {
        top = Math.min(window.innerHeight - 50, Math.max(8, rect.top + 8));
        right = Math.max(8, window.innerWidth - rect.right + 8);
      }
    }
    hostEl.style.top = `${top}px`;
    hostEl.style.right = `${right}px`;
  }

  function startDownload(stream, mode = 'video') {
    if (!stream) return;
    safeSendMessage({ type: 'START_DOWNLOAD', stream, mode }, (res) => {
      if (res && res.started) return; // its progress card appears on its own
      flash = 'Could not start the download. Reload the page and try again.';
      renderOverlay(true);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        flash = '';
        renderOverlay(true);
      }, 4000);
    });
  }

  function visibleJobs() {
    const now = Date.now();
    return tabJobs.filter((j) => {
      if (dismissedJobs.has(j.id)) return false;
      if (['starting', 'downloading', 'saving', 'pending', 'paused', 'scheduled', 'queued'].includes(j.status)) return true;
      if (!finishedSeen.has(j.id)) finishedSeen.set(j.id, now);
      // Finished cards stay for 20 s, errors until closed.
      return j.status === 'error' || now - finishedSeen.get(j.id) < 20000;
    });
  }

  function jobLine(j) {
    if (j.status === 'pending') return 'Waiting for you in Spool: choose the quality and press Start';
    if (j.status === 'queued') return 'Waiting its turn in Spool';
    if (j.status === 'paused') return j.size ? `Paused at ${formatSize(j.downloaded)} of ${formatSize(j.size)}` : 'Paused';
    if (j.status === 'scheduled') return j.startAt ? `Starts ${new Date(j.startAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Scheduled';
    if (j.status === 'error') return j.error || 'Download failed';
    if (j.status === 'cancelled') return 'Cancelled';
    if (j.status === 'done') {
      const files = j.files.length > 1 ? ` • ${j.files.length} files` : '';
      return `Saved ${formatSize(j.downloaded)}${files} to Downloads\\Spool`;
    }
    if (j.detail) return j.detail;
    if (j.size) return `${j.phase || 'Downloading'} • ${formatSize(j.downloaded)} of ${formatSize(j.size)}`;
    if (j.downloaded) return `${j.phase || 'Downloading'} • ${formatSize(j.downloaded)}`;
    return j.phase || 'Starting…';
  }

  // Updates the cards in place (no rebuilding), so their buttons stay clickable mid-download.
  function renderJobs() {
    if (!jobsEl) return;
    const jobs = visibleJobs();
    const keep = new Set(jobs.map((j) => j.id));
    for (const row of Array.from(jobsEl.children)) {
      if (!keep.has(row.dataset.id)) row.remove();
    }
    for (const j of jobs) {
      let row = jobsEl.querySelector(`[data-id="${CSS.escape(j.id)}"]`);
      if (!row) {
        row = document.createElement('div');
        row.className = 'job';
        row.dataset.id = j.id;
        row.innerHTML = `<div class="job-top"><span class="tag" hidden>AUDIO</span><span class="job-name"></span>
          <button class="job-btn act-open">Open</button><button class="job-btn act-pause">Pause</button><button class="job-btn act-resume">Resume</button><button class="job-btn act-cancel">Cancel</button><button class="job-btn act-show">Show</button>
          <button class="job-btn x act-close" title="Close" aria-label="Close"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>
          <div class="bar"><div class="fill"></div></div><div class="job-meta"></div>`;
        row.querySelector('.act-cancel').addEventListener('click', () => safeSendMessage({ type: 'CANCEL_JOB', jobId: j.id }));
        row.querySelector('.act-pause').addEventListener('click', () => safeSendMessage({ type: 'PAUSE_JOB', jobId: j.id }));
        row.querySelector('.act-resume').addEventListener('click', () => safeSendMessage({ type: 'RESUME_JOB', jobId: j.id }));
        row.querySelector('.act-open').addEventListener('click', () => safeSendMessage({ type: 'OPEN_JOB', jobId: j.id }));
        row.querySelector('.act-show').addEventListener('click', () => safeSendMessage({ type: 'SHOW_JOB', jobId: j.id }));
        row.querySelector('.act-close').addEventListener('click', () => {
          dismissedJobs.add(j.id);
          renderOverlay(true);
        });
        jobsEl.appendChild(row);
      }
      const running = j.status === 'starting' || j.status === 'downloading' || j.status === 'saving';
      row.className = `job ${j.status}`;
      row.querySelector('.tag').hidden = j.mode !== 'audio';
      row.querySelector('.job-name').textContent = j.title || 'Video';
      const app = j.engine === 'app';
      // A download still waiting for Start can be called off from here too.
      row.querySelector('.act-cancel').hidden = !((running && !app) || (app && j.status === 'pending'));
      row.querySelector('.act-pause').hidden = !(running && app);
      row.querySelector('.act-resume').hidden = !(app && j.status === 'paused');
      row.querySelector('.act-open').hidden = !(app && (j.status === 'pending' || j.status === 'scheduled'));
      row.querySelector('.act-show').hidden = j.status !== 'done';
      row.querySelector('.act-close').hidden = false;
      const busy = running && !(j.fraction > 0);
      row.querySelector('.bar').classList.toggle('busy', busy);
      row.querySelector('.fill').style.width = busy ? '' : `${Math.round((j.status === 'error' ? 1 : j.fraction || 0) * 100)}%`;
      row.querySelector('.job-meta').textContent = jobLine(j);
    }
  }

  // Click the logo to open or close the bar; drag it to move the bubble (the spot is remembered).
  function wireBubble(el) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = hostEl.getBoundingClientRect();
      dragging = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false, id: e.pointerId };
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!dragging || dragging.id !== e.pointerId) return;
      const dx = e.clientX - dragging.x;
      const dy = e.clientY - dragging.y;
      if (!dragging.moved && Math.hypot(dx, dy) < 5) return;
      dragging.moved = true;
      el.classList.add('drag');
      const w = hostEl.offsetWidth;
      hostEl.style.right = '';
      hostEl.style.left = `${Math.min(Math.max(0, dragging.left + dx), window.innerWidth - Math.min(w, 44))}px`;
      hostEl.style.top = `${Math.min(Math.max(0, dragging.top + dy), window.innerHeight - 40)}px`;
    });
    const end = (e) => {
      if (!dragging || dragging.id !== e.pointerId) return;
      const moved = dragging.moved;
      dragging = null;
      el.classList.remove('drag');
      if (!moved) {
        bubbleOpen = !bubbleOpen;
        if (!bubbleOpen) dropdownOpen = false;
        renderOverlay(true);
        return;
      }
      // Remember the spot from the nearer side, so the bar opens towards the middle.
      const r = el.getBoundingClientRect();
      const left = r.left + r.width / 2 < window.innerWidth / 2;
      bubblePos = { side: left ? 'left' : 'right', dx: Math.round(left ? r.left : window.innerWidth - r.right), top: Math.round(r.top) };
      try {
        ext.storage.local.set({ sp_bubble_pos: bubblePos });
      } catch {
        // the extension was reloaded: keep it for this page only
      }
      renderOverlay(true);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  // The logo, with the number of videos found, and a ring for a download from this page.
  function bubbleHtml(count, inBar) {
    const running = tabJobs.filter((j) => ['starting', 'downloading', 'saving'].includes(j.status));
    const frac = running.length ? running.reduce((n, j) => n + (j.fraction || 0), 0) / running.length : 0;
    const ring = running.length ? `<span class="ring" style="background: conic-gradient(#ff7a33 ${Math.max(4, Math.round(frac * 100))}%, #2a2a2a 0)"></span>` : '';
    const tip = inBar ? 'Spool: click to close, drag to move' : `Spool${count ? `: ${count} video${count === 1 ? '' : 's'} found` : ''}. Click to open, drag to move`;
    const size = inBar ? 16 : 20;
    return `<button class="bubble" id="sp-bubble" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" aria-expanded="${inBar}">
      ${ring}<svg width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3.5" fill="#ff7a33"/><rect x="3" y="2.5" width="9" height="2" rx="1" fill="#000"/><rect x="3" y="11.5" width="9" height="2" rx="1" fill="#000"/><rect x="4.5" y="4" width="6" height="8" fill="#000"/><path d="M4.5 8H10.5" stroke="#ff7a33" stroke-width="1"/><path d="M10.5 6.5C12.5 6.5 13 9 13.2 13.5" fill="none" stroke="#000" stroke-width="1.1" stroke-linecap="round"/></svg>
      ${!inBar && count ? `<span class="count">${count}</span>` : ''}
    </button>`;
  }

  // Only rebuilds the button row when something it shows changed, so clicks are never lost to a
  // re-render in the middle of a click.
  function renderOverlay(force) {
    if (!isTop) return;
    if (dragging) return;
    const pillVisible = panelSettings.enabled && !panelSettings.dismissed && detectedStreams.length > 0;
    const jobsVisible = visibleJobs().length > 0;
    if (!pillVisible && !jobsVisible && !flash) {
      if (hostEl) hostEl.style.display = 'none';
      return;
    }
    ensureOverlay();
    if (!hostEl) return;
    hostEl.style.display = 'block';
    positionOverlay();
    // collapsed, the download cards wait behind the logo (its ring shows their progress)
    jobsEl.style.display = bubbleOpen ? '' : 'none';
    renderJobs();

    const running = tabJobs.filter((j) => ['starting', 'downloading', 'saving'].includes(j.status));
    const key = JSON.stringify([
      pillVisible,
      detectedStreams.map((s) => [s.url, s.size, s.resolution, s.label]),
      panelSettings.panelMode,
      dropdownOpen,
      flash,
      bubbleOpen,
      jobsVisible,
      running.length ? Math.round((running.reduce((n, j) => n + (j.fraction || 0), 0) / running.length) * 50) : -1,
    ]);
    if (key === lastRenderKey && !(force && !pillEl.firstChild)) return;
    lastRenderKey = key;

    const list = detectedStreams;
    const isMini = panelSettings.panelMode === 'mini';
    const showBar = pillVisible && bubbleOpen;
    const showLogo = (pillVisible || jobsVisible) && !showBar;
    pillEl.innerHTML = `
      ${showLogo ? bubbleHtml(pillVisible ? list.length : 0, false) : ''}
      ${
        showBar
          ? `<div class="pill ${isMini ? 'mini' : ''}">
          ${bubbleHtml(list.length, true)}
          <button class="btn main" id="sp-dl-main" title="Download the best video found on this page">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v7M3 6l3 3 3-3M2 10.5h8" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>${isMini ? '' : '<span>Download</span>'}
          </button>
          <div class="sep"></div>
          <button class="btn" id="sp-dl-audio" title="Download only the sound of this video">
            ${isMini ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-label="Audio"><path d="M6 11.5V3.8l6.5-1.3v7.5M6 11.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0zM12.5 10a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z"/></svg>' : '<span>Audio</span>'}
          </button>
          <div class="sep"></div>
          <button class="btn" id="sp-toggle-list" title="Choose which video to download">
            <span>${list.length}</span><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5l4 4 4-4"/></svg>
          </button>
          <div class="sep"></div>
          <button class="btn close" id="sp-close" title="Hide on this page" aria-label="Hide on this page"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
        </div>`
          : ''
      }
      ${flash ? `<div class="flash">${escapeHtml(flash)}</div>` : ''}
      ${
        showBar && dropdownOpen
          ? `<div class="menu">${list
              .map(
                (s, idx) => `
              <div class="item" title="${escapeHtml(s.url)}">
                <div class="info">
                  <div class="title">${escapeHtml(s.label || 'Video')}</div>
                  <div class="meta">${s.format === 'YOUTUBE' ? 'YouTube &bull; best quality' : s.site ? `${escapeHtml(s.site)} &bull; best quality` : `${escapeHtml(s.format || 'MP4')}${s.resolution ? ' &bull; ' + escapeHtml(s.resolution) : ''} &bull; ${formatSize(s.size)}`}</div>
                </div>
                <div class="acts">
                  <button class="act" data-idx="${idx}" data-mode="video">${AUDIO_FORMATS.has(s.format) ? 'Save' : 'Video'}</button>
                  ${AUDIO_FORMATS.has(s.format) ? '' : `<button class="act audio" data-idx="${idx}" data-mode="audio">Audio</button>`}
                </div>
              </div>`
              )
              .join('')}</div>`
          : ''
      }`;

    const bubbleEl = pillEl.querySelector('#sp-bubble');
    if (bubbleEl) wireBubble(bubbleEl);
    if (!showBar) return;
    pillEl.querySelector('#sp-dl-main').addEventListener('click', () => startDownload(list[0]));
    pillEl.querySelector('#sp-dl-audio').addEventListener('click', () => startDownload(list[0], 'audio'));
    pillEl.querySelector('#sp-toggle-list').addEventListener('click', () => {
      dropdownOpen = !dropdownOpen;
      renderOverlay(true);
    });
    pillEl.querySelector('#sp-close').addEventListener('click', () => {
      panelSettings.dismissed = true;
      bubbleOpen = false;
      // × on the bar puts away the download cards under it too.
      for (const j of tabJobs) dismissedJobs.add(j.id);
      renderOverlay(true);
    });
    pillEl.querySelectorAll('.act').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = list[Number(btn.getAttribute('data-idx'))];
        dropdownOpen = false;
        renderOverlay(true);
        startDownload(chosen, btn.getAttribute('data-mode'));
      });
    });
  }

  // Finished cards fade out on their own.
  setInterval(() => {
    if (isTop && tabJobs.length) renderOverlay(false);
  }, 2000);

  ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'CAUGHT' && isTop) {
      showFlash(`Spool took ${msg.name || 'this download'}${msg.size ? ` (${formatSize(msg.size)})` : ''}${msg.pending ? '. Choose where to save it in its window.' : '.'}`, 6000);
    } else if (msg.type === 'HANDBACK' && isTop) {
      showFlash(`Spool couldn't take ${msg.name || 'this download'}, so the browser is downloading it.`, 6000);
    } else if (msg.type === 'BROWSER_SAVED' && isTop) {
      showFlash(`The browser took ${msg.name || 'this download'} itself, before Spool could.`, 6000);
    } else if (msg.type === 'TAB_JOBS') {
      tabJobs = Array.isArray(msg.jobs) ? msg.jobs : [];
      renderOverlay(false);
    } else if (msg.type === 'TAB_STREAMS_UPDATED') {
      detectedStreams = Array.isArray(msg.streams) ? msg.streams : [];
      renderOverlay(false);
    } else if (msg.type === 'COLLECT_LINKS' && isTop) {
      // "Grab links with Spool": the files this page links to or shows (see links.js).
      try {
        sendResponse({ ok: true, url: location.href, title: document.title, items: self.spoolCollectLinks(document, location.href) });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
      }
    } else if (msg.type === 'GRAB_FLASH' && isTop) {
      showFlash(msg.text || '', 6000);
    } else if (msg.type === 'SCAN_NOW') {
      panelSettings.dismissed = false;
      reported.clear();
      scanMediaElements();
      renderOverlay(true);
      sendResponse({ ok: true });
    } else if (msg.type === 'PAGE_ART' && isTop) {
      let preview = '';
      try {
        preview = pageThumb(null);
      } catch {
        // a page without a share picture simply has no preview
      }
      sendResponse({ preview });
    }
  });

  // ---- YouTube: tell the extension which video this page shows (the helper downloads it) ----
  const isYouTubeHost = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i.test(location.hostname);
  let lastYouTubeKey = null;

  function currentYouTubeId() {
    try {
      const u = new URL(location.href);
      if (/youtu\.be$/i.test(u.hostname)) return (u.pathname.match(/^\/([\w-]{11})/) || [])[1] || '';
      if (u.pathname === '/watch') return u.searchParams.get('v') || '';
      return (u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/) || [])[1] || '';
    } catch {
      return '';
    }
  }

  function checkYouTube() {
    const id = currentYouTubeId();
    if (!id && !isTop) return; // an embedded frame without a video
    const url = id ? `https://www.youtube.com/watch?v=${id}` : '';
    const title = id
      ? document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/i, '').trim()
      : '';
    const key = `${url}|${title}`;
    if (key === lastYouTubeKey) return;
    lastYouTubeKey = key;
    // On youtube.com itself the page shows one video at a time, so it replaces the last one.
    const thumbnail = id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '';
    safeSendMessage({ type: 'REPORT_PAGE_VIDEO', url, title, replace: isTop, thumbnail });
  }

  // ---- Instagram: the post, reel or story being watched goes to Spool as its page link ----
  // Instagram's player loads picture and sound separately, in byte slices, so nothing the
  // network shows is a whole video. yt-dlp downloads it from the page link instead, joining
  // picture and sound, and with the person's Instagram login (stories need it).
  const isInstagramHost = /(^|\.)instagram\.com$/i.test(location.hostname);
  let lastInstagramKey = null;

  /** The canonical link of a post, reel or story, or '' when the address is none of those. */
  function instagramUrl(href) {
    try {
      const u = new URL(href, location.href);
      if (!/(^|\.)instagram\.com$/i.test(u.hostname)) return '';
      const story = u.pathname.match(/^\/stories\/([^/]+)\/(\d+)/);
      if (story) return `https://www.instagram.com/stories/${story[1]}/${story[2]}/`;
      const post = u.pathname.match(/^\/(?:[^/]+\/)?(p|tv|reels?)\/([\w-]+)/);
      if (post && post[2] !== 'audio') return `https://www.instagram.com/${post[1] === 'reels' ? 'reel' : post[1]}/${post[2]}/`;
    } catch {
      // not an address
    }
    return '';
  }

  function instagramTitle(url) {
    const t = document.title.replace(/\s*[•·|]\s*Instagram\s*$/i, '').trim();
    if (t && !/^instagram$/i.test(t)) return t;
    return url.includes('/stories/') ? 'Instagram story' : 'Instagram video';
  }

  function reportInstagram(url, replace) {
    safeSendMessage({ type: 'REPORT_PAGE_VIDEO', url, title: instagramTitle(url), replace, format: 'PAGE', site: 'Instagram' });
  }

  // Stories: yt-dlp can't download them at the moment (Instagram's stories API it relies on
  // answers with an error), so the story's own file is listed instead. instagram-hook.js, running
  // in the page, passes on the media items Instagram's app receives; a story's address ends with
  // its media id, which picks the item.
  const instagramMedia = new Map(); // media id -> { url, width, height, username }

  window.addEventListener('message', (event) => {
    if (!isInstagramHost || self.SPOOL_STORE_BUILD) return;
    if (event.source !== window || !event.data || event.data.source !== 'SPOOL_INSTAGRAM_HOOK' || event.data.type !== 'MEDIA') return;
    for (const m of Array.isArray(event.data.items) ? event.data.items : []) {
      if (m && typeof m.id === 'string' && /^\d+$/.test(m.id) && typeof m.url === 'string' && /^https:/i.test(m.url)) {
        instagramMedia.set(m.id, m);
      }
    }
    lastInstagramKey = null; // look again: the story on screen may have just arrived
    checkInstagram();
  });

  function storyId(url) {
    return (url.match(/\/stories\/[^/]+\/(\d+)\//) || [])[1] || '';
  }

  // A post, reel or story page: listed once it shows a video (photo posts have none).
  function checkInstagram() {
    const url = instagramUrl(location.href);
    const hasVideo = Boolean(url && document.querySelector('video'));
    const id = storyId(url);
    const file = id ? instagramMedia.get(id) : null;
    const key = `${url}|${hasVideo}|${file ? file.url : ''}`;
    if (key === lastInstagramKey) return;
    lastInstagramKey = key;
    if (file) {
      // The story's whole file (picture and sound), downloaded like any other file.
      safeSendMessage({
        type: 'REPORT_PAGE_VIDEO',
        url: file.url,
        pageUrl: url,
        title: file.username ? `Story by ${file.username}` : 'Instagram story',
        resolution: file.width && file.height ? `${file.width}×${file.height}` : '',
        replace: true,
        format: 'MP4',
        site: 'Instagram',
      });
    } else if (url && hasVideo) {
      reportInstagram(url, true);
    }
  }

  // The feed: a video that starts playing is listed by its post's own link, found in the post
  // (the <article>) that holds it.
  function onInstagramPlay(e) {
    const video = e.target;
    if (!(video instanceof HTMLVideoElement) || instagramUrl(location.href)) return;
    for (let el = video.parentElement; el && el !== document.body; el = el.parentElement) {
      for (const a of el.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
        const url = instagramUrl(a.getAttribute('href'));
        if (url) {
          reportInstagram(url, false);
          return;
        }
      }
      if (el.tagName === 'ARTICLE') return;
    }
  }

  // ---- Facebook, TikTok, X, Twitch, Dailymotion, Vimeo, SoundCloud, Bandcamp (sites.js) ----
  // The video on screen goes to Spool as its page link, like Instagram's: yt-dlp downloads it
  // whole, picture and sound together, at the best quality.
  const videoSites = self.spoolVideoSites;
  const videoSite = videoSites && !self.SPOOL_STORE_BUILD ? videoSites.siteFor(location.hostname) : null;
  let lastSiteKey = null;

  function reportSiteVideo(hit, replace) {
    const fromPage = replace ? hit.site.title(document.title) : '';
    const title = fromPage && fromPage.toLowerCase() !== hit.site.name.toLowerCase() ? fromPage : `${hit.site.name} ${hit.site.needsVideo ? 'video' : 'track'}`;
    safeSendMessage({ type: 'REPORT_PAGE_VIDEO', url: hit.url, title, replace, format: 'PAGE', site: hit.site.name });
  }

  // A video's own page: listed once it shows the video (a post may have none).
  function checkVideoSite() {
    const hit = videoSites.pageLink(location.href);
    const ready = Boolean(hit && (!hit.site.needsVideo || document.querySelector('video')));
    // The address is in the key too: an in-page address change can clear the tab's list, so
    // the video is told again.
    const key = ready ? `${hit.url}|${document.title}|${location.href}` : '';
    if (key === lastSiteKey) return;
    lastSiteKey = key;
    if (ready) reportSiteVideo(hit, true);
  }

  // A feed: a video that starts playing is listed by its post's own link.
  function onSiteVideoPlay(e) {
    const media = e.target;
    if (!(media instanceof HTMLMediaElement) || !videoSite.feed) return;
    const here = videoSites.pageLink(location.href);
    for (let el = media.parentElement, depth = 0; el && el !== document.body && depth < 30; el = el.parentElement, depth++) {
      for (const a of el.querySelectorAll(videoSite.feed)) {
        const hit = videoSites.pageLink(a.getAttribute('href'), location.href);
        if (hit) {
          if (!here || hit.url !== here.url) reportSiteVideo(hit, false);
          return;
        }
      }
      if (el.tagName === 'ARTICLE' || el.getAttribute('role') === 'article') return;
    }
  }

  let initialized = false;
  function init() {
    if (initialized) return;
    initialized = true;
    scanMediaElements();
    if (isYouTubeHost && !self.SPOOL_STORE_BUILD) {
      checkYouTube();
      setInterval(checkYouTube, 1000);
      document.addEventListener('yt-navigate-finish', checkYouTube);
    }
    if (isInstagramHost && isTop && !self.SPOOL_STORE_BUILD) {
      checkInstagram();
      setInterval(checkInstagram, 1000); // Instagram changes pages without reloading
      document.addEventListener('play', onInstagramPlay, true);
    }
    if (videoSite && isTop) {
      checkVideoSite();
      setInterval(checkVideoSite, 1000); // these sites change pages without reloading
      document.addEventListener('play', onSiteVideoPlay, true);
    }

    new MutationObserver(scheduleScan).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
    document.addEventListener('play', scheduleScan, true);
    document.addEventListener('loadedmetadata', scheduleScan, true);
    let ticking = false;
    const onMove = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        positionOverlay();
      });
    };
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', onMove, { passive: true });

    if (isTop) {
      safeSendMessage({ type: 'GET_TAB_STREAMS' }, (res) => {
        if (res && Array.isArray(res.streams)) {
          detectedStreams = res.streams;
          renderOverlay(true);
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
