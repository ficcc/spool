import type { CapturedStream } from '../types';
import { extractFileNameFromUrl, sanitizeFileName } from '../utils/formatters';

export interface ProbeResult {
  streams: CapturedStream[];
  corsAccessible: boolean;
  note: string;
}

const DIRECT_MEDIA_RE = /\.(mp4|webm|m4v|mov|mkv|avi|m3u8|mpd|mp3|m4a|aac|ogg|wav|flac|zip|pdf|exe)(\?|$|#)/i;

export async function analyzeUrlForStreams(rawUrl: string): Promise<ProbeResult> {
  const trimmed = rawUrl.trim();
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('Please enter a valid http:// or https:// address.');
  }

  const host = parsed.hostname;
  const isDirectMedia = DIRECT_MEDIA_RE.test(parsed.pathname + parsed.search);

  // Try a real network HEAD / Range probe first (works on CORS-enabled CDNs and direct media links)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(parsed.href, { method: 'HEAD', signal: controller.signal });
    clearTimeout(timer);

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const contentLength = Number(res.headers.get('content-length') || '0');

    if (res.ok && (contentType.startsWith('video/') || contentType.startsWith('audio/') || isDirectMedia || contentType.includes('mpegurl'))) {
      const format = inferFormat(parsed.href, contentType);
      const filename = extractFileNameFromUrl(parsed.href, `${host}_media.${format.toLowerCase()}`);

      // If it's a CORS-accessible HLS playlist, try parsing variant streams
      if (format === 'HLS' || contentType.includes('mpegurl')) {
        const variants = await tryParseHlsVariants(parsed.href);
        if (variants.length > 0) {
          return {
            streams: variants,
            corsAccessible: true,
            note: `Detected ${variants.length} live HLS variant stream(s) via CORS-enabled playlist.`,
          };
        }
      }

      return {
        corsAccessible: true,
        note: `Direct ${format} stream probed via HTTP HEAD (${contentLength ? `${(contentLength / (1024 * 1024)).toFixed(2)} MB` : 'chunked'}).`,
        streams: [
          {
            id: `real_${Date.now()}`,
            label: `${filename} (${format})`,
            filename,
            url: parsed.href,
            format,
            sizeBytes: Number.isFinite(contentLength) ? contentLength : 0,
            hasAudio: true,
            sourceSite: host,
            pageUrl: parsed.href,
            isRealUrl: true,
          },
        ],
      };
    }
  } catch {
    // CORS or offline: fall through to extension-assisted / direct stream candidates
  }

  if (isDirectMedia) {
    const format = inferFormat(parsed.href, '');
    const filename = extractFileNameFromUrl(parsed.href);
    return {
      corsAccessible: false,
      note: 'Direct media URL detected. Cross-origin headers restrict in-tab probing; use Browser Extension or Direct Download.',
      streams: [
        {
          id: `direct_${Date.now()}`,
          label: `${filename} (${format} • Direct Link)`,
          filename,
          url: parsed.href,
          format,
          sizeBytes: 0,
          hasAudio: true,
          sourceSite: host,
          pageUrl: parsed.href,
          isRealUrl: true,
        },
      ],
    };
  }

  // Webpage URL: show what the Browser Extension popup sniffs from web players on that domain
  const slug = sanitizeFileName(
    parsed.pathname.split('/').filter(Boolean).pop() || host.replace(/^www\./, '')
  );

  return {
    corsAccessible: false,
    note: `Web page (${host}) loaded in simulator. In real browsing, the installed StreamPulse Extension sniffs active player requests directly from this tab.`,
    streams: [
      {
        id: `ext_1080_${Date.now()}`,
        label: `${slug} — 1080p HD (MP4)`,
        filename: `${slug}_1080p.mp4`,
        url: `${parsed.origin}/media/${slug}-1080p.mp4`,
        format: 'MP4',
        resolution: '1920x1080',
        duration: '04:18',
        sizeBytes: 84_600_000,
        hasAudio: true,
        sourceSite: host,
        pageUrl: parsed.href,
      },
      {
        id: `ext_720_${Date.now()}`,
        label: `${slug} — 720p Standard (MP4)`,
        filename: `${slug}_720p.mp4`,
        url: `${parsed.origin}/media/${slug}-720p.mp4`,
        format: 'MP4',
        resolution: '1280x720',
        duration: '04:18',
        sizeBytes: 42_150_000,
        hasAudio: true,
        sourceSite: host,
        pageUrl: parsed.href,
      },
      {
        id: `ext_hls_${Date.now()}`,
        label: `${slug} — Adaptive HLS (.m3u8)`,
        filename: `${slug}_hls.ts`,
        url: `${parsed.origin}/hls/${slug}/master.m3u8`,
        format: 'HLS',
        resolution: '1920x1080',
        duration: '04:18',
        sizeBytes: 91_200_000,
        hasAudio: true,
        sourceSite: host,
        pageUrl: parsed.href,
      },
      {
        id: `ext_audio_${Date.now()}`,
        label: `${slug} — Audio Track (M4A)`,
        filename: `${slug}_audio.m4a`,
        url: `${parsed.origin}/media/${slug}-audio.m4a`,
        format: 'M4A',
        duration: '04:18',
        sizeBytes: 6_420_000,
        hasAudio: true,
        sourceSite: host,
        pageUrl: parsed.href,
      },
    ],
  };
}

async function tryParseHlsVariants(playlistUrl: string): Promise<CapturedStream[]> {
  try {
    const res = await fetch(playlistUrl);
    if (!res.ok) return [];
    const text = await res.text();
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const host = new URL(playlistUrl).hostname;
    const baseName = extractFileNameFromUrl(playlistUrl, 'stream.ts').replace(/\.m3u8$/i, '');
    const variants: CapturedStream[] = [];

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
        const resMatch = lines[i].match(/RESOLUTION=(\d+x\d+)/i);
        const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/i);
        const nextUrl = lines[i + 1];
        if (nextUrl && !nextUrl.startsWith('#')) {
          const abs = new URL(nextUrl, playlistUrl).href;
          const resolution = resMatch ? resMatch[1] : undefined;
          const kbps = bwMatch ? Math.round(Number(bwMatch[1]) / 1000) : 0;
          variants.push({
            id: `hls_${i}_${Date.now()}`,
            label: `${resolution || 'Variant'} HLS (${kbps ? `${kbps} kbps` : 'm3u8'})`,
            filename: `${baseName}_${resolution || i}.ts`,
            url: abs,
            format: 'HLS',
            resolution,
            sizeBytes: 0,
            hasAudio: true,
            sourceSite: host,
            pageUrl: playlistUrl,
            isRealUrl: true,
          });
        }
      }
    }
    return variants;
  } catch {
    return [];
  }
}

function inferFormat(url: string, contentType: string): string {
  const lowUrl = url.toLowerCase();
  if (lowUrl.includes('.m3u8') || contentType.includes('mpegurl')) return 'HLS';
  if (lowUrl.includes('.mpd') || contentType.includes('dash+xml')) return 'DASH';
  if (lowUrl.includes('.webm') || contentType.includes('webm')) return 'WEBM';
  if (lowUrl.includes('.m4a')) return 'M4A';
  if (lowUrl.includes('.mp3') || contentType.includes('mpeg')) return 'MP3';
  if (lowUrl.includes('.zip')) return 'ZIP';
  if (lowUrl.includes('.pdf')) return 'PDF';
  return 'MP4';
}
