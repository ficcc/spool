// Spool's site: the lanes in the name, "Paste a link", entrances, and the live releases list.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- the eight lanes in place of the first o: each fills at its own pace, like a download ----
const lanes = [...document.querySelectorAll('.lanes-o b')];
if (lanes.length) {
  const speed = [0.9, 1.15, 0.8, 1.05, 0.95, 1.2, 0.85, 1.1];
  const start = [0.42, 0.18, 0.55, 0.3, 0.06, 0.48, 0.24, 0.36];
  if (reduce) {
    lanes.forEach((b, i) => (b.style.width = `${Math.round((0.55 + start[i] * 0.6) * 100)}%`));
  } else {
    let t0 = performance.now();
    const tick = (now) => {
      const t = (now - t0) / 5200;
      let all = true;
      lanes.forEach((b, i) => {
        const f = Math.min(1, start[i] + t * speed[i]);
        if (f < 1) all = false;
        b.style.width = `${(f * 100).toFixed(1)}%`;
      });
      if (all && t > 1.6) t0 = now; // every lane done: a new file
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

// ---- downloads: the big button is for the computer you're on; the other systems sit beside it ----
{
  const REL = 'https://github.com/ficcc/spool/releases/latest/download/';
  const OS = {
    windows: { label: 'Download for Windows', short: 'Windows', file: 'Spool-setup.exe', note: 'Windows 10 and 11 · about 14 MB · free and open source' },
    mac: { label: 'Download for macOS', short: 'macOS', file: 'Spool.dmg', note: 'macOS 10.15 or later, Apple silicon or Intel · about 26 MB · free and open source' },
    linux: { label: 'Download for Linux', short: 'Linux .deb', file: 'Spool.deb', note: 'For Debian and Ubuntu · about 21 MB · free and open source' },
    appimage: { label: 'Download the AppImage', short: 'Linux AppImage', file: 'Spool.AppImage', note: 'Any 64-bit Linux · about 95 MB · free and open source' },
  };
  const ua = navigator.userAgent;
  const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  const mine =
    /iPhone|iPad|Android/i.test(ua) ? 'windows'
    : /Mac/i.test(plat) ? 'mac'
    : /Linux|X11|CrOS/i.test(plat) || /Linux/i.test(ua) ? 'linux'
    : 'windows';
  if (mine !== 'windows') {
    document.querySelectorAll('[data-dl]').forEach((a) => {
      a.href = REL + OS[mine].file;
      a.querySelector('[data-dl-label]').textContent = OS[mine].label;
    });
    document.querySelectorAll('[data-dl-note]').forEach((n) => (n.textContent = OS[mine].note));
    document.querySelectorAll('[data-dl-others]').forEach((box) => {
      box.replaceChildren(
        ...Object.keys(OS)
          .filter((k) => k !== mine)
          .map((k) => {
            const a = document.createElement('a');
            a.className = 'btn';
            a.dataset.os = k;
            a.href = REL + OS[k].file;
            a.textContent = OS[k].short;
            return a;
          }),
      );
    });
  }
}

// ---- the reel:a silent cut from the film, served from this site; it plays only while it's on screen,
//      and not at all for people who ask for less motion ----
document.querySelectorAll('.reel-loop').forEach((v) => {
  if (reduce) {
    v.removeAttribute('autoplay');
    v.pause();
    return;
  }
  new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()), { threshold: 0.2 }).observe(v);
});

// ---- the film: nothing loads from YouTube until it's asked for; then the player takes the reel's place ----
document.querySelectorAll('[data-youtube]').forEach((a) =>
  a.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return; // a new tab goes to YouTube itself
    e.preventDefault();
    const frame = document.createElement('iframe');
    frame.src = `https://www.youtube-nocookie.com/embed/${a.dataset.youtube}?autoplay=1&rel=0&playsinline=1`;
    frame.title = 'Spool: a one-minute film';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    (a.closest('.reel') || a).replaceChildren(frame);
    frame.focus();
  }),
);

// ---- Paste a link: what Spool would do with it (the same rules the app uses) ----
const input = document.getElementById('link');
const answer = document.getElementById('answer');
if (input && answer) {
  const VIDEO_SITES = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|tiktok\.com|instagram\.com|x\.com|twitter\.com|facebook\.com|reddit\.com|soundcloud\.com|bandcamp\.com)$/i;
  const FILE_HOSTS = /(^|\.)(1fichier\.com|rapidgator\.net|mega\.nz|mediafire\.com|uploaded\.net|nitroflare\.com|turbobit\.net)$/i;
  const KINDS = [
    [/^(iso|img)$/, 'A disc image'],
    [/^(zip|rar|7z|tar|gz|xz)$/, 'An archive'],
    [/^(exe|msi|msix)$/, 'A Windows installer'],
    [/^(mp4|mkv|webm|mov|avi|m4v)$/, 'A video file'],
    [/^(mp3|m4a|flac|wav|ogg|opus|aac)$/, 'An audio file'],
    [/^(pdf|epub|docx?|xlsx?|pptx?)$/, 'A document'],
    [/^(jpe?g|png|gif|webp)$/, 'An image'],
  ];
  const rows = (a, b, c) => [['What it is', a], ['How Spool gets it', b], ['If you pause', c]];
  const read = (raw) => {
    const text = raw.trim();
    if (!text) return rows('Nothing yet', 'Paste any link: a file, a video page or a stream', '—');
    let url;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      return rows('Not a web address', 'Spool needs a link that starts with a site name', '—');
    }
    const host = url.hostname.replace(/^www\./, '');
    const ext = (url.pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1]?.toLowerCase() || '';
    if (ext === 'm3u8' || ext === 'mpd')
      return rows(`A live or on-demand stream (${ext === 'm3u8' ? 'HLS' : 'DASH'}) from ${host}`, 'Piece by piece, then joined into one MP4 by ffmpeg', 'The pieces already saved are kept');
    if (VIDEO_SITES.test(host))
      return rows(`A video page on ${host}`, 'yt-dlp reads the page; you pick the quality, with real sizes, or audio only', 'The pieces already saved are kept');
    if (FILE_HOSTS.test(host))
      return rows(`A file host page on ${host}`, 'Do the wait and the captcha in your browser; Spool takes over the moment the file starts', "Picks up where it stopped if the host allows it; free accounts are often one connection");
    const kind = KINDS.find(([re]) => re.test(ext));
    if (kind)
      return rows(`${kind[1]} (.${ext}) from ${host}`, 'Up to 32 connections at once, each saving its part as it arrives', 'Each part carries on from where it stopped, even after a restart');
    return rows(`A page on ${host}`, 'Spool asks yt-dlp to look for a video on it; if there is none, try the link to the file itself', '—');
  };
  const render = () => {
    answer.replaceChildren(
      ...read(input.value).map(([k, v]) => {
        const div = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = k;
        dd.textContent = v;
        div.append(dt, dd);
        return div;
      }),
    );
  };
  input.addEventListener('input', render);
  document.querySelectorAll('[data-link]').forEach((b) =>
    b.addEventListener('click', () => {
      input.value = b.dataset.link;
      render();
      input.focus();
    }),
  );
  render();
}

// ---- entrances: each part of a section rises once as it comes into view ----
const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      const siblings = [...el.parentElement.children].filter((c) => c.hasAttribute('data-rise'));
      el.style.transitionDelay = `${Math.max(0, siblings.indexOf(el)) * 80}ms`;
      el.classList.add('in');
      seen.unobserve(el);
    }
  },
  { rootMargin: '0px 0px -8% 0px' },
);
document.querySelectorAll('[data-rise], [data-shutter]').forEach((el) => seen.observe(el));

// ---- releases: read straight from GitHub ----
const relList = document.getElementById('releases');
if (relList) {
  const fmt = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const notes = (md) => {
    const out = [];
    let list = [];
    const flush = () => {
      if (list.length) out.push(`<ul>${list.join('')}</ul>`);
      list = [];
    };
    for (const line of (md || '').split(/\r?\n/)) {
      const t = line.trim();
      const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
      if (/^[-*] /.test(t)) list.push(`<li>${inline(t.slice(2))}</li>`);
      else {
        flush();
        if (t) out.push(`<p>${inline(t.replace(/^#+\s*/, ''))}</p>`);
      }
    }
    flush();
    return out.join('');
  };
  fetch('https://api.github.com/repos/ficcc/spool/releases?per_page=20')
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((rels) => {
      const shown = rels.filter((r) => !r.draft);
      if (!shown.length) {
        relList.innerHTML = '<div class="empty">No release has been published yet. Watch the repository on GitHub to hear when the first one is out.</div>';
        return;
      }
      relList.innerHTML = shown
        .map((r) => {
          const files = r.assets
            .filter((a) => !/^Spool-setup\.exe$|^spool-extension\.zip$/.test(a.name))
            .map((a) => `<a class="btn" href="${esc(a.browser_download_url)}">${esc(a.name)} <small>${fmt(a.size)}</small></a>`)
            .join('');
          const when = new Date(r.published_at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
          return `<article class="rel"><h2>${esc(r.name || r.tag_name)}</h2><div class="when">${when}${r.prerelease ? ' · test release' : ''}</div>${notes(r.body)}<div class="files">${files}</div></article>`;
        })
        .join('');
    })
    .catch(() => {
      relList.innerHTML = '<div class="empty">The list couldn\'t load from GitHub just now. <a href="https://github.com/ficcc/spool/releases">See every release on GitHub</a>.</div>';
    });
}
