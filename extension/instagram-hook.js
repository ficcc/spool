// Runs inside instagram.com pages (the page's own world), so it can see the data Instagram's app
// receives. It looks only for media items that carry whole video files (`video_versions`, picture
// and sound together) and passes each one's id, best file address and owner to Spool's content
// script on the same page. Nothing leaves the computer; Spool lists the file only when the person
// is looking at that story.
//
// Why: yt-dlp's Instagram story download is broken upstream (Instagram's stories API answers
// with an error since 2026-09), but the page has the story's file in hand.
(() => {
  if (window.__spoolInstagramHook) return;
  window.__spoolInstagramHook = true;

  const SOURCE = 'SPOOL_INSTAGRAM_HOOK';
  const seen = new Set();

  function bestVersion(versions) {
    let best = null;
    for (const v of versions) {
      if (!v || typeof v.url !== 'string' || !/^https:/i.test(v.url)) continue;
      const area = (Number(v.width) || 0) * (Number(v.height) || 0);
      if (!best || area > best.area) best = { url: v.url, width: Number(v.width) || 0, height: Number(v.height) || 0, area };
    }
    return best;
  }

  function usernameOf(value) {
    for (const k of ['user', 'owner']) {
      if (value[k] && typeof value[k].username === 'string' && value[k].username) return value[k].username;
    }
    return '';
  }

  // Walks any JSON value and collects media items with whole video files. `owner` is the nearest
  // account name above: in story data it sits on the story set, not on each story.
  function collect(value, out, depth = 0, owner = '') {
    if (!value || typeof value !== 'object' || depth > 40) return;
    if (Array.isArray(value)) {
      for (const v of value) collect(v, out, depth + 1, owner);
      return;
    }
    owner = usernameOf(value) || owner;
    if (Array.isArray(value.video_versions) && value.video_versions.length) {
      const best = bestVersion(value.video_versions);
      // "4042569036126486523_12345" (media id, then owner id) is exact; a numeric pk above 2^53
      // has already lost digits in JSON.parse, so it is the last resort.
      const id =
        typeof value.id === 'string' && /^\d+(_\d+)?$/.test(value.id)
          ? value.id.split('_')[0]
          : typeof value.pk === 'string'
            ? value.pk
            : value.pk != null
              ? String(value.pk)
              : '';
      if (best && id) {
        out.push({
          id,
          code: typeof value.code === 'string' ? value.code : '',
          url: best.url,
          width: best.width,
          height: best.height,
          duration: Number(value.video_duration) || 0,
          username: owner,
        });
      }
    }
    for (const key in value) collect(value[key], out, depth + 1, owner);
  }

  // Instagram answers with plain JSON, JSON behind "for (;;);", or several JSON documents, one
  // per line (streamed GraphQL).
  function scanText(text) {
    if (typeof text !== 'string' || !text.includes('video_versions')) return;
    const out = [];
    for (const raw of text.split('\n')) {
      const line = raw.replace(/^for \(;;\);/, '').trim();
      if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
      try {
        collect(JSON.parse(line), out);
      } catch {
        // not JSON
      }
    }
    const fresh = out.filter((m) => {
      const key = `${m.id}|${m.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length) window.postMessage({ source: SOURCE, type: 'MEDIA', items: fresh }, location.origin);
  }

  function interesting(url) {
    return /\/(graphql|api\/graphql|api\/v1)\b/.test(String(url || ''));
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : input && input.url;
        if (interesting(url)) {
          p.then((res) => res.clone().text().then(scanText)).catch(() => {});
        }
      } catch {
        // never get in the page's way
      }
      return p;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      this.__spoolWatch = interesting(url);
    } catch {
      // ignore
    }
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (this.__spoolWatch) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') scanText(this.responseText);
          else if (this.responseType === 'json') scanText(JSON.stringify(this.response));
        } catch {
          // ignore
        }
      });
    }
    return origSend.apply(this, arguments);
  };

  // Data that came with the page itself, in <script type="application/json"> blocks.
  function scanPageScripts() {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (s.__spoolScanned) continue;
      s.__spoolScanned = true;
      scanText(s.textContent);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPageScripts, { once: true });
  else scanPageScripts();
})();
