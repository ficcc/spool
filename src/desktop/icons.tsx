import type { ReactNode } from 'react';
import { fileMarkFor, type FileMark } from './fileIdentity';

/**
 * Spool's own icons. One language throughout: a 16px grid, 1.5px round strokes, no fills
 * except the mark. Interface icons inherit the text colour; only the mark carries the orange.
 */
const ui: Record<string, ReactNode> = {
  // destinations
  downloads: <path d="M8 2.5v7M5 6.5l3 3 3-3M2.5 10.5v1.5a1.5 1.5 0 001.5 1.5h8a1.5 1.5 0 001.5-1.5v-1.5" />,
  active: <path d="M4 3v6.5M8 3v10M12 3v4.5" />,
  paused: <path d="M6 3.5v9M10 3.5v9" />,
  scheduled: <path d="M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 5v3.2l2.2 1.4" />,
  failed: <path d="M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 5.2v3.3M8 10.8v.01" />,
  saved: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  torrents: <path d="M5 2.5v4.6a3 3 0 006 0V2.5M5 2.5h2.4v3.4M8.6 2.5H11v3.4" />,
  video: <path d="M2.5 4.5h11v7h-11zM7 6.6v2.8l2.4-1.4z" />,
  music: <path d="M6 11.5V3.8l6.5-1.3v7.5M6 11.5a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0zM12.5 10a1.75 1.75 0 11-3.5 0 1.75 1.75 0 013.5 0z" />,
  files: <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" />,
  tabs: <path d="M2.5 3.5h11v9h-11zM2.5 6h11M4.5 4.75h.01M6.25 4.75h.01" />,
  grab: <path d="M2.5 4h6.5M2.5 7.5h6.5M2.5 11h4M12.25 3.5v8.5M10 9.75l2.25 2.25 2.25-2.25" />,
  tag: <path d="M2.5 3.5h6.2l6.8 6.8-5.9 5.9-7.1-7zM5.3 6.1h.01" />,
  settings: <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M10 3v3M6 10v3" />,
  // actions
  link: <path d="M6.5 9.5l3-3M5 8l-1.4 1.4a2.5 2.5 0 003.5 3.5L8.5 11.5M11 8l1.4-1.4A2.5 2.5 0 008.9 3.1L7.5 4.5" />,
  plus: <path d="M8 3v10M3 8h10" />,
  more: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />,
  folder: <path d="M2.5 4.5a1 1 0 011-1h3l1.5 1.5h4.5a1 1 0 011 1v6a1 1 0 01-1 1h-9a1 1 0 01-1-1z" />,
  play: <path d="M5 3.2v9.6L12.5 8z" />,
  pause: <path d="M5.5 3.5v9M10.5 3.5v9" />,
  retry: <path d="M12.8 6.5A5 5 0 103.6 10.3M13 3v3.5H9.5" />,
  update: <path d="M8 12.5V3.5M4.5 7L8 3.5 11.5 7M3 13.5h10" />,
  check: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  pin: <path d="M9.5 2.5l4 4-2.2 1.2-2 3.3.2 2-5-5 2-.2L9.8 5.7zM5.5 10.5l-3 3" />,
  list: <path d="M5.5 4.5h7M5.5 8h7M5.5 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01" />,
  search: <path d="M7 2.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9zM10.3 10.3L14 14" />,
  tray: <path d="M4 6.5l4 4 4-4" />,
  minus: <path d="M3.5 8h9" />,
  max: <path d="M3.5 3.5h9v9h-9z" />,
  restore: <path d="M5.5 3.5h7v7M3.5 5.5h7v7h-7z" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
};

export type IconName = keyof typeof ui;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ui[name]}
    </svg>
  );
}

/** Spool's mark: a spool of thread with a loose end. Below 24px it switches to its own simpler drawing. */
export function Mark({ size = 24 }: { size?: number }) {
  if (size < 24)
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        <rect width="16" height="16" rx="3.5" fill="#ff7a33" />
        <rect x="3" y="2.5" width="9" height="2" rx="1" fill="#000" />
        <rect x="3" y="11.5" width="9" height="2" rx="1" fill="#000" />
        <rect x="4.5" y="4" width="6" height="8" fill="#000" />
        <path d="M4.5 8H10.5" stroke="#ff7a33" strokeWidth="1" />
        <path d="M10.5 6.5C12.5 6.5 13 9 13.2 13.5" fill="none" stroke="#000" strokeWidth="1.1" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="24" fill="#ff7a33" />
      <rect x="20" y="17" width="54" height="11" rx="5.5" fill="#000" />
      <rect x="20" y="72" width="54" height="11" rx="5.5" fill="#000" />
      <rect x="29" y="26" width="36" height="48" fill="#000" />
      <path d="M29 39H65M29 50H65M29 61H65" stroke="#ff7a33" strokeWidth="3" />
      <path d="M65 44C78 44 82 56 83 83" fill="none" stroke="#000" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

// ---------- Spool's file marks, for downloads without a picture ----------

// 24px drawings, same stroke language as the interface icons. The extension badge
// carries the exact type; the drawing carries the family.
const markArt: Record<FileMark, ReactNode> = {
  pdf: <><path d="M6 2.5h8l4.5 4.5v14H6zM14 2.5V7h4.5" /><path d="M9 12.5c2.2-2.8 4.5-2.8 6.2 0-1.9 2.8-4.3 2.8-6.2 0zM9 17h6" /></>,
  document: <><path d="M6 2.5h8l4.5 4.5v14H6zM14 2.5V7h4.5" /><path d="M9 11.5h6M9 14.5h6M9 17.5h4" /></>,
  sheets: <><path d="M4 4h16v16H4zM4 9h16M4 14h16M10 4v16M15 4v16" /></>,
  slides: <><path d="M3.5 4h17v12h-17zM8 20h8M12 16v4" /><path d="M8 12l2.7-2.7 2.2 2.1 3.1-3.4" /></>,
  text: <><path d="M5 3.5h6.5L15 7v13.5H5zM11.5 3.5V7H15" /><path d="M3 8.5C2 10 2 14 3 15.5M19 8.5c1 1.5 1 5.5 0 7" /></>,
  archive: <><path d="M5 3.5h14v17H5zM9.5 3.5v3h5v-3M12 7v3M9.5 10h5v3h-5v3h5" /></>,
  video: <path d="M3.5 5.5h17v13h-17zM10 9.4v5.2l4.4-2.6z" />,
  audio: <path d="M4 10v4M7.3 7.5v9M10.7 5v14M14 8.5v7M17.3 6.5v11M20.5 10.5v3" />,
  image: <path d="M3.5 4.5h17v15h-17zM20.5 15.5l-5-5-9 9M9.5 8.8a1.3 1.3 0 11-2.6 0 1.3 1.3 0 012.6 0z" />,
  program: <><path d="M3.5 5h17v14.5h-17zM3.5 8.5h17" /><path d="M12 10v6M9.2 13.3L12 16l2.8-2.7" /></>,
  disc: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="2.2" /><path d="M12 6v1.5M18 12h-1.5M12 18v-1.5M6 12h1.5" /></>,
  torrent: <><path d="M7 4v8a5 5 0 0010 0V4M7 4h3M14 4h3M7 6.5h3M14 6.5h3M17 6.5V10a5 5 0 01-10 0V6.5" /><path d="M12 15v5M9.7 17.5L12 20l2.3-2.5" /></>,
  file: <path d="M6 3h8l5 5v13H6zM14 3v5h5" />,
};

/**
 * The tile shown where a download has no picture: its kind drawn, its type written small.
 * Sized by its container (the list's 64x40 slot, the details panel's 16:9, the window's tile).
 */
export function FileTile({ ext, className, big }: { ext: string; className?: string; big?: boolean }) {
  const mark = fileMarkFor(ext);
  return (
    <div className={`filetile ${big ? 'big' : ''} ${className || ''}`}>
      <svg width={big ? 38 : 21} height={big ? 38 : 21} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={big ? 1.25 : 1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {markArt[mark]}
      </svg>
      {ext && <span className="markext">{ext.toUpperCase()}</span>}
    </div>
  );
}
