// Spool link grabber: lists the files a page links to or shows, for the "Grab links" window.
// It runs only when you ask (right-click → Grab links with Spool, or the popup's button) and
// reads link addresses on this page; nothing is sent anywhere but to the Spool app.
(() => {
  if (self.spoolCollectLinks) return;

  const KINDS = {
    video: ['mp4', 'webm', 'mkv', 'mov', 'm4v', 'avi', 'flv', 'wmv', 'mpg', 'mpeg', '3gp', 'ts', 'm3u8', 'mpd'],
    audio: ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav', 'wma', 'mid', 'midi'],
    archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'xz', 'bz2', 'zst', 'cab', 'lz', 'lzma'],
    document: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'epub', 'mobi', 'xls', 'xlsx', 'ods', 'csv', 'ppt', 'pptx', 'odp', 'md', 'json', 'xml', 'djvu', 'chm', 'tex', 'srt', 'vtt'],
    program: ['exe', 'msi', 'msix', 'appx', 'appimage', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'xapk', 'iso', 'img', 'jar', 'bin', 'run', 'sh', 'bat', 'ps1'],
    image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'svg', 'ico', 'psd', 'raw', 'cr2', 'nef', 'dng'],
    other: ['torrent', 'ttf', 'otf', 'woff2', 'sql', 'db', 'sqlite', 'stl', 'obj', 'fbx', 'blend', 'gpx', 'kml', 'kmz', 'ics', 'vcf', 'parquet', 'h5', 'npz', 'pt', 'safetensors', 'gguf', 'onnx'],
  };
  const EXT_KIND = new Map();
  for (const [kind, list] of Object.entries(KINDS)) for (const e of list) EXT_KIND.set(e, kind);

  // Addresses that usually hand out a file even though they don't end in one.
  // (/download, /download.php?id=…, /dl/…, /get/…, ?download=…, ?attachment=…, Google Drive's export)
  const DOWNLOADISH = /(\/(download|dl|get|getfile|attachment|attach)s?([-_.][a-z0-9]+)?(\/|$|\?)|[?&](download|dl|attachment|file|filename|fileid|attach)=|\/file\/d\/|[?&]export=download)/i;

  const MAX_ITEMS = 2000;

  function extOf(url) {
    try {
      const u = new URL(url);
      let last = decodeURIComponent(u.pathname.split('/').pop() || '');
      let m = last.match(/\.([a-z0-9]{1,10})$/i);
      if (!m) {
        // ?file=report.pdf, ?filename=…
        for (const v of u.searchParams.values()) {
          const q = v.match(/\.([a-z0-9]{1,10})$/i);
          if (q && EXT_KIND.has(q[1].toLowerCase())) {
            last = v;
            m = q;
            break;
          }
        }
      }
      return m ? m[1].toLowerCase() : '';
    } catch {
      return '';
    }
  }

  function nameOf(url) {
    try {
      const u = new URL(url);
      const last = decodeURIComponent(u.pathname.split('/').pop() || '');
      if (last) return last;
      return u.hostname;
    } catch {
      return url;
    }
  }

  function absolute(raw, base) {
    if (!raw || typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || /^(blob|data|javascript|mailto|tel|about|chrome|edge|file):/i.test(s)) return '';
    try {
      const u = new URL(s, base);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch {
      return '';
    }
  }

  // The biggest picture a srcset offers.
  function bestFromSrcset(srcset, base) {
    if (!srcset) return '';
    let best = '';
    let bestW = -1;
    for (const part of srcset.split(/,\s+/)) {
      const [u, d] = part.trim().split(/\s+/);
      const w = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 0;
      if (w > bestW) {
        bestW = w;
        best = u;
      }
    }
    return absolute(best, base);
  }

  function textOf(el) {
    const t = (el.getAttribute('title') || el.getAttribute('aria-label') || el.textContent || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
    return t.slice(0, 160);
  }

  function inChrome(el) {
    return Boolean(el.closest && el.closest('header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]'));
  }

  function imgInfo(img, base) {
    if (!img) return null;
    const src = absolute(img.currentSrc || img.src || img.getAttribute('data-src') || '', base);
    if (!src) return null;
    return { src, width: img.naturalWidth || 0, height: img.naturalHeight || 0, shownWidth: img.width || 0, shownHeight: img.height || 0 };
  }

  /**
   * Every file on the page, once each:
   * { url, name, ext, kind, source, text, thumb, width, height, duration, partOfPage, checkType }
   * `checkType` marks addresses that may or may not be files (the app checks them and drops pages).
   */
  function collect(doc = document, base = location.href) {
    const items = new Map();
    const add = (item) => {
      if (!item.url || items.size >= MAX_ITEMS) return;
      const old = items.get(item.url);
      if (old) {
        // keep the richest description of the same address
        if (!old.thumb && item.thumb) old.thumb = item.thumb;
        if (!old.text && item.text) old.text = item.text;
        if (!old.width && item.width) {
          old.width = item.width;
          old.height = item.height;
        }
        if (!old.duration && item.duration) old.duration = item.duration;
        old.partOfPage = old.partOfPage && item.partOfPage;
        return;
      }
      items.set(item.url, item);
    };

    // Pictures that only preview the file their link points to are not listed on their own.
    const previewImgs = new Set();

    for (const a of doc.querySelectorAll('a[href]')) {
      const url = absolute(a.getAttribute('href'), base);
      if (!url) continue;
      // a link to another part of this same page
      if (url.split('#')[0] === String(base).split('#')[0] && /#/.test(a.getAttribute('href') || '')) continue;
      const ext = extOf(url);
      const kind = EXT_KIND.get(ext);
      const downloadAttr = a.hasAttribute('download');
      const maybe = !kind && (downloadAttr || DOWNLOADISH.test(url));
      if (!kind && !maybe) continue;
      const img = a.querySelector('img');
      const pic = imgInfo(img, base);
      if (img && (kind === 'image' || kind === 'video' || maybe)) previewImgs.add(img);
      const fileName = (typeof a.download === 'string' && a.download) || '';
      add({
        url,
        name: fileName || nameOf(url),
        ext,
        kind: kind || 'other',
        source: 'link',
        text: textOf(a),
        thumb: pic && (kind === 'image' || kind === 'video') ? pic.src : '',
        width: 0,
        height: 0,
        duration: 0,
        partOfPage: inChrome(a) && kind === 'image',
        checkType: !kind,
      });
    }

    for (const img of doc.querySelectorAll('img')) {
      if (previewImgs.has(img)) continue;
      const pic = imgInfo(img, base);
      const big = bestFromSrcset(img.getAttribute('srcset'), base) || (pic && pic.src);
      if (!big) continue;
      const ext = extOf(big) || 'jpg';
      const w = pic ? pic.width : 0;
      const h = pic ? pic.height : 0;
      const tiny = (w && w < 100) || (h && h < 100) || (!w && !h && (img.width < 100 || img.height < 100));
      add({
        url: big,
        name: nameOf(big),
        ext,
        kind: 'image',
        source: 'image',
        text: (img.getAttribute('alt') || '').trim().slice(0, 160),
        thumb: pic ? pic.src : big,
        width: big === (pic && pic.src) ? w : 0,
        height: big === (pic && pic.src) ? h : 0,
        duration: 0,
        partOfPage: Boolean(tiny || ext === 'svg' || ext === 'ico' || inChrome(img)),
        checkType: false,
      });
    }

    for (const media of doc.querySelectorAll('video, audio')) {
      const isVideo = media.tagName === 'VIDEO';
      const srcs = [media.currentSrc, media.getAttribute('src'), ...[...media.querySelectorAll('source')].map((s) => s.getAttribute('src'))];
      const poster = isVideo ? absolute(media.getAttribute('poster'), base) : '';
      const duration = isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
      for (const raw of srcs) {
        const url = absolute(raw, base);
        if (!url) continue;
        const ext = extOf(url) || (isVideo ? 'mp4' : 'mp3');
        add({
          url,
          name: nameOf(url),
          ext,
          kind: EXT_KIND.get(ext) === 'audio' ? 'audio' : isVideo ? 'video' : 'audio',
          source: isVideo ? 'video' : 'audio',
          text: textOf(media),
          thumb: poster,
          width: isVideo ? media.videoWidth || 0 : 0,
          height: isVideo ? media.videoHeight || 0 : 0,
          duration,
          partOfPage: false,
          checkType: false,
        });
      }
    }

    return [...items.values()];
  }

  self.spoolCollectLinks = collect;
  self.spoolLinkKinds = KINDS;
})();
