import { extOf, type Job } from './api';

export type FileMark =
  | 'pdf'
  | 'document'
  | 'sheets'
  | 'slides'
  | 'text'
  | 'archive'
  | 'video'
  | 'audio'
  | 'image'
  | 'program'
  | 'disc'
  | 'torrent'
  | 'file';

const MARKS: [FileMark, string[]][] = [
  ['pdf', ['pdf']],
  ['document', ['doc', 'docx', 'odt', 'rtf', 'pages']],
  ['sheets', ['xls', 'xlsx', 'ods', 'csv', 'tsv', 'numbers']],
  ['slides', ['ppt', 'pptx', 'odp', 'key']],
  ['text', ['txt', 'md', 'markdown', 'epub', 'mobi', 'log']],
  ['archive', ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']],
  ['video', ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'ts', 'm3u8', 'mpd']],
  ['audio', ['mp3', 'm4a', 'ogg', 'opus', 'flac', 'wav', 'aac', 'alac']],
  ['image', ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'svg', 'avif', 'heic']],
  ['program', ['exe', 'msi', 'msix', 'appx', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'appimage']],
  ['disc', ['iso', 'img', 'vhd', 'vhdx']],
  ['torrent', ['torrent']],
];

/** The Spool file mark for an extension, falling back to the generic file. */
export function fileMarkFor(ext: string): FileMark {
  const value = ext.trim().toLowerCase().replace(/^\./, '');
  return MARKS.find(([, extensions]) => extensions.includes(value))?.[0] ?? 'file';
}

export type ArtSource = 'thumbnail' | 'page-preview' | 'site-icon';

export type ArtChoice =
  | { kind: 'image'; source: 'thumbnail' | 'page-preview'; src: string }
  | { kind: 'site-icon'; src: string }
  | { kind: 'mark'; mark: FileMark };

function usableArtUrl(value: string | undefined): boolean {
  const url = (value || '').trim();
  return /^(https?:\/\/|data:image\/)/i.test(url) && !/[\u0000-\u001f]/.test(url);
}

/** Pick the first usable artwork source, then the format mark. */
export function chooseArtwork(job: Job, failed: ReadonlySet<ArtSource>): ArtChoice {
  if (!failed.has('thumbnail') && usableArtUrl(job.thumbnail)) {
    return { kind: 'image', source: 'thumbnail', src: job.thumbnail.trim() };
  }
  if (!failed.has('page-preview') && usableArtUrl(job.pagePreview)) {
    return { kind: 'image', source: 'page-preview', src: job.pagePreview.trim() };
  }
  if (!failed.has('site-icon') && usableArtUrl(job.siteIcon)) {
    return { kind: 'site-icon', src: job.siteIcon.trim() };
  }
  return { kind: 'mark', mark: fileMarkFor(extOf(job)) };
}
