// Spool offscreen engine: downloads HLS / DASH streams segment by segment,
// decrypts AES-128 HLS, and hands finished files back to the service worker as blob URLs.
// It reports back with messages instead of one long-lived sendMessage response, so the
// service worker can be stopped and woken up again while a long download runs.

const controllers = new Map();
const blobUrls = new Map();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;

  if (msg.type === 'PING') {
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'START_JOB') {
    sendResponse({ ok: true });
    void runJob(msg.job);
    return;
  }
  if (msg.type === 'CANCEL_JOB') {
    controllers.get(msg.jobId)?.abort();
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'REVOKE') {
    const url = msg.blobUrl;
    if (url && blobUrls.has(url)) {
      URL.revokeObjectURL(url);
      blobUrls.delete(url);
    }
    sendResponse({ ok: true });
  }
});

function report(type, payload) {
  chrome.runtime.sendMessage({ target: 'background', type, ...payload }).catch(() => {});
}

async function runJob(job) {
  const controller = new AbortController();
  controllers.set(job.id, controller);
  const progress = makeProgress(job.id);
  try {
    let tracks;
    if (job.format === 'FILE') {
      tracks = await downloadFile(job, controller.signal, progress);
    } else if (job.format === 'DASH') {
      tracks = await downloadDash(job, controller.signal, progress);
    } else {
      tracks = await downloadHls(job, controller.signal, progress);
    }
    const outputs = await finalize(job, tracks, controller.signal, progress);
    progress.flush();
    for (const out of outputs) {
      const blobUrl = URL.createObjectURL(out.blob);
      blobUrls.set(blobUrl, true);
      report('JOB_OUTPUT', {
        jobId: job.id,
        blobUrl,
        suffix: out.suffix,
        ext: out.ext,
        size: out.blob.size,
        last: out === outputs[outputs.length - 1],
        note: out.note || '',
      });
    }
  } catch (err) {
    const aborted = controller.signal.aborted;
    report('JOB_ERROR', {
      jobId: job.id,
      error: aborted ? 'Cancelled' : err && err.message ? err.message : String(err),
      cancelled: aborted,
    });
  } finally {
    controllers.delete(job.id);
  }
}

function makeProgress(jobId) {
  let done = 0;
  let total = 0;
  let bytes = 0;
  let phase = 'Starting';
  let last = 0;
  const send = () => {
    last = Date.now();
    report('JOB_PROGRESS', { jobId, done, total, bytes, phase });
  };
  return {
    setPhase(p, t) {
      phase = p;
      total = t;
      done = 0;
      send();
    },
    tick(n) {
      done += 1;
      bytes += n;
      if (Date.now() - last > 400) send();
    },
    set(d, t, b) {
      done = d;
      total = t;
      if (b != null) bytes = b;
      if (Date.now() - last > 400) send();
    },
    flush: send,
  };
}

// ---------- networking ----------

async function fetchBytes(url, signal, byterange) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal.aborted) throw new Error('Cancelled');
    try {
      const headers = {};
      if (byterange) {
        headers.Range = `bytes=${byterange.offset}-${byterange.offset + byterange.length - 1}`;
      }
      const res = await fetch(url, { credentials: 'include', signal, headers, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${shortUrl(url)}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (signal.aborted) throw new Error('Cancelled');
      lastErr = err;
      if (err && /HTTP (401|403|404|410)/.test(err.message)) break;
      await sleep(400 * (attempt + 1));
    }
  }
  throw lastErr || new Error('Network error');
}

async function fetchText(url, signal) {
  const res = await fetch(url, { credentials: 'include', signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${shortUrl(url)}`);
  return { text: await res.text(), finalUrl: res.url || url };
}

async function runPool(items, concurrency, signal, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (signal.aborted) throw new Error('Cancelled');
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return results;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname.slice(0, 60);
  } catch {
    return String(url).slice(0, 80);
  }
}

// ---------- plain file (used when the site refuses the browser's own downloader) ----------

async function downloadFile(job, signal, progress) {
  progress.setPhase('Downloading', 0);
  const res = await fetch(job.url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(`The site refused the download (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length') || 0);
  const type = res.headers.get('content-type') || 'application/octet-stream';
  const chunks = [];
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.byteLength;
    progress.set(total ? Math.round((got / total) * 1000) : 0, total ? 1000 : 0, got);
  }
  return { video: { blob: new Blob(chunks, { type }), ext: job.ext || 'mp4' }, audio: null, combined: true };
}

// ---------- HLS ----------

function parseAttrs(line) {
  const out = {};
  const body = line.slice(line.indexOf(':') + 1);
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(body))) {
    out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2];
  }
  return out;
}

function parseMaster(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants = [];
  const media = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const a = parseAttrs(line);
      let j = i + 1;
      while (j < lines.length && (!lines[j] || lines[j].startsWith('#'))) j++;
      if (j < lines.length) {
        const [w, h] = (a.RESOLUTION || '0x0').split('x').map(Number);
        variants.push({
          uri: new URL(lines[j], base).href,
          bandwidth: Number(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || 0),
          height: h || 0,
          width: w || 0,
          audio: a.AUDIO || '',
          codecs: a.CODECS || '',
        });
      }
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrs(line);
      media.push({
        type: a.TYPE,
        groupId: a['GROUP-ID'],
        uri: a.URI ? new URL(a.URI, base).href : '',
        isDefault: a.DEFAULT === 'YES',
        name: a.NAME || '',
      });
    }
  }
  return { variants, media };
}

function parseByteRange(value, prevEnd) {
  const [len, off] = value.split('@');
  const length = Number(len);
  const offset = off != null && off !== '' ? Number(off) : prevEnd;
  return { length, offset };
}

function parseMediaPlaylist(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const segments = [];
  let key = null;
  let map = null;
  let seq = 0;
  let pendingRange = null;
  let lastRangeEnd = 0;
  let endList = false;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(line);
      const method = (a.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        key = null;
      } else if (method === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity')) {
        key = { method, uri: new URL(a.URI, base).href, iv: a.IV || null };
      } else {
        throw new Error('This stream is DRM-protected (encrypted with ' + method + '), so it cannot be saved.');
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(line);
      map = {
        uri: new URL(a.URI, base).href,
        byterange: a.BYTERANGE ? parseByteRange(a.BYTERANGE, 0) : null,
      };
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = parseByteRange(line.split(':')[1], lastRangeEnd);
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
    } else if (!line.startsWith('#')) {
      const seg = { uri: new URL(line, base).href, seq, key, map, byterange: pendingRange };
      if (pendingRange) lastRangeEnd = pendingRange.offset + pendingRange.length;
      pendingRange = null;
      segments.push(seg);
      seq++;
    }
  }
  return { segments, endList };
}

function ivFromSeq(seq) {
  const iv = new Uint8Array(16);
  const view = new DataView(iv.buffer);
  view.setUint32(12, seq >>> 0);
  view.setUint32(8, Math.floor(seq / 2 ** 32));
  return iv;
}

function hexToBytes(hex) {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

async function downloadMediaPlaylist(url, signal, progress, concurrency, phaseLabel) {
  const { text, finalUrl } = await fetchText(url, signal);
  if (!text.includes('#EXTM3U')) throw new Error('Not a valid HLS playlist');
  const { segments, endList } = parseMediaPlaylist(text, finalUrl);
  if (!segments.length) throw new Error('The playlist has no segments');

  const keyCache = new Map();
  const getKey = async (uri) => {
    if (!keyCache.has(uri)) {
      keyCache.set(
        uri,
        fetchBytes(uri, signal).then((raw) => crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt']))
      );
    }
    return keyCache.get(uri);
  };

  // Init segments (fMP4) go in front of the first segment that uses them.
  const mapCache = new Map();
  const getMap = (map) => {
    const id = map.uri + (map.byterange ? `@${map.byterange.offset}` : '');
    if (!mapCache.has(id)) mapCache.set(id, fetchBytes(map.uri, signal, map.byterange));
    return mapCache.get(id);
  };

  progress.setPhase(phaseLabel, segments.length);
  let prevMapId = null;
  const mapBefore = segments.map((s) => {
    const id = s.map ? s.map.uri + (s.map.byterange ? `@${s.map.byterange.offset}` : '') : null;
    const need = id && id !== prevMapId;
    prevMapId = id;
    return need;
  });

  const parts = await runPool(segments, concurrency, signal, async (seg, i) => {
    let data = await fetchBytes(seg.uri, signal, seg.byterange);
    if (seg.key) {
      const cryptoKey = await getKey(seg.key.uri);
      const iv = seg.key.iv ? hexToBytes(seg.key.iv) : ivFromSeq(seg.seq);
      data = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, data));
    }
    progress.tick(data.byteLength);
    if (mapBefore[i]) {
      const init = await getMap(seg.map);
      return [init, data];
    }
    return [data];
  });

  const flat = parts.flat();
  const isFmp4 = segments.some((s) => s.map);
  const firstExt = (new URL(segments[0].uri).pathname.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
  return { chunks: flat, isFmp4, live: !endList, firstExt: firstExt.toLowerCase() };
}

function isAudioOnlyCodecs(codecs) {
  return Boolean(codecs) && /mp4a|ac-3|ec-3|opus|mp3|flac/i.test(codecs) && !/avc|hvc|hev|vp0?8|vp0?9|av01|dvh/i.test(codecs);
}

async function downloadHls(job, signal, progress) {
  const concurrency = job.connections || 6;
  const audioMode = job.mode === 'audio';
  progress.setPhase('Reading playlist', 0);
  const { text, finalUrl } = await fetchText(job.url, signal);
  if (!text.includes('#EXTM3U')) throw new Error('Not a valid HLS playlist');

  let videoUrl = finalUrl;
  let audioUrl = '';
  if (text.includes('#EXT-X-STREAM-INF')) {
    const { variants, media } = parseMaster(text, finalUrl);
    if (!variants.length) throw new Error('No playable qualities in this playlist');
    variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    const avVariants = variants.filter((v) => !isAudioOnlyCodecs(v.codecs));
    const best = avVariants[0] || variants[0];
    videoUrl = best.uri;
    if (best.audio) {
      const group = media.filter((m) => m.type === 'AUDIO' && m.groupId === best.audio && m.uri);
      const pick = group.find((m) => m.isDefault) || group[0];
      if (pick) audioUrl = pick.uri;
    }
    if (audioMode && !audioUrl) {
      const audioOnly = variants.filter((v) => isAudioOnlyCodecs(v.codecs)).sort((a, b) => b.bandwidth - a.bandwidth)[0];
      if (audioOnly) audioUrl = audioOnly.uri;
    }
  }

  let note = '';
  let video = null;
  let combined = false;
  // In audio mode the picture is only fetched when the sound isn't available on its own.
  if (!audioMode || !audioUrl) {
    const v = await downloadMediaPlaylist(videoUrl, signal, progress, concurrency, 'Downloading video');
    video = {
      blob: new Blob(v.chunks, { type: v.isFmp4 ? 'video/mp4' : 'video/mp2t' }),
      ext: v.isFmp4 ? 'mp4' : 'ts',
    };
    combined = !audioUrl;
    if (v.live) note = 'Live stream: saved what was available so far.';
  }
  let audio = null;
  if (audioUrl) {
    const a = await downloadMediaPlaylist(audioUrl, signal, progress, concurrency, 'Downloading audio');
    audio = {
      blob: new Blob(a.chunks, { type: a.isFmp4 ? 'audio/mp4' : 'audio/aac' }),
      ext: a.isFmp4 ? 'm4a' : a.firstExt === 'aac' ? 'aac' : 'ts',
    };
  }
  return { video, audio, combined, note };
}

// ---------- DASH ----------

function parseDuration(iso) {
  if (!iso) return 0;
  const m = iso.match(/P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?/);
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(m[4] || 0);
}

function childrenByTag(el, tag) {
  return el ? Array.from(el.children).filter((c) => c.localName === tag) : [];
}

function firstChild(el, tag) {
  return childrenByTag(el, tag)[0] || null;
}

function resolveBase(base, el) {
  const b = firstChild(el, 'BaseURL');
  return b && b.textContent.trim() ? new URL(b.textContent.trim(), base).href : base;
}

function fillTemplate(tpl, vars) {
  return tpl.replace(/\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d+)d)?\$|\$\$/g, (whole, name, width) => {
    if (whole === '$$') return '$';
    let v = String(vars[name]);
    if (width) v = v.padStart(Number(width), '0');
    return v;
  });
}

function mergedAttr(name, ...els) {
  for (const el of els) {
    if (el && el.hasAttribute(name)) return el.getAttribute(name);
  }
  return null;
}

function hasDrm(...els) {
  return els.some((el) => el && childrenByTag(el, 'ContentProtection').length > 0);
}

function buildDashSegments(mpd, period, as, rep, baseUrl) {
  const periodDur =
    parseDuration(period.getAttribute('duration')) || parseDuration(mpd.getAttribute('mediaPresentationDuration'));
  const repId = rep.getAttribute('id') || '';
  const bandwidth = rep.getAttribute('bandwidth') || '';

  const tpls = [firstChild(rep, 'SegmentTemplate'), firstChild(as, 'SegmentTemplate'), firstChild(period, 'SegmentTemplate')].filter(Boolean);
  if (tpls.length) {
    const attr = (n) => mergedAttr(n, ...tpls);
    const timescale = Number(attr('timescale') || 1);
    const startNumber = Number(attr('startNumber') || 1);
    const media = attr('media');
    const init = attr('initialization');
    const timeline = tpls.map((t) => firstChild(t, 'SegmentTimeline')).find(Boolean);
    const urls = [];
    if (init) urls.push({ url: new URL(fillTemplate(init, { RepresentationID: repId, Bandwidth: bandwidth, Number: 0, Time: 0 }), baseUrl).href });
    if (!media) throw new Error('Unsupported DASH layout (no media template)');

    if (timeline) {
      let t = 0;
      let number = startNumber;
      const entries = childrenByTag(timeline, 'S');
      const endTime = periodDur * timescale;
      entries.forEach((s, idx) => {
        if (s.hasAttribute('t')) t = Number(s.getAttribute('t'));
        const d = Number(s.getAttribute('d'));
        let r = Number(s.getAttribute('r') || 0);
        if (r < 0) {
          const nextT = entries[idx + 1]?.hasAttribute('t') ? Number(entries[idx + 1].getAttribute('t')) : endTime;
          r = Math.max(0, Math.ceil((nextT - t) / d) - 1);
        }
        for (let k = 0; k <= r; k++) {
          urls.push({ url: new URL(fillTemplate(media, { RepresentationID: repId, Bandwidth: bandwidth, Number: number, Time: t }), baseUrl).href });
          t += d;
          number++;
        }
      });
    } else {
      const dur = Number(attr('duration') || 0);
      if (!dur || !periodDur) throw new Error('This looks like a live DASH stream, which is not supported yet');
      const count = Math.ceil((periodDur * timescale) / dur);
      for (let i = 0; i < count; i++) {
        urls.push({ url: new URL(fillTemplate(media, { RepresentationID: repId, Bandwidth: bandwidth, Number: startNumber + i, Time: i * dur }), baseUrl).href });
      }
    }
    return urls;
  }

  const list = firstChild(rep, 'SegmentList') || firstChild(as, 'SegmentList');
  if (list) {
    const urls = [];
    const init = firstChild(list, 'Initialization');
    if (init && init.getAttribute('sourceURL')) urls.push({ url: new URL(init.getAttribute('sourceURL'), baseUrl).href });
    for (const su of childrenByTag(list, 'SegmentURL')) {
      const range = su.getAttribute('mediaRange');
      let byterange = null;
      if (range) {
        const [a, b] = range.split('-').map(Number);
        byterange = { offset: a, length: b - a + 1 };
      }
      urls.push({ url: new URL(su.getAttribute('media') || '', baseUrl).href, byterange });
    }
    return urls;
  }

  // SegmentBase or plain BaseURL: the whole representation is one file.
  return [{ url: baseUrl }];
}

async function downloadDash(job, signal, progress) {
  progress.setPhase('Reading manifest', 0);
  const { text, finalUrl } = await fetchText(job.url, signal);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.documentElement;
  if (!mpd || mpd.localName !== 'MPD') throw new Error('Not a valid DASH manifest');
  if (mpd.getAttribute('type') === 'dynamic') throw new Error('Live DASH streams are not supported yet');

  const period = firstChild(mpd, 'Period');
  if (!period) throw new Error('The manifest has no content');
  const mpdBase = resolveBase(finalUrl, mpd);
  const periodBase = resolveBase(mpdBase, period);

  const pick = (kind) => {
    let best = null;
    for (const as of childrenByTag(period, 'AdaptationSet')) {
      const asType = (as.getAttribute('contentType') || as.getAttribute('mimeType') || '').toLowerCase();
      for (const rep of childrenByTag(as, 'Representation')) {
        const repType = (rep.getAttribute('mimeType') || asType).toLowerCase();
        if (!repType.includes(kind)) continue;
        const score = Number(rep.getAttribute('height') || 0) * 1e9 + Number(rep.getAttribute('bandwidth') || 0);
        if (!best || score > best.score) best = { as, rep, score };
      }
    }
    return best;
  };

  const video = pick('video');
  const audio = pick('audio');
  if (!video && !audio) throw new Error('No video or audio found in this manifest');
  if ((video && hasDrm(video.as, video.rep)) || (audio && hasDrm(audio.as, audio.rep))) {
    throw new Error('This stream is DRM-protected, so it cannot be saved.');
  }

  const fetchTrack = async (sel, label) => {
    const asBase = resolveBase(periodBase, sel.as);
    const repBase = resolveBase(asBase, sel.rep);
    const segs = buildDashSegments(mpd, period, sel.as, sel.rep, repBase);
    progress.setPhase(label, segs.length);
    return runPool(segs, job.connections || 6, signal, async (s) => {
      const data = await fetchBytes(s.url, signal, s.byterange);
      progress.tick(data.byteLength);
      return data;
    });
  };
  const isWebm = (sel) => /webm/i.test(sel.rep.getAttribute('mimeType') || sel.as.getAttribute('mimeType') || '');

  const audioMode = job.mode === 'audio';
  let videoOut = null;
  let audioOut = null;
  if (video && !(audioMode && audio)) {
    const parts = await fetchTrack(video, 'Downloading video');
    const webm = isWebm(video);
    videoOut = { blob: new Blob(parts, { type: webm ? 'video/webm' : 'video/mp4' }), ext: webm ? 'webm' : 'mp4' };
  }
  if (audio) {
    const parts = await fetchTrack(audio, 'Downloading audio');
    const webm = isWebm(audio);
    audioOut = { blob: new Blob(parts, { type: webm ? 'audio/webm' : 'audio/mp4' }), ext: webm ? 'weba' : 'm4a' };
  }
  return { video: videoOut, audio: audioOut, combined: false, note: '' };
}

// ---------- finishing: join picture + sound, convert to MP4, or pull out the audio ----------

// The in-browser ffmpeg can't hold an output much bigger than ~2 GB.
const PROCESS_LIMIT = 1800 * 1024 * 1024;

function runFfmpeg(inputs, args, outName, mime, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('mux-worker.js');
    const stop = () => {
      worker.terminate();
      reject(new Error('Cancelled'));
    };
    signal.addEventListener('abort', stop, { once: true });
    const finish = (fn, value) => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
      fn(value);
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.progress);
      else if (m.type === 'done') finish(resolve, new Blob([m.data], { type: mime }));
      else if (m.type === 'error') {
        console.warn('[Spool] ffmpeg:', m.error, m.logs);
        finish(reject, new Error(m.error));
      }
    };
    worker.onerror = (e) => finish(reject, new Error(e.message || 'The video tool failed to start'));
    worker.postMessage({
      inputs,
      args,
      outName,
      coreURL: chrome.runtime.getURL('ffmpeg/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('ffmpeg/ffmpeg-core.wasm'),
    });
  });
}

function processStep(progress, label, signal) {
  progress.setPhase(label, 1000);
  return (inputs, args, outName, mime) =>
    runFfmpeg(inputs, args, outName, mime, signal, (p) => progress.set(Math.round(p * 1000), 1000));
}

function inName(track, base) {
  return `${base}.${track.ext === 'weba' ? 'webm' : track.ext}`;
}

async function finalize(job, tracks, signal, progress) {
  const note = tracks.note || '';
  const { video, audio } = tracks;
  const total = (video?.blob.size || 0) + (audio?.blob.size || 0);
  const fast = total < 500 * 1024 * 1024 ? ['-movflags', '+faststart'] : [];

  if (job.mode === 'audio') {
    const src = audio || (tracks.combined ? video : null);
    if (!src) throw new Error('No sound was found in this video.');
    const wantMp3 = job.audioFormat !== 'm4a';
    const name = inName(src, 'a');
    const input = [{ name, blob: src.blob }];
    if (src.blob.size < PROCESS_LIMIT) {
      try {
        if (wantMp3) {
          const run = processStep(progress, 'Converting to MP3', signal);
          const blob = await run(input, ['-i', `/in/${name}`, '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-q:a', '2', '/out.mp3'], '/out.mp3', 'audio/mpeg');
          return [{ blob, ext: 'mp3', suffix: '', note }];
        }
        const run = processStep(progress, 'Saving audio', signal);
        try {
          const blob = await run(input, ['-i', `/in/${name}`, '-vn', '-map', '0:a:0', '-c:a', 'copy', ...fast, '/out.m4a'], '/out.m4a', 'audio/mp4');
          return [{ blob, ext: 'm4a', suffix: '', note }];
        } catch (err) {
          if (signal.aborted) throw err;
          // The sound isn't AAC (for example Opus): re-encode it so the .m4a plays everywhere.
          const blob = await run(input, ['-i', `/in/${name}`, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', ...fast, '/out.m4a'], '/out.m4a', 'audio/mp4');
          return [{ blob, ext: 'm4a', suffix: '', note }];
        }
      } catch (err) {
        if (signal.aborted) throw err;
        if (!audio) throw new Error('Could not pull the sound out of this video.');
      }
    }
    if (!audio) throw new Error('This video is too big to pull the sound out in the browser.');
    // Too big to convert, or conversion failed: keep the site's own audio file.
    return [{ blob: audio.blob, ext: audio.ext, suffix: '', note: [note, `Saved in the site's own audio format (.${audio.ext}).`].filter(Boolean).join(' ') }];
  }

  // Video mode
  if (video && audio) {
    if (total < PROCESS_LIMIT) {
      const webmV = video.ext === 'webm';
      const webmA = audio.ext === 'weba' || audio.ext === 'webm';
      const outExt = webmV && webmA ? 'webm' : webmV || webmA ? 'mkv' : 'mp4';
      const mime = outExt === 'mp4' ? 'video/mp4' : outExt === 'webm' ? 'video/webm' : 'video/x-matroska';
      const vName = inName(video, 'v');
      const aName = inName(audio, 'a');
      try {
        const run = processStep(progress, 'Joining video and sound', signal);
        const blob = await run(
          [
            { name: vName, blob: video.blob },
            { name: aName, blob: audio.blob },
          ],
          ['-i', `/in/${vName}`, '-i', `/in/${aName}`, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', ...(outExt === 'mp4' ? fast : []), `/out.${outExt}`],
          `/out.${outExt}`,
          mime
        );
        return [{ blob, ext: outExt, suffix: '', note }];
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }
    const why = total < PROCESS_LIMIT ? 'Could not join the sound to the video' : 'This video is too big to join in the browser';
    return [
      { blob: video.blob, ext: video.ext, suffix: '', note },
      { blob: audio.blob, ext: audio.ext, suffix: ' (audio)', note: `${why}, so the sound was saved as a second file.` },
    ];
  }

  if (video && video.ext === 'ts' && video.blob.size < PROCESS_LIMIT) {
    try {
      const run = processStep(progress, 'Converting to MP4', signal);
      const blob = await run([{ name: 'v.ts', blob: video.blob }], ['-i', '/in/v.ts', '-map', '0', '-c', 'copy', ...fast, '/out.mp4'], '/out.mp4', 'video/mp4');
      return [{ blob, ext: 'mp4', suffix: '', note }];
    } catch (err) {
      if (signal.aborted) throw err;
    }
  }
  const only = video || audio;
  return [{ blob: only.blob, ext: only.ext, suffix: '', note }];
}
