import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, errorText, isRunning, type Job } from './api';

/** One row's menu: opened at the pointer (right-click) or from the More actions button. */
export function JobMenu({
  job,
  x,
  y,
  close,
  onError,
  onEditTrackers,
  onEditLabels,
  onConfirmDelete,
}: {
  job: Job;
  x: number;
  y: number;
  close: () => void;
  onError: (message: string) => void;
  onEditTrackers: (job: Job) => void;
  onEditLabels: (job: Job) => void;
  onConfirmDelete: (job: Job) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const item = (label: string, run: () => void, opts?: { danger?: boolean; disabled?: boolean }) => (
    <button
      key={label}
      role="menuitem"
      className={`menuitem ${opts?.danger ? 'danger' : ''}`}
      disabled={opts?.disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (opts?.disabled) return;
        run();
        close();
      }}
    >
      {label}
    </button>
  );

  const fail = (fallback: string) => (e: unknown) => onError(errorText(e, fallback));
  const copy = (text: string) => void navigator.clipboard.writeText(text).catch(fail('That could not be copied.'));
  const hash = job.torrent.infoHash || job.torrent.gid;
  const items: React.ReactNode[] = [];
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({
    left: Math.max(8, Math.min(x, window.innerWidth - 238)),
    top: Math.max(8, Math.min(y, window.innerHeight - 60)),
    maxHeight: Math.max(120, window.innerHeight - 16),
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.scrollHeight;
    const w = el.offsetWidth || 230;
    const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    let top = y;
    if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - 8 - h);
    const maxHeight = Math.max(120, Math.min(window.innerHeight - 16, window.innerHeight - top - 8));
    setPos({ left, top, maxHeight });
  }, [x, y]);

  if (job.engine !== 'torrent') {
    items.push(item('Open its window', () => void api.openWindow(job.id).catch(fail('Its window could not be opened.'))));
    if (job.status !== 'pending') items.push(item('Labels…', () => onEditLabels(job)));
    if (job.status === 'done') items.push(item('Show in folder', () => void api.show(job.id).catch(fail('The folder could not be opened.'))));
    if (job.status === 'scheduled') items.push(item('Start now', () => void api.resume(job.id).catch(fail('It could not be started.'))));
    items.push(item('Copy link', () => copy(job.url)));
    if (job.pageUrl) items.push(item('Copy page address', () => copy(job.pageUrl)));
    if (job.status === 'queued') items.push(item('Take out of the line (pause)', () => void api.pause(job.id).catch(fail('It could not be paused.'))));
    if (job.status !== 'done' && job.status !== 'cancelled') items.push(item('Cancel download', () => void api.cancel(job.id).catch(fail('It could not be cancelled.')), { danger: true }));
    items.push(
      job.status === 'done'
        ? item('Remove from list (keeps the file)', () => void api.remove([job.id]).catch(fail('It could not be removed.')))
        : item('Remove from list', () => void api.remove([job.id]).catch(fail('It could not be removed.')), { danger: true }),
    );
  } else if (job.status === 'pending') {
    items.push(item('Open its window', () => void api.openWindow(job.id).catch(fail('Its window could not be opened.'))));
    items.push(item('Copy link', () => copy(job.url)));
    if (hash) items.push(item('Copy info hash', () => copy(hash)));
    items.push(item('Cancel download', () => void api.cancel(job.id).catch(fail('It could not be cancelled.')), { danger: true }));
    items.push(item('Remove from list', () => void api.remove([job.id]).catch(fail('It could not be removed.')), { danger: true }));
  } else {
    items.push(item('Open its window', () => void api.openWindow(job.id).catch(fail('Its window could not be opened.'))));
    items.push(item('Labels…', () => onEditLabels(job)));
    if (isRunning(job)) items.push(item('Pause', () => void api.pause(job.id).catch(fail('It could not be paused.'))));
    else if (job.status === 'paused') items.push(item('Resume', () => void api.resume(job.id).catch(fail('It could not be started.'))));
    else if (job.status === 'error' || job.status === 'cancelled') items.push(item('Retry', () => void api.resume(job.id).catch(fail('It could not be started.'))));
    if (job.status === 'queued') items.push(item('Force Start', () => void api.startNow(job.id).catch(fail('It could not be started.'))));
    items.push(
      item('Edit trackers…', () => onEditTrackers(job), {
        disabled: isRunning(job) || job.torrent.fetchingMetadata || job.phase === 'Checking…',
      }),
    );
    items.push(item('Open destination folder', () => void api.show(job.id).catch(fail('The folder could not be opened.'))));
    items.push(item('Copy link', () => copy(job.url)));
    if (hash) items.push(item('Copy info hash', () => copy(hash)));
    if (hash && !job.torrent.fetchingMetadata) {
      items.push(item('Export .torrent…', () => void api.torrentExport(job.id).catch(fail('The .torrent could not be saved.'))));
    }
    if (job.status === 'paused' || job.status === 'done') {
      items.push(
        item('Force recheck', () => void api.torrentRecheck(job.id).catch(fail('Could not recheck.')), {
          disabled: job.phase === 'Checking…',
        }),
      );
    }
    if (job.status === 'done' && job.torrent.seeding) {
      items.push(item('Force reannounce', () => void api.torrentReannounce(job.id).catch(fail('Could not re-announce.'))));
    }
    if (job.status !== 'done' && job.status !== 'cancelled') items.push(item('Cancel download', () => void api.cancel(job.id).catch(fail('It could not be cancelled.')), { danger: true }));
    items.push(
      job.status === 'done'
        ? item('Remove from list (keeps the file)', () => void api.remove([job.id]).catch(fail('It could not be removed.')))
        : item('Remove (keeps files)', () => void api.remove([job.id]).catch(fail('It could not be removed.')), { danger: true }),
    );
    if (hash) items.push(item('Remove and delete files…', () => onConfirmDelete(job), { danger: true }));
  }

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 40, maxHeight: pos.maxHeight, overflowY: 'auto' }}
      onClick={(e) => e.stopPropagation()}
    >
      {items}
    </div>
  );
}
