import { describe, expect, it, vi } from 'vitest';
import type { Job, Status } from './api';
import {
  applyListTools,
  bulkTargets,
  categoryNames,
  filterByCategory,
  filterByTag,
  filterJobs,
  isSortKey,
  needsBulkConfirm,
  sortJobs,
  tagNames,
  type BulkAction,
  type SortKey,
} from './listTools';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job',
    title: '',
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
    size: 100,
    speed: 0,
    fraction: 0,
    startedAt: 0,
    finishedAt: 0,
    tabId: null,
    connections: 1,
    fileName: '',
    dir: 'C:\\Downloads\\Spool',
    optionId: '',
    options: [],
    probe: '',
    probeError: '',
    thumbnail: '',
    siteIcon: '',
    pagePreview: '',
    category: '',
    tags: [],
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

describe('filterJobs', () => {
  const ubuntu = job({
    id: 'ubuntu',
    title: 'Ubuntu 24.04 Desktop',
    fileName: 'ubuntu-24.04.iso',
    url: 'https://mirror.example.org/files/ubuntu-24.04.iso',
    pageUrl: 'https://releases.example.org/linux/stable/',
    dir: 'D:\\Linux Images',
    files: ['ubuntu-24.04.iso'],
    paths: ['D:\\Linux Images\\ubuntu-24.04.iso'],
  });

  it('returns the list unchanged for an empty or whitespace-only query', () => {
    const jobs = [ubuntu, job({ id: 'other' })];
    expect(filterJobs(jobs, '')).toEqual(jobs);
    expect(filterJobs(jobs, '   \t')).toEqual(jobs);
  });

  it.each(['ubuntu', '24.04', 'Desktop', 'mirror.example.org', 'releases.example.org', 'linux images', 'iso'])(
    'finds a download by the metadata term %s',
    (term) => {
      expect(filterJobs([ubuntu, job({ id: 'other' })], term).map((j) => j.id)).toEqual(['ubuntu']);
    },
  );

  it('finds torrent names and info hashes', () => {
    const torrent = job({
      id: 'torrent',
      engine: 'torrent',
      torrent: { ...job().torrent, name: 'Debian netinst', infoHash: 'abcdef0123456789' },
    });
    expect(filterJobs([torrent, ubuntu], 'debian').map((j) => j.id)).toEqual(['torrent']);
    expect(filterJobs([torrent, ubuntu], '23456789').map((j) => j.id)).toEqual(['torrent']);
  });

  it('finds the format or quality label shown on the download row', () => {
    const video = job({
      id: 'video',
      title: 'A video',
      format: 'YOUTUBE',
      engine: 'ytdlp',
      options: [{ id: '1080', label: '1080p · MP4', selector: '', ext: 'mp4', kind: 'video', size: 100 }],
      optionId: '1080',
    });
    const audio = job({ id: 'audio', title: 'A song', mode: 'audio', format: 'MP3', options: [] });
    expect(filterJobs([video, audio], '1080p').map((j) => j.id)).toEqual(['video']);
    expect(filterJobs([video, audio], 'audio only').map((j) => j.id)).toEqual(['audio']);
  });

  it('requires all whitespace-separated words in any order', () => {
    const jobs = [ubuntu, job({ id: 'other', fileName: 'ubuntu-cheatsheet.pdf', title: 'Ubuntu guide' })];
    expect(filterJobs(jobs, 'ubuntu iso').map((j) => j.id)).toEqual(['ubuntu']);
    expect(filterJobs(jobs, '  iso   UBUNTU ').map((j) => j.id)).toEqual(['ubuntu']);
  });

  it('treats punctuation as literal text, not a regular expression', () => {
    const bracketed = job({ id: 'bracketed', title: 'Budget [final] 2027' });
    const jobs = [bracketed, ubuntu];
    expect(filterJobs(jobs, '[final]').map((j) => j.id)).toEqual(['bracketed']);
    expect(filterJobs(jobs, '.*')).toEqual([]);
  });

  it('matches capital I case-insensitively regardless of the system locale', () => {
    const spelling = vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
      return this.replace(/I/g, 'ı').replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    });
    try {
      expect(filterJobs([job({ id: 'linux', title: 'LINUX' })], 'linux').map((j) => j.id)).toEqual(['linux']);
    } finally {
      spelling.mockRestore();
    }
  });
});

describe('sortJobs', () => {
  const jobs = [
    job({ id: 'zeta', title: 'Zeta 10.pdf', fileName: 'Zeta 10.pdf', size: 0 }),
    job({ id: 'alpha2', title: 'alpha 2.pdf', fileName: 'alpha 2.pdf', size: 300 }),
    job({ id: 'alpha10', title: 'Alpha 10.pdf', fileName: 'Alpha 10.pdf', size: 100 }),
    job({ id: 'beta', title: 'Beta.pdf', fileName: 'Beta.pdf', size: 300 }),
  ];

  it.each<[SortKey, string[]]>([
    ['newest', ['zeta', 'alpha2', 'alpha10', 'beta']],
    ['oldest', ['beta', 'alpha10', 'alpha2', 'zeta']],
    ['name-asc', ['alpha2', 'alpha10', 'beta', 'zeta']],
    ['name-desc', ['zeta', 'beta', 'alpha10', 'alpha2']],
    ['largest', ['alpha2', 'beta', 'alpha10', 'zeta']],
    ['smallest', ['alpha10', 'alpha2', 'beta', 'zeta']],
  ])('orders by %s', (sort, expected) => {
    expect(sortJobs(jobs, sort).map((j) => j.id)).toEqual(expected);
  });

  it('leaves the source array and its order untouched', () => {
    const before = jobs.map((j) => j.id);
    const result = sortJobs(jobs, 'name-asc');
    expect(result).not.toBe(jobs);
    expect(jobs.map((j) => j.id)).toEqual(before);
  });

  it('keeps equal values in their original order', () => {
    expect(sortJobs(jobs, 'largest').map((j) => j.id).filter((id) => id === 'alpha2' || id === 'beta')).toEqual(['alpha2', 'beta']);
  });

  it('filters before sorting', () => {
    const result = applyListTools(jobs, 'alpha', 'name-desc');
    expect(result.map((j) => j.id)).toEqual(['alpha10', 'alpha2']);
  });

  it('keeps equal names in their original order', () => {
    const ties = [job({ id: 'first', title: 'same.pdf', fileName: 'same.pdf' }), job({ id: 'second', title: 'same.pdf', fileName: 'same.pdf' })];
    expect(sortJobs(ties, 'name-asc').map((j) => j.id)).toEqual(['first', 'second']);
    expect(sortJobs(ties, 'name-desc').map((j) => j.id)).toEqual(['first', 'second']);
  });

  it('recognises only the offered sort choices', () => {
    expect(isSortKey('largest')).toBe(true);
    expect(isSortKey('newest')).toBe(true);
    expect(isSortKey('fastest')).toBe(false);
    expect(isSortKey(null)).toBe(false);
  });
});

describe('label filtering', () => {
  const work = job({ id: 'work', category: 'Work', tags: ['Urgent', 'client-a'] });
  const study = job({ id: 'study', category: 'Study', tags: ['read-later'] });
  const plain = job({ id: 'plain', category: '', tags: [] });

  it('finds a download by its category and tags', () => {
    expect(filterJobs([work, study, plain], 'work').map((j) => j.id)).toEqual(['work']);
    expect(filterJobs([work, study, plain], 'urgent').map((j) => j.id)).toEqual(['work']);
    expect(filterJobs([work, study, plain], 'client-a work').map((j) => j.id)).toEqual(['work']);
  });

  it('filters by category with null=all and empty=uncategorised', () => {
    expect(filterByCategory([work, study, plain], null).map((j) => j.id)).toEqual(['work', 'study', 'plain']);
    expect(filterByCategory([work, study, plain], '').map((j) => j.id)).toEqual(['plain']);
    expect(filterByCategory([work, study, plain], 'work').map((j) => j.id)).toEqual(['work']);
  });

  it('filters by tag case-insensitively and leaves all for an empty tag', () => {
    expect(filterByTag([work, study, plain], '')).toEqual([work, study, plain]);
    expect(filterByTag([work, study, plain], 'URGENT').map((j) => j.id)).toEqual(['work']);
    expect(filterByTag([work, study, plain], 'none')).toEqual([]);
  });

  it('lists unique category names in natural case-insensitive order', () => {
    expect(categoryNames([job({ category: 'Work' }), job({ category: 'study' }), job({ category: 'work' }), job()])).toEqual(['study', 'Work']);
  });

  it('lists unique tag names case-insensitively in natural order', () => {
    expect(tagNames([work, study, job({ tags: ['urgent', 'zeta'] })])).toEqual(['client-a', 'read-later', 'Urgent', 'zeta']);
  });
});

describe('bulk actions', () => {
  const statuses: Status[] = ['pending', 'starting', 'downloading', 'saving', 'queued', 'paused', 'scheduled', 'done', 'error', 'cancelled'];
  const jobs = statuses.map((status) => job({ id: status, status }));
  const ids = (action: BulkAction) => bulkTargets(action, jobs).map((j) => j.id);

  it('selects only the jobs each action applies to', () => {
    expect(ids('pause')).toEqual(['starting', 'downloading', 'saving', 'queued']);
    expect(ids('resume')).toEqual(['paused']);
    expect(ids('start')).toEqual(['queued', 'scheduled']);
    expect(ids('cancel')).toEqual(['pending', 'starting', 'downloading', 'saving', 'queued', 'paused', 'scheduled', 'error']);
    expect(ids('remove')).toEqual(statuses);
  });

  it('confirms cancellation whenever there are targets', () => {
    expect(needsBulkConfirm('cancel', [])).toBe(false);
    expect(needsBulkConfirm('cancel', [jobs[1]])).toBe(true);
  });

  it('confirms removal only when a target is unfinished', () => {
    const finalJobs = jobs.filter((j) => ['done', 'error', 'cancelled'].includes(j.status));
    expect(needsBulkConfirm('remove', finalJobs)).toBe(false);
    expect(needsBulkConfirm('remove', [...finalJobs, jobs[1]])).toBe(true);
  });
});
