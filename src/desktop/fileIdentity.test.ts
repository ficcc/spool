import { describe, expect, it } from 'vitest';
import type { Job } from './api';
import { chooseArtwork, fileMarkFor } from './fileIdentity';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job',
    title: 'file',
    url: 'https://example.test/file',
    pageUrl: '',
    mode: 'video',
    format: 'OTHER',
    engine: 'http',
    status: 'done',
    phase: '',
    detail: '',
    error: '',
    note: '',
    files: [],
    paths: [],
    downloaded: 0,
    size: 0,
    speed: 0,
    fraction: 0,
    startedAt: 0,
    finishedAt: 0,
    tabId: null,
    connections: 16,
    fileName: '',
    dir: 'C:\\Downloads\\Spool',
    optionId: '',
    options: [],
    probe: '',
    probeError: '',
    thumbnail: '',
    duration: 0,
    resumable: true,
    startAt: null,
    limitKbps: 0,
    audioFormat: '',
    needsUpdate: false,
    handover: false,
    parts: [],
    batch: '',
    batchLimit: 0,
    checksumResult: '',
    activeMs: 0,
    siteIcon: '',
    pagePreview: '',
    category: '',
    tags: [],
    torrent: {
      gid: '',
      infoHash: '',
      name: '',
      seeders: 0,
      peers: 0,
      uploaded: 0,
      uploadSpeed: 0,
      ratio: 0,
      trackers: [],
      fetchingMetadata: false,
      seeding: false,
      selectedFiles: null,
      seedTimeMs: 0,
      seedOverride: false,
      uploadedBase: 0,
    },
    ...overrides,
  };
}

describe('fileMarkFor', () => {
  it.each([
    ['pdf', 'pdf'],
    ['PDF', 'pdf'],
    ['doc', 'document'],
    ['docx', 'document'],
    ['xlsx', 'sheets'],
    ['pptx', 'slides'],
    ['epub', 'text'],
    ['7z', 'archive'],
    ['mkv', 'video'],
    ['flac', 'audio'],
    ['jpeg', 'image'],
    ['msi', 'program'],
    ['iso', 'disc'],
    ['torrent', 'torrent'],
  ])('maps %s to %s', (ext, expected) => {
    expect(fileMarkFor(ext)).toBe(expected);
  });

  it('handles leading dots and unknown or empty extensions', () => {
    expect(fileMarkFor('.pdf')).toBe('pdf');
    expect(fileMarkFor('')).toBe('file');
    expect(fileMarkFor('xyz')).toBe('file');
  });
});

describe('chooseArtwork', () => {
  it('prefers thumbnail, then page preview, then site icon', () => {
    const full = job({ thumbnail: 'https://img.test/thumb.jpg', pagePreview: 'https://img.test/page.jpg', siteIcon: 'https://img.test/icon.ico' });
    expect(chooseArtwork(full, new Set())).toEqual({ kind: 'image', source: 'thumbnail', src: 'https://img.test/thumb.jpg' });
    expect(chooseArtwork(full, new Set(['thumbnail']))).toEqual({ kind: 'image', source: 'page-preview', src: 'https://img.test/page.jpg' });
    expect(chooseArtwork(full, new Set(['thumbnail', 'page-preview']))).toEqual({ kind: 'site-icon', src: 'https://img.test/icon.ico' });
  });

  it('falls through when a higher source has failed or is empty', () => {
    const pageOnly = job({ pagePreview: 'https://img.test/page.jpg', siteIcon: 'https://img.test/icon.ico' });
    expect(chooseArtwork(pageOnly, new Set(['thumbnail']))).toEqual({ kind: 'image', source: 'page-preview', src: 'https://img.test/page.jpg' });
    expect(chooseArtwork(pageOnly, new Set(['thumbnail', 'page-preview']))).toEqual({ kind: 'site-icon', src: 'https://img.test/icon.ico' });
  });

  it('returns the file mark when no usable source remains', () => {
    const noArt = job({ fileName: 'report.pdf', optionId: 'file', options: [{ id: 'file', label: 'File', selector: '', ext: 'pdf', kind: 'file', size: 1 }] });
    expect(chooseArtwork(noArt, new Set())).toEqual({ kind: 'mark', mark: 'pdf' });
    expect(chooseArtwork(job({ siteIcon: 'javascript:alert(1)' }), new Set())).toEqual({ kind: 'mark', mark: 'file' });
    expect(chooseArtwork(job({ pagePreview: 'data:image/png;base64,AAAA' }), new Set())).toEqual({
      kind: 'image',
      source: 'page-preview',
      src: 'data:image/png;base64,AAAA',
    });
  });
});
