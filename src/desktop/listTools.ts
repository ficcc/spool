import { displayName, extOf, formatLabel, host, isRunning, jobTypeText, type Job } from './api';

export type SortKey = 'newest' | 'oldest' | 'name-asc' | 'name-desc' | 'largest' | 'smallest';

export const SORT_OPTIONS: readonly { id: SortKey; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'name-asc', label: 'Name A–Z' },
  { id: 'name-desc', label: 'Name Z–A' },
  { id: 'largest', label: 'Largest first' },
  { id: 'smallest', label: 'Smallest first' },
];

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === 'string' && SORT_OPTIONS.some((option) => option.id === value);
}

function searchText(j: Job): string {
  return [
    displayName(j),
    j.title,
    j.fileName,
    ...j.files,
    ...j.paths,
    j.url,
    j.pageUrl,
    ...(j.pageUrl ? [host(j.pageUrl)] : []),
    host(j.url),
    j.dir,
    extOf(j),
    j.format,
    formatLabel(j.format),
    jobTypeText(j),
    j.torrent.name,
    j.torrent.infoHash,
    j.torrent.gid,
    j.category,
    ...(j.tags || []),
  ]
    .join('\n')
    .toLowerCase();
}

/** Downloads matching every word in the query, across the metadata shown for a job. */
export function filterJobs(jobs: Job[], query: string): Job[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return jobs.slice();
  return jobs.filter((j) => {
    const text = searchText(j);
    return words.every((word) => text.includes(word));
  });
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Stable ordering that never depends on live progress, speed or ETA. */
export function sortJobs(jobs: Job[], sort: SortKey): Job[] {
  if (sort === 'newest') return jobs.slice();
  if (sort === 'oldest') return jobs.slice().reverse();

  const indexed = jobs.map((job, index) => ({ job, index }));
  if (sort === 'name-asc' || sort === 'name-desc') {
    const direction = sort === 'name-asc' ? 1 : -1;
    indexed.sort((a, b) => names.compare(displayName(a.job), displayName(b.job)) * direction || a.index - b.index);
  } else {
    indexed.sort((a, b) => {
      const aUnknown = a.job.size <= 0 ? 1 : 0;
      const bUnknown = b.job.size <= 0 ? 1 : 0;
      if (aUnknown !== bUnknown) return aUnknown - bUnknown;
      if (a.job.size !== b.job.size) return (a.job.size - b.job.size) * (sort === 'largest' ? -1 : 1);
      return a.index - b.index;
    });
  }
  return indexed.map(({ job }) => job);
}

export function applyListTools(jobs: Job[], query: string, sort: SortKey): Job[] {
  return sortJobs(filterJobs(jobs, query), sort);
}

/** null = no category scope; '' = uncategorised; otherwise case-insensitive category. */
export function filterByCategory(jobs: Job[], category: string | null): Job[] {
  if (category === null) return jobs.slice();
  const wanted = category.toLowerCase();
  return jobs.filter((j) => (j.category || '').toLowerCase() === wanted);
}

/** An empty tag means "all tags". */
export function filterByTag(jobs: Job[], tag: string): Job[] {
  const wanted = tag.toLowerCase();
  if (!wanted) return jobs.slice();
  return jobs.filter((j) => (j.tags || []).some((value) => value.toLowerCase() === wanted));
}

/** Unique category names as first spelled, in natural case-insensitive order. */
export function categoryNames(jobs: Job[]): string[] {
  const byKey = new Map<string, string>();
  for (const j of jobs) {
    const value = (j.category || '').trim();
    if (value && !byKey.has(value.toLowerCase())) byKey.set(value.toLowerCase(), value);
  }
  return [...byKey.values()].sort(names.compare);
}

/** Unique tag names as first spelled, in natural case-insensitive order. */
export function tagNames(jobs: Job[]): string[] {
  const byKey = new Map<string, string>();
  for (const j of jobs) {
    for (const raw of j.tags || []) {
      const value = raw.trim();
      if (value && !byKey.has(value.toLowerCase())) byKey.set(value.toLowerCase(), value);
    }
  }
  return [...byKey.values()].sort(names.compare);
}

export type BulkAction = 'pause' | 'resume' | 'start' | 'cancel' | 'remove';

export function bulkTargets(action: BulkAction, jobs: Job[]): Job[] {
  return jobs.filter((j) => {
    switch (action) {
      case 'pause':
        return isRunning(j) || j.status === 'queued';
      case 'resume':
        return j.status === 'paused';
      case 'start':
        return j.status === 'queued' || j.status === 'scheduled';
      case 'cancel':
        return j.status !== 'done' && j.status !== 'cancelled';
      case 'remove':
        return true;
    }
  });
}

/** Cancelling can lose partial work; removing can cancel an unfinished job. */
export function needsBulkConfirm(action: 'cancel' | 'remove', targets: Job[]): boolean {
  if (targets.length === 0) return false;
  if (action === 'cancel') return true;
  return targets.some((j) => !['done', 'error', 'cancelled'].includes(j.status));
}
