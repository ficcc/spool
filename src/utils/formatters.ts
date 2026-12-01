import JSZip from 'jszip';
import type { CategoryItem } from '../types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  if (bps < 1024) return `${Math.round(bps)} B/sec`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/sec`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/sec`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.ceil(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs} hr ${mins} min`;
  if (mins > 0) return `${mins} min ${secs} sec`;
  return `${secs} sec`;
}

export function sanitizeFileName(name: string): string {
  return (name || 'download_file')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'download_file';
}

export function extractFileNameFromUrl(url: string, fallback = 'video_stream.mp4'): string {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    if (seg && seg.includes('.')) {
      return sanitizeFileName(decodeURIComponent(seg));
    }
    if (seg) {
      return sanitizeFileName(`${decodeURIComponent(seg)}.mp4`);
    }
  } catch {
    // Ignore invalid URL
  }
  return fallback;
}

export function inferCategoryFromFile(fileName: string, categories: CategoryItem[]): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  for (const cat of categories) {
    if (cat.extensions.some((e) => e.toLowerCase() === ext)) {
      return cat.id;
    }
  }
  return 'general';
}

export function playNotificationChime(kind: 'complete' | 'error'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = kind === 'complete' ? [523.25, 659.25, 783.99] : [330, 240];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      gain.gain.setValueAtTime(0.001, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.25);
    });
  } catch {
    // Audio playback blocked before user gesture
  }
}

export async function downloadExtensionZip(): Promise<void> {
  const zip = new JSZip();
  const textFiles = [
    'manifest.json',
    'background.js',
    'content.js',
    'page_hook.js',
    'offscreen.html',
    'offscreen.js',
    'popup.html',
    'popup.css',
    'popup.js',
    'mux-worker.js',
    'ffmpeg/ffmpeg-core.js',
  ];
  const binaryFiles = [
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
    'ffmpeg/ffmpeg-core.wasm',
  ];

  await Promise.all([
    ...textFiles.map(async (path) => {
      const res = await fetch(`./extension/${path}`);
      if (!res.ok) throw new Error(`Failed to fetch ${path}`);
      zip.file(path, await res.text());
    }),
    ...binaryFiles.map(async (path) => {
      const res = await fetch(`./extension/${path}`);
      if (!res.ok) throw new Error(`Failed to fetch ${path}`);
      zip.file(path, await res.arrayBuffer());
    }),
  ]);

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'streampulse-browser-extension-mv3.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
