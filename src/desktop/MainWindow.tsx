import { useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import { UpdateNotices } from './AppUpdate';
import {
  api,
  bytes,
  clock,
  displayName,
  duration,
  errorText,
  host,
  isRunning,
  jobTypeText,
  kindOf,
  limitText,
  on,
  speed,
  timeLeft,
  type Job,
  type QueueState,
  type Settings,
  type StartRequest,
  type Status,
  type Tab,
  type ToolsStatus,
} from './api';
import { MainControls, TbButton, TitleBar, usePinned } from './TitleBar';
import { Lanes, Thumb } from './parts';
import { FileTile, Icon, type IconName } from './icons';
import { SettingsView } from './SettingsView';
import { TorrentPanel, TorrentsList } from './TorrentsView';
import { JobMenu } from './JobMenu';
import { BulkBar, ListToolbar, TriStateCheckbox } from './ListToolbar';
import {
  applyListTools,
  bulkTargets,
  categoryNames,
  filterByCategory,
  filterByTag,
  isSortKey,
  needsBulkConfirm,
  tagNames,
  type BulkAction,
  type SortKey,
} from './listTools';
import { LabelChips, LabelsDialog } from './LabelsDialog';
import { keepDialogFocus } from './dialogFocus';
import { SpeedLimitControl } from './SpeedLimitControl';

type View = 'all' | 'active' | 'paused' | 'scheduled' | 'failed' | 'saved' | 'torrents' | 'video' | 'audio' | 'file' | 'tabs' | 'grab' | 'settings';

const VIEW_TITLE: Record<View, string> = {
  all: 'Downloads',
  active: 'Downloading',
  paused: 'Paused',
  scheduled: 'Scheduled',
  failed: 'Failed',
  saved: 'Saved',
  torrents: 'Torrents',
  video: 'Videos',
  audio: 'Music',
  file: 'Files',
  tabs: 'Videos in my tabs',
  grab: 'Grab links',
  settings: 'Settings',
};

/** A native notification when a download finishes, when the webview lets us. */
function notify(title: string, body: string) {
  try {
    if (typeof Notification === 'undefined') return;
    const show = () => new Notification(title, { body });
    if (Notification.permission === 'granted') show();
    else if (Notification.permission !== 'denied') void Notification.requestPermission().then((p) => p === 'granted' && show());
  } catch {
    // this webview has no notifications
  }
}

function inView(j: Job, v: View): boolean {
  switch (v) {
    case 'active':
      return isRunning(j) || j.status === 'pending' || j.status === 'queued';
    case 'paused':
      return j.status === 'paused';
    case 'scheduled':
      return j.status === 'scheduled';
    case 'failed':
      return j.status === 'error';
    case 'saved':
      return j.status === 'done';
    case 'torrents':
      return j.engine === 'torrent';
    case 'video':
    case 'audio':
    case 'file':
      return j.engine !== 'torrent' && kindOf(j) === v;
    default:
      return true;
  }
}

export function MainWindow() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tabs, setTabs] = useState<Tab[] | null>(null);
  const [extOnline, setExtOnline] = useState(false);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [queueState, setQueueState] = useState<QueueState>({ manualHeld: false, scheduleHeld: false });
  const [view, setView] = useState<View>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>(() => {
    try {
      const saved = localStorage.getItem('spool.listSort');
      return isSortKey(saved) ? saved : 'newest';
    } catch {
      return 'newest';
    }
  });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState<{ action: 'cancel' | 'remove'; ids: string[]; unfinished: number } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [categoryScope, setCategoryScope] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState('');
  const [labelId, setLabelId] = useState<string | null>(null);
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [updatePromptDismissed, setUpdatePromptDismissed] = useState(false);
  const [confirmRetry, setConfirmRetry] = useState<Job | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [menuError, setMenuError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<Job | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [trackerEdit, setTrackerEdit] = useState<{ id: string; nonce: number } | null>(null);
  const [busyUpdate, setBusyUpdate] = useState(false);

  /** Runs something the person asked for, and says so when it didn't work. */
  const act = (p: Promise<unknown>, fallback = 'That did not work.') => {
    setMenuError('');
    void p.catch((e) => setMenuError(errorText(e, fallback)));
  };
  const request = (r: StartRequest) => act(api.request(r), 'The download could not be added.');

  useEffect(() => {
    void api.jobs().then(setJobs);
    void api.tabs().then((t) => t && setTabs(t));
    void api.extensionConnected().then(setExtOnline);
    void api.tools().then(setTools);
    void api.settings().then(setSettings);
    void api.queueState().then(setQueueState);
    void api.takeView().then((v) => {
      if (v) setView(v as View);
    });
    const clearListFilters = () => {
      setQuery('');
      setTagFilter('');
      setCategoryScope(null);
      setChecked(new Set());
      setBulkConfirm(null);
      setMenu(null);
    };
    const offs = [
      on<Job[]>('jobs', setJobs),
      on<Tab[]>('tabs', setTabs),
      on<{ connected: boolean }>('ext', (e) => setExtOnline(e.connected)),
      on<ToolsStatus>('tools', setTools),
      on<Settings>('settings', setSettings),
      on<QueueState>('queue-state', setQueueState),
      // "Show in main window" on a download's title bar
      on<string>('select-job', (id) => {
        clearListFilters();
        setView('all');
        setSelected(id);
      }),
      // files picked in a "Grab links" window: show them in Downloading
      on<string>('show-view', (v) => {
        clearListFilters();
        setView(v as View);
      }),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  // Dropping a .torrent file onto the window downloads the torrent's contents.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let dead = false;
    void getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'drop') {
          for (const p of event.payload.paths) {
            if (p.toLowerCase().endsWith('.torrent')) request({ url: p });
          }
        }
      })
      .then((un) => {
        if (dead) un();
        else stop = un;
      });
    return () => {
      dead = true;
      stop?.();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Clipboard URL watcher: when a new web address is copied, offer it in the paste box (only
  // when the box is empty, so it never overwrites what the person is typing).
  const lastClip = useRef('');
  useEffect(() => {
    let dead = false;
    const poll = async () => {
      try {
        const text = ((await navigator.clipboard.readText()) || '').trim();
        if (text && /^(https?:\/\/|magnet:\?)/i.test(text) && text !== lastClip.current && !paste) {
          lastClip.current = text;
          setPaste(text);
        }
      } catch {
        // clipboard not readable without focus/permission
      }
      if (!dead) setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      dead = true;
    };
  }, [paste]);

  // A notification when a download reaches done or error.
  const lastStatus = useRef<Map<string, Status>>(new Map());
  useEffect(() => {
    for (const j of jobs) {
      const before = lastStatus.current.get(j.id);
      if (before && before !== j.status && (j.status === 'done' || j.status === 'error')) {
        notify(j.status === 'done' ? 'Spool · saved' : 'Spool · failed', j.files[0] || j.title || j.url);
      }
      lastStatus.current.set(j.id, j.status);
    }
    for (const id of [...lastStatus.current.keys()]) {
      if (!jobs.some((j) => j.id === id)) lastStatus.current.delete(id);
    }
  }, [jobs]);

  // Escape closes whatever is open on top: the row menu, or a question (as "Not now").
  const escape = useRef(() => {});
  escape.current = () => {
    if (menu) setMenu(null);
    else if (labelId) setLabelId(null);
    else if (confirmRetry) setConfirmRetry(null);
    else if (askUpdate) skipUpdate();
    else if (bulkConfirm && !bulkBusy) setBulkConfirm(null);
    else if (confirmDelete && !deleting) setConfirmDelete(null);
  };
  useEffect(() => {
    const close = () => setMenu(null);
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest('.menu'))) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') escape.current();
    };
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const openView = (v: View) => {
    setCategoryScope(null);
    setTagFilter('');
    setQuery('');
    setChecked(new Set());
    setBulkConfirm(null);
    setView(v);
  };

  const openTrackers = (job: Job) => {
    openView('torrents');
    setSelected(job.id);
    setTrackerEdit((t) => ({ id: job.id, nonce: (t?.nonce ?? 0) + 1 }));
    requestAnimationFrame(() => document.querySelector('.tbottom')?.scrollIntoView({ block: 'nearest' }));
  };

  const visible = useMemo(() => jobs.filter((j) => j.status !== 'pending' || view === 'active'), [jobs, view]);
  const counts = useMemo(() => {
    const c: Partial<Record<View, number>> = {};
    for (const v of ['paused', 'failed', 'video', 'audio', 'file', 'scheduled'] as View[]) {
      c[v] = visible.filter((j) => inView(j, v)).length;
    }
    return c;
  }, [visible]);
  const categoryOptions = useMemo(() => categoryNames(visible), [visible]);
  const uncategorisedCount = useMemo(() => visible.filter((j) => !(j.category || '').trim()).length, [visible]);
  const scopeJobs = useMemo(
    () => (categoryScope !== null ? filterByCategory(visible, categoryScope) : visible.filter((j) => inView(j, view))),
    [visible, view, categoryScope],
  );
  const availableTags = useMemo(() => tagNames(scopeJobs), [scopeJobs]);
  const viewJobs = useMemo(() => filterByTag(scopeJobs, tagFilter), [scopeJobs, tagFilter]);
  const list = useMemo(() => applyListTools(viewJobs, query, sort), [viewJobs, query, sort]);
  const ticked = useMemo(() => list.filter((j) => checked.has(j.id)), [list, checked]);

  // A new section starts with a fresh search and no ticks. Sort is kept across sections.
  useEffect(() => {
    setQuery('');
    setTagFilter('');
    setChecked(new Set());
    setBulkConfirm(null);
  }, [view, categoryScope]);

  useEffect(() => {
    if (!tagFilter) return;
    const matched = availableTags.find((tag) => tag.toLowerCase() === tagFilter.toLowerCase());
    if (!matched) setTagFilter('');
    else if (matched !== tagFilter) setTagFilter(matched);
  }, [availableTags, tagFilter]);

  useEffect(() => {
    if (categoryScope === null) return;
    if (categoryScope === '' ? uncategorisedCount === 0 : !categoryOptions.some((name) => name.toLowerCase() === categoryScope.toLowerCase())) {
      setCategoryScope(null);
    }
  }, [categoryOptions, categoryScope, uncategorisedCount]);

  // A job moving out of this section, or a search hiding it, cannot stay ticked.
  useEffect(() => {
    setChecked((prev) => {
      if (prev.size === 0) return prev;
      const shown = new Set(list.map((j) => j.id));
      const next = new Set([...prev].filter((id) => shown.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [list]);

  // "Clear finished": what this view shows that is over (saved, failed or cancelled). Files stay.
  const finishedHere = list.filter((j) => j.status === 'done' || j.status === 'error' || j.status === 'cancelled');
  const sel = list.find((j) => j.id === selected) || list[0] || null;
  const allTicked = list.length > 0 && list.every((j) => checked.has(j.id));
  const someTicked = list.some((j) => checked.has(j.id));

  const changeQuery = (next: string) => {
    setQuery(next);
    setChecked(new Set());
  };
  const changeTag = (next: string) => {
    setTagFilter(next);
    setChecked(new Set());
  };
  const clearFilters = () => {
    changeQuery('');
    changeTag('');
  };
  const changeSort = (next: SortKey) => {
    setSort(next);
    try {
      localStorage.setItem('spool.listSort', next);
    } catch {
      // the choice simply won't survive a restart
    }
  };
  const toggleChecked = (id: string) => {
    setMenu(null);
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAllTicked = () => {
    setMenu(null);
    setChecked((prev) => {
      const all = list.length > 0 && list.every((j) => prev.has(j.id));
      const next = new Set(prev);
      for (const j of list) {
        if (all) next.delete(j.id);
        else next.add(j.id);
      }
      return next;
    });
  };

  async function performBulk(action: BulkAction, targets: Job[]) {
    const ids = targets.map((j) => j.id);
    if (action === 'remove') {
      await api.remove(ids);
      setChecked((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      return;
    }
    const results = await Promise.allSettled(
      ids.map((id) => {
        if (action === 'pause') return api.pause(id);
        if (action === 'resume') return api.resume(id);
        if (action === 'cancel') return api.cancel(id);
        return jobs.find((j) => j.id === id)?.status === 'scheduled' ? api.resume(id) : api.startNow(id);
      }),
    );
    if (action === 'cancel') {
      const done = ids.filter((_, i) => results[i].status === 'fulfilled');
      setChecked((prev) => new Set([...prev].filter((id) => !done.includes(id))));
    }
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  function bulkAction(action: BulkAction) {
    const targets = bulkTargets(action, ticked);
    if (targets.length === 0) return;
    if ((action === 'cancel' || action === 'remove') && needsBulkConfirm(action, targets)) {
      setBulkConfirm({
        action,
        ids: targets.map((j) => j.id),
        unfinished: targets.filter((j) => !['done', 'error', 'cancelled'].includes(j.status)).length,
      });
      return;
    }
    act(performBulk(action, targets), 'Those downloads could not be changed.');
  }

  function confirmBulk() {
    if (!bulkConfirm) return;
    const ids = new Set(bulkConfirm.ids);
    const targets = jobs.filter((j) => ids.has(j.id));
    if (targets.length === 0) {
      setBulkConfirm(null);
      return;
    }
    setBulkBusy(true);
    act(
      performBulk(bulkConfirm.action, targets).finally(() => {
        setBulkBusy(false);
        setBulkConfirm(null);
      }),
      'Those downloads could not be changed.',
    );
  }

  // The title row's one finding: what's moving, how long, and what needs you.
  const moving = jobs.filter((j) => j.status === 'downloading' || j.status === 'starting');
  const sized = moving.every((j) => j.size > 0);
  const saving = jobs.filter((j) => j.status === 'saving').length;
  const left = moving.reduce((n, j) => n + Math.max(0, j.size - j.downloaded), 0);
  const rate = moving.reduce((n, j) => n + j.speed, 0);
  const failed = jobs.filter((j) => j.status === 'error').length;
  const inLine = jobs.filter((j) => j.status === 'queued').length;
  const scheduledNext = jobs.filter((j) => j.status === 'scheduled' && j.startAt).sort((a, b) => (a.startAt || 0) - (b.startAt || 0))[0];

  // Title bar: what's running overall, and quick controls for all of it.
  const running = jobs.filter(isRunning);
  const runningSize = running.reduce((n, j) => n + j.size, 0);
  const overall = runningSize > 0 ? running.reduce((n, j) => n + Math.min(j.downloaded, j.size), 0) / runningSize : 0;
  // (torrents have limits of their own, in Settings)
  const limitable = running.filter((j) => j.engine !== 'torrent');
  const allLimited = limitable.length > 0 && limitable.every((j) => j.limitKbps > 0);
  const [pinned, togglePinned] = usePinned();
  const limitLabel = settings ? limitText(settings.speedLimitKbps) : '';

  const streamTabs = (tabs || []).filter((t) => t.streams.length > 0).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.audible) - Number(a.audible));
  // "Not now" is remembered for that version; Settings still offers it.
  const askUpdate = Boolean(tools?.updateAvailable && settings && settings.skippedYtdlpVersion !== tools.latestYtdlp && !updatePromptDismissed && (!tools.busy || busyUpdate));
  const skipUpdate = () => {
    if (busyUpdate) return;
    setUpdatePromptDismissed(true);
    if (tools?.latestYtdlp) act(api.patchSettings({ skippedYtdlpVersion: tools.latestYtdlp }));
  };

  async function submitPaste(e: React.FormEvent, mode: 'video' | 'audio' = 'video') {
    e.preventDefault();
    // Windows' "Copy as path" wraps the path in quotes; strip them.
    const url = paste.trim().replace(/^"|"$/g, '').trim();
    // A web address, a magnet: link, or a .torrent file path (which starts the torrent).
    if (!/^https?:\/\//i.test(url) && !/^magnet:/i.test(url) && !/\.torrent$/i.test(url)) {
      setPasteError('Paste a web address (http:// or https://), a magnet: link, or a .torrent file path');
      return;
    }
    setPasteError('');
    try {
      await api.request({ url, mode });
      setPaste('');
    } catch (err) {
      setPasteError(errorText(err, 'The download could not be added.'));
    }
  }

  async function addTorrentFile() {
    const picked = await open({ multiple: false, filters: [{ name: 'Torrent file', extensions: ['torrent'] }] });
    if (typeof picked === 'string') await api.request({ url: picked });
  }

  function primaryAction(j: Job): { label: string; due?: boolean; run: () => void } {
    if (j.status === 'pending') return { label: 'Open', run: () => act(api.openWindow(j.id)) };
    if (isRunning(j)) return { label: 'Pause', run: () => act(api.pause(j.id)) };
    if (j.status === 'queued') return { label: 'Start now', run: () => act(api.startNow(j.id)) };
    if (j.status === 'paused') return { label: 'Resume', due: true, run: () => act(api.resume(j.id)) };
    if (j.status === 'scheduled') return { label: 'Change time', run: () => act(api.openWindow(j.id)) };
    // offered only when a newer yt-dlp really exists; otherwise a failed download gets a plain Retry
    if (j.status === 'error' && j.needsUpdate && tools?.updateAvailable) return { label: 'Update & retry', due: true, run: () => setConfirmRetry(j) };
    if (j.status === 'error' || j.status === 'cancelled') return { label: 'Retry', due: j.status === 'error', run: () => act(api.resume(j.id)) };
    if (kindOf(j) === 'file') return { label: 'Open', run: () => act(api.open(j.id)) };
    return { label: 'Play', run: () => act(api.open(j.id)) };
  }

  // (a message about something in another section would only confuse here)
  const go = (v: View) => {
    setMenuError('');
    setPasteError('');
    openView(v);
  };

  const searching = query.trim().length > 0;
  const hasFilters = searching || tagFilter !== '';
  const countText = (noun: 'download' | 'torrent') => {
    const plural = `${noun}s`;
    return searching
      ? `${list.length} of ${viewJobs.length} ${viewJobs.length === 1 ? noun : plural}`
      : `${list.length} ${list.length === 1 ? noun : plural}`;
  };
  const downloadCount = countText('download');
  const torrentCount = countText('torrent');
  const bulkAllUnfinished = Boolean(bulkConfirm && bulkConfirm.unfinished === bulkConfirm.ids.length);
  const labelJob = labelId ? (jobs.find((j) => j.id === labelId) ?? null) : null;
  const listBar = (
    <>
      <ListToolbar
        query={query}
        onQuery={changeQuery}
        sort={sort}
        onSort={changeSort}
        noun={view === 'torrents' ? 'torrents' : 'downloads'}
        tag={tagFilter}
        tags={availableTags}
        onTag={changeTag}
      />
      {ticked.length > 0 && <BulkBar selected={ticked} onAction={bulkAction} onClear={() => setChecked(new Set())} />}
    </>
  );

  // Counts only on the queues that need you: paused (to resume) and failed (to retry).
  const nav = (v: View, icon: IconName, label: string, count?: number, act?: boolean) => (
    <button key={v} aria-current={categoryScope === null && view === v ? 'page' : undefined} onClick={() => go(v)}>
      <Icon name={icon} />
      <span className="lbl">{label}</span>
      {count ? <span className={`count num ${act ? 'act' : ''}`}>{count}</span> : null}
    </button>
  );

  const openCategory = (name: string) => {
    setMenuError('');
    setPasteError('');
    setView('all');
    setCategoryScope(name);
    setTagFilter('');
  };

  return (
    <div className="shell">
      <TitleBar
        lead={<span className="tb-name">Spool</span>}
        middle={
          <>
            {running.length > 0 && (
              <button className="tb-chip num" onClick={() => openView('active')} title="Show what's downloading">
                <span className="tb-meter">
                  <i style={{ width: `${Math.round(overall * 100)}%` }} />
                </span>
                {running.length} downloading{rate > 0 ? ` · ${speed(rate)}` : ''}
              </button>
            )}
            {limitable.length > 0 && settings && (
              <button
                className={`tb-chip ${allLimited ? 'lit' : ''}`}
                onClick={() => act(Promise.all(limitable.map((j) => api.setLimit(j.id, !allLimited))))}
                title={allLimited ? 'Let these downloads go at full speed' : `Limit each running download to ${limitLabel}`}
              >
                {allLimited ? `Limited to ${limitLabel}` : 'Full speed'}
              </button>
            )}
            <button className="tb-chip" onClick={() => (extOnline ? openView('tabs') : act(api.openStore()))} title={extOnline ? 'The browser extension is connected' : 'Add the Spool extension to Chrome or Edge'}>
              <span className={`dot ${extOnline ? '' : 'off'}`} />
              {extOnline ? 'Browser connected' : 'Browser not connected'}
            </button>
            {queueState.scheduleHeld && <span className="tb-chip lit" title="A pause window in the speed schedule is active">Quiet hours</span>}
            {settings && <SpeedLimitControl settings={settings} onError={setMenuError} />}
          </>
        }
        actions={
          <>
            {queueState.manualHeld ? (
              <TbButton icon="play" label="Resume all" onClick={() => act(api.resumeAllJobs(), 'The held downloads could not be resumed.')} />
            ) : running.length > 0 ? (
              <TbButton icon="pause" label="Pause all" onClick={() => act(api.pauseAllJobs(), 'The downloads could not be paused.')} />
            ) : null}
            <TbButton icon="pin" label={pinned ? 'Stop keeping on top' : 'Keep on top of other windows'} on={pinned} onClick={togglePinned} />
          </>
        }
        controls={<MainControls />}
      />
    <div className="app">
      <aside className="side" aria-label="Spool">
        <nav className="nav">
          {nav('all', 'downloads', 'Downloads')}
          {nav('active', 'active', 'Downloading')}
          {nav('paused', 'paused', 'Paused', counts.paused, false)}
          {nav('scheduled', 'scheduled', 'Scheduled')}
          {nav('failed', 'failed', 'Failed', counts.failed, true)}
          {nav('saved', 'saved', 'Saved')}
          {nav('torrents', 'torrents', 'Torrents')}
          <div className="navgroup">Kind</div>
          {nav('file', 'files', 'Files')}
          {nav('audio', 'music', 'Music')}
          {nav('video', 'video', 'Videos')}
          {(categoryOptions.length > 0 || uncategorisedCount > 0) && (
            <>
              <div className="navgroup">Categories</div>
              {uncategorisedCount > 0 && (
                <button aria-current={categoryScope === '' ? 'page' : undefined} onClick={() => openCategory('')}>
                  <Icon name="tag" />
                  <span className="lbl">Uncategorised</span>
                  <span className="count num">{uncategorisedCount}</span>
                </button>
              )}
              {categoryOptions.map((name) => (
                <button
                  key={name}
                  aria-current={categoryScope !== null && categoryScope.toLowerCase() === name.toLowerCase() ? 'page' : undefined}
                  title={name}
                  onClick={() => openCategory(name)}
                >
                  <Icon name="tag" />
                  <span className="lbl">{name}</span>
                  <span className="count num">
                    {visible.filter((j) => (j.category || '').toLowerCase() === name.toLowerCase()).length}
                  </span>
                </button>
              ))}
            </>
          )}
          <div className="navgroup">Browser</div>
          {nav('tabs', 'tabs', 'Videos in my tabs')}
          {nav('grab', 'grab', 'Grab links')}
        </nav>
        <nav className="nav foot">{nav('settings', 'settings', 'Settings')}</nav>
      </aside>

      <div className="mainpane">
        <header className="top">
          <div className="paste">
            <form onSubmit={(e) => void submitPaste(e)}>
              <Icon name="link" />
              <input aria-label="Paste a link to download" placeholder="Paste any link to download" value={paste} onChange={(e) => setPaste(e.target.value)} />
              {paste && (
                <>
                  <button type="submit" className="go">Download</button>
                  <button type="button" className="go" onClick={(e) => void submitPaste(e, 'audio')}>Audio</button>
                </>
              )}
            </form>
          </div>
        </header>

        <div className="scroll">
          <main className="canvas">
            {pasteError && (
              <div className="notice warn" role="alert">
                <div className="txt">
                  <b>{pasteError}</b>
                </div>
                <button className="btn text" onClick={() => setPasteError('')}>
                  Dismiss
                </button>
              </div>
            )}
            {menuError && (
              <div className="notice warn" role="alert">
                <div className="txt">
                  <b>{menuError}</b>
                </div>
                <button className="btn text" onClick={() => setMenuError('')}>
                  Dismiss
                </button>
              </div>
            )}
            {view === 'settings' ? (
              settings && <SettingsView settings={settings} tools={tools} extOnline={extOnline} />
            ) : (
              <>
                <div className="titlerow">
                  <div>
                    <h1>{categoryScope !== null ? (categoryScope === '' ? 'Uncategorised' : categoryScope) : VIEW_TITLE[view]}</h1>
                    <p className="finding num">
                      {moving.length || saving ? (
                        <>
                          <b>{moving.length} downloading</b>
                          {saving ? `, ${saving} finishing` : ''}
                          {moving.length && sized
                            ? ` · ${bytes(left)} left${rate > 0 ? ` at ${speed(rate)}, about ${duration(left / rate)}` : ''}`
                            : rate > 0
                              ? ` · ${speed(rate)}`
                              : ''}
                        </>
                      ) : scheduledNext ? (
                        <>Nothing downloading · next starts {clock(scheduledNext.startAt || 0)}</>
                      ) : (
                        <>Nothing downloading right now · files go to {settings?.downloadDir || 'Downloads\\Spool'}</>
                      )}
                      {inLine ? ` · ${inLine} waiting their turn` : ''}
                      {failed ? (
                        <>
                          {' · '}
                          <span className="bad">{failed} failed</span>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="actions">
                    {view === 'torrents' && (
                      <button className="btn" onClick={() => act(addTorrentFile(), 'The torrent could not be added.')} title="Pick a .torrent file to download">
                        <Icon name="plus" />
                        Add .torrent file
                      </button>
                    )}
                    {view !== 'grab' && (
                      <button className="btn" onClick={() => openView('grab')} title="List the files on a page open in your browser and pick which to download">
                        <Icon name="grab" />
                        Grab links
                      </button>
                    )}
                    <button className="btn" onClick={() => act(api.openFolder())}>
                      <Icon name="folder" />
                      Open folder
                    </button>
                    <button className="btn primary" onClick={() => document.querySelector<HTMLInputElement>('.paste input')?.focus()}>
                      <Icon name="plus" />
                      New download
                    </button>
                  </div>
                </div>

                <UpdateNotices jobs={jobs} />
                {tools?.checking && (
                  <div className="notice" role="status">
                    <span className="spin" />
                    <div className="txt">
                      <b>Checking for updates…</b>
                      <span>Seeing whether a newer yt-dlp is out. Nothing is installed without asking you.</span>
                    </div>
                  </div>
                )}
                {tools && !tools.ready && tools.missing.length > 0 && (tools.busy || jobs.some((j) => j.engine === 'ytdlp' && j.status !== 'done')) && (
                  <div className="notice warn">
                    <div className="txt">
                      <b>{tools.busy ? tools.message : 'Set up video downloads'}</b>
                      <span>
                        {tools.busy
                          ? 'This happens once.'
                          : `YouTube and other video sites need ${tools.missing.join(', ')}. Plain files already work.`}
                      </span>
                    </div>
                    {!tools.busy && (
                      <button className="btn primary" onClick={() => act(api.setupTools(), 'The setup did not finish.')}>
                        Set up now
                      </button>
                    )}
                  </div>
                )}
                {tools?.ready && tools.busy && (
                  <div className="notice" role="status">
                    <span className="spin" />
                    <div className="txt">
                      <b>{tools.message}</b>
                    </div>
                  </div>
                )}

                <div className={`cols ${view === 'tabs' || view === 'grab' || view === 'torrents' ? 'single' : ''}`}>
                  <div>
                    {view === 'torrents' ? (
                      <>
                        <div className="listhead">
                          <h2>All torrents</h2>
                          <div className="listtools">
                            <span className="meta num">{torrentCount}</span>
                          </div>
                        </div>
                        {listBar}
                        {list.length === 0 && hasFilters && scopeJobs.length > 0 ? (
                          <div className="empty">
                            <b>{searching ? `No torrents match “${query.trim()}”` : `No torrents tagged “${tagFilter}”`}</b>
                            <button className="btn sm" onClick={clearFilters}>
                              {tagFilter ? 'Clear filters' : 'Clear search'}
                            </button>
                          </div>
                        ) : (
                          <TorrentsList
                            jobs={list}
                            selectedId={sel?.id ?? null}
                            onSelect={setSelected}
                            onError={setMenuError}
                            checkedIds={checked}
                            onToggleChecked={toggleChecked}
                            onToggleAll={toggleAllTicked}
                            onMenu={(job, x, y) => {
                              setSelected(job.id);
                              setMenu({ id: job.id, x, y });
                            }}
                          />
                        )}
                      </>
                    ) : view === 'grab' ? (
                      <GrabTabsView tabs={tabs} extOnline={extOnline} act={act} />
                    ) : view === 'tabs' ? (
                      <TabsView tabs={tabs} extOnline={extOnline} request={request} act={act} />
                    ) : (
                      <>
                        {view === 'all' && categoryScope === null && streamTabs.length > 0 && <BrowserStrip tabs={streamTabs.slice(0, 3)} total={streamTabs.length} request={request} onMore={() => openView('tabs')} />}
                        <div className="listhead">
                          <h2>{categoryScope !== null ? (categoryScope === '' ? 'Uncategorised' : categoryScope) : view === 'all' ? 'All downloads' : VIEW_TITLE[view]}</h2>
                          <div className="listtools">
                            <span className="meta num">{downloadCount}</span>
                            {finishedHere.length > 0 && (
                              <button
                                className="btn sm"
                                title="Take saved, failed and cancelled downloads off this list. The files stay in your folder."
                                onClick={() => act(api.remove(finishedHere.map((j) => j.id)))}
                              >
                                <Icon name="check" />
                                Clear finished ({finishedHere.length})
                              </button>
                            )}
                          </div>
                        </div>
                        {listBar}
                        {list.length === 0 ? (
                          hasFilters && scopeJobs.length > 0 ? (
                            <div className="empty">
                              <b>{searching ? `No downloads match “${query.trim()}”` : `No downloads tagged “${tagFilter}”`}</b>
                              <button className="btn sm" onClick={clearFilters}>
                                {tagFilter ? 'Clear filters' : 'Clear search'}
                              </button>
                            </div>
                          ) : (
                            <div className="empty">
                              <b>{categoryScope !== null ? 'Nothing here' : view === 'all' ? 'No downloads yet' : `Nothing here`}</b>
                              {categoryScope !== null
                                ? 'Downloads show up here when they have this label.'
                                : view === 'all'
                                  ? 'Paste any link above, or let your browser hand over a download.'
                                  : 'Downloads show up here when they reach this state.'}
                            </div>
                          )
                        ) : (
                          <table className="list">
                            <thead>
                              <tr>
                                <th className="checkcol">
                                  <TriStateCheckbox
                                    checked={allTicked}
                                    indeterminate={someTicked && !allTicked}
                                    onChange={toggleAllTicked}
                                    label="Select all shown downloads"
                                  />
                                </th>
                                <th>Name</th>
                                <th className="num c-size">Size</th>
                                <th className="num c-time">Time left</th>
                                <th>
                                  <span className="sr">Actions</span>
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {list.map((j) => {
                                const a = primaryAction(j);
                                return (
                                  <tr
                                    key={j.id}
                                    className={`row ${sel?.id === j.id ? 'sel' : ''} ${checked.has(j.id) ? 'checked' : ''}`}
                                    tabIndex={0}
                                    onClick={() => setSelected(j.id)}
                                    onDoubleClick={() => act(api.openWindow(j.id))}
                                    onContextMenu={(e) => {
                                      e.preventDefault();
                                      setSelected(j.id);
                                      setMenu({ id: j.id, x: e.clientX, y: e.clientY + 4 });
                                    }}
                                    onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && act(api.openWindow(j.id))}
                                  >
                                    <td
                                      className="checkcol"
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                    >
                                      <TriStateCheckbox
                                        checked={checked.has(j.id)}
                                        onChange={() => toggleChecked(j.id)}
                                        label={`Select ${displayName(j)}`}
                                      />
                                    </td>
                                    <td>
                                      <div className="who">
                                        <Thumb job={j} />
                                        <div style={{ minWidth: 0 }}>
                                          <div className="name">{displayName(j)}</div>
                                          <RowMiddle job={j} />
                                        </div>
                                      </div>
                                    </td>
                                    <td className="num two c-size">
                                      <SizeCell job={j} />
                                    </td>
                                    <td className="num two c-time">
                                      <TimeCell job={j} />
                                    </td>
                                    <td className="act" onDoubleClick={(e) => e.stopPropagation()}>
                                      <div>
                                        <button
                                          className={`btn sm ${a.due ? 'due' : ''}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            a.run();
                                          }}
                                        >
                                          {a.label}
                                        </button>
                                        <button
                                          className="icon-btn"
                                          aria-label="More actions"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                            setMenu({ id: j.id, x: Math.max(8, r.right - 230), y: r.bottom + 4 });
                                          }}
                                        >
                                          <Icon name="more" />
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </>
                    )}
                  </div>
                  {view === 'torrents' && sel && (
                    <section className="panel tbottom" aria-label="Selected torrent">
                      <TorrentPanel
                        job={sel}
                        settings={settings}
                        editTrackersRequest={trackerEdit?.id === sel.id ? trackerEdit.nonce : undefined}
                        onEditTrackersConsumed={() => setTrackerEdit(null)}
                      />
                    </section>
                  )}
                  {view !== 'tabs' && view !== 'grab' && view !== 'torrents' && sel && (
                    <Rail job={sel} updateReady={Boolean(tools?.updateAvailable)} onRetryUpdate={() => setConfirmRetry(sel)} act={act} />
                  )}
                </div>
              </>
            )}
          </main>
        </div>
      </div>

      {menu && (() => {
        const job = jobs.find((j) => j.id === menu.id);
        return job ? (
          <JobMenu
            job={job}
            x={menu.x}
            y={menu.y}
            close={() => setMenu(null)}
            onError={(message) => setMenuError(message)}
            onEditTrackers={openTrackers}
            onEditLabels={(j) => setLabelId(j.id)}
            onConfirmDelete={(j) => setConfirmDelete(j)}
          />
        ) : null;
      })()}

      {labelJob && <LabelsDialog job={labelJob} categories={categoryOptions} close={() => setLabelId(null)} />}

      {confirmDelete && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="del-h">
          <div className="dialog">
            <h2 id="del-h">Delete torrent files?</h2>
            <p>
              Remove “{displayName(confirmDelete)}” and delete its downloaded files? This cannot be undone.
            </p>
            <div className="buttons">
              <button className="btn" autoFocus disabled={deleting} onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <span className="spacer" />
              <button
                className="btn text danger"
                disabled={deleting}
                onClick={() => {
                  const id = confirmDelete.id;
                  setDeleting(true);
                  void api.removeTorrentWithFiles(id).then(
                    () => {
                      setDeleting(false);
                      setConfirmDelete(null);
                    },
                    (e) => {
                      setDeleting(false);
                      setConfirmDelete(null);
                      setMenuError(typeof e === 'string' ? e : 'The torrent could not be removed.');
                    },
                  );
                }}
              >
                {deleting ? 'Deleting…' : 'Delete files'}
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkConfirm && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="bulk-h">
          <div className="dialog" onKeyDown={keepDialogFocus}>
            <h2 id="bulk-h">
              {bulkConfirm.action === 'cancel'
                ? bulkConfirm.ids.length === 1
                  ? 'Cancel this download?'
                  : `Cancel ${bulkConfirm.ids.length} downloads?`
                : bulkConfirm.ids.length === 1
                  ? 'Remove this download from the list?'
                  : `Remove ${bulkConfirm.ids.length} downloads from the list?`}
            </h2>
            <p>
              {bulkConfirm.action === 'cancel'
                ? 'These downloads will be cancelled and any unfinished progress may be lost. Completed files already saved stay in your folder.'
                : bulkAllUnfinished
                  ? bulkConfirm.ids.length === 1
                    ? 'This download is unfinished. Removing it will cancel it and its progress may be lost. Files already saved stay in your folder.'
                    : 'These downloads are unfinished. Removing them will cancel those downloads and their progress may be lost. Completed files already saved stay in your folder.'
                  : 'Some of these are unfinished. Removing them will cancel those downloads and their progress may be lost. Completed files already saved stay in your folder.'}
            </p>
            <div className="buttons">
              <button className="btn" autoFocus disabled={bulkBusy} onClick={() => setBulkConfirm(null)}>
                Back
              </button>
              <span className="spacer" />
              <button className="btn text danger" disabled={bulkBusy} onClick={confirmBulk}>
                {bulkBusy
                  ? bulkConfirm.action === 'remove'
                    ? 'Removing…'
                    : 'Cancelling…'
                  : bulkConfirm.action === 'remove'
                    ? 'Remove from list'
                    : 'Cancel downloads'}
              </button>
            </div>
          </div>
        </div>
      )}

      {askUpdate && tools && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="upd-h">
          <div className="dialog">
            <h2 id="upd-h">A newer yt-dlp is available</h2>
            <p className="num">
              yt-dlp is what keeps YouTube and other video sites working. Yours is {tools.ytdlpVersion}; the newest is {tools.latestYtdlp}.
            </p>
            <p>Update it now? It takes a few seconds and doesn't touch your downloads.</p>
            <div className="buttons">
              <button className="btn text" autoFocus disabled={busyUpdate} onClick={skipUpdate}>
                Not now
              </button>
              <button
                className="btn primary"
                disabled={busyUpdate}
                onClick={() => {
                  setBusyUpdate(true);
                  act(
                    api.updateTools().finally(() => {
                      setBusyUpdate(false);
                      setUpdatePromptDismissed(true);
                    }),
                    'yt-dlp could not be updated.'
                  );
                }}
              >
                {busyUpdate ? 'Updating…' : 'Update'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmRetry && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="retry-h">
          <div className="dialog">
            <h2 id="retry-h">Update yt-dlp and try again?</h2>
            <p>{confirmRetry.error}</p>
            <p className="num">
              Spool will update yt-dlp{tools?.latestYtdlp ? ` to ${tools.latestYtdlp}` : ''} and then start this download again.
            </p>
            <div className="buttons">
              <button className="btn text" autoFocus onClick={() => setConfirmRetry(null)}>
                Not now
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  const id = confirmRetry.id;
                  setConfirmRetry(null);
                  act(api.updateAndRetry(id), 'yt-dlp could not be updated.');
                }}
              >
                Update and retry
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

function RowMiddle({ job: j }: { job: Job }) {
  const site = host(j.pageUrl || j.url);
  const what = jobTypeText(j);
  if (isRunning(j)) {
    const busy = !(j.size > 0) || j.status === 'saving' || j.status === 'starting';
    return (
      <>
        <div className="sub">
          {site} · {what} · {j.phase}
        </div>
        <div className={`track ${busy ? 'busy' : ''}`}>
          <i style={{ width: `${(j.fraction * 100).toFixed(1)}%` }} />
        </div>
      </>
    );
  }
  if (j.status === 'paused')
    return (
      <>
        <div className="sub">
          {site} · {what} · {j.phase === 'Paused' ? 'Paused by you' : j.phase}
        </div>
        <div className="track paused">
          <i style={{ width: `${(j.fraction * 100).toFixed(1)}%` }} />
        </div>
      </>
    );
  if (j.status === 'error')
    return (
      <>
        <div className="sub">
          {site} · {what}
        </div>
        <div className="why">{j.error}</div>
      </>
    );
  if (j.status === 'pending')
    return (
      <div className="sub">
        {site} · Waiting for you to start it
      </div>
    );
  if (j.status === 'queued')
    return (
      <div className="sub">
        {site} · {what} · Waiting its turn
      </div>
    );
  return (
    <div className="sub">
      {site} · {what}
      {j.status === 'cancelled' ? ' · Cancelled' : ''}
    </div>
  );
}

function SizeCell({ job: j }: { job: Job }) {
  if (j.status === 'error' && !j.downloaded) return <span className="lo">—</span>;
  if (j.status !== 'done' && j.downloaded > 0 && j.size > j.downloaded)
    return (
      <>
        {bytes(j.downloaded)}
        <div className="lo">of {bytes(j.size)}</div>
      </>
    );
  // (a size nobody told: at least what has arrived so far)
  const known = j.size || j.downloaded;
  return <>{known ? bytes(known) : <span className="lo">—</span>}</>;
}

function TimeCell({ job: j }: { job: Job }) {
  if (j.status === 'downloading' && (j.speed > 0 || j.downloaded > 0))
    return (
      <>
        {duration(timeLeft(j))}
        <div className="lo">{speed(j.speed)}</div>
      </>
    );
  if (isRunning(j)) return <span className="lo">{j.status === 'saving' ? 'Finishing' : 'Starting'}</span>;
  if (j.status === 'paused') return <span className="lo">Paused</span>;
  if (j.status === 'pending') return <span className="lo">Waiting</span>;
  if (j.status === 'queued') return <span className="lo">In line</span>;
  if (j.status === 'scheduled') return <span className="pill neu">{clock(j.startAt || 0)}</span>;
  if (j.status === 'error') return <span className="pill neg">Failed</span>;
  if (j.status === 'cancelled') return <span className="lo">Cancelled</span>;
  return <span className="lo">{clock(j.finishedAt || j.startedAt)}</span>;
}

type Act = (p: Promise<unknown>, fallback?: string) => void;

function Rail({ job: j, updateReady, onRetryUpdate, act }: { job: Job; updateReady: boolean; onRetryUpdate: () => void; act: Act }) {
  const kind = kindOf(j);
  const opt = j.options.find((o) => o.id === j.optionId);
  const pct = j.size ? Math.min(1, j.downloaded / j.size) : j.status === 'done' ? 1 : 0;
  return (
    <aside className="panel rail" aria-label="Selected download">
      <Thumb job={j} className="hero" big />
      <div className="nm">{displayName(j)}</div>
      <div className="sub">
        {host(j.pageUrl || j.url)}
        {opt ? ` · ${opt.label}` : ''}
        {j.duration ? ` · ${duration(j.duration)}` : ''}
      </div>
      <LabelChips job={j} />
      {(j.size > 0 || isRunning(j)) && j.status !== 'pending' && (
        <>
          <div className="big num">
            <span className="pct">{Math.floor(pct * 100)}%</span>
            <span className="of">{j.size ? `${bytes(j.downloaded)} of ${bytes(j.size)}` : bytes(j.downloaded)}</span>
          </div>
          <div className={`track ${j.status === 'paused' ? 'paused' : ''} ${j.status === 'done' ? 'done' : ''}`}>
            <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
          </div>
        </>
      )}
      {j.parts.length > 1 && j.status !== 'done' && <Lanes job={j} />}
      {j.status === 'error' && <div className="errbox">{j.error}</div>}
      <dl className="kv num">
        <div>
          <dt>Saving to</dt>
          <dd title={j.dir}>{j.dir}</dd>
        </div>
        <div>
          <dt>Link</dt>
          <dd title={j.url}>{j.url.replace(/^https?:\/\//, '')}</dd>
        </div>
        <div>
          <dt>{j.status === 'scheduled' ? 'Starts' : 'Added'}</dt>
          <dd>{clock(j.status === 'scheduled' ? j.startAt || 0 : j.startedAt)}</dd>
        </div>
        {j.status === 'downloading' && j.speed > 0 && (
          <div>
            <dt>Time left</dt>
            <dd>{duration(timeLeft(j))}</dd>
          </div>
        )}
        {kind === 'file' && j.engine === 'http' && j.status !== 'done' && (
          <div>
            <dt>Can resume</dt>
            <dd>{j.resumable ? 'Yes' : 'No, starts over'}</dd>
          </div>
        )}
      </dl>
      <div className="railacts">
        {isRunning(j) ? (
          <button className="btn" onClick={() => act(api.pause(j.id))}>
            Pause
          </button>
        ) : j.status === 'queued' ? (
          <button className="btn" onClick={() => act(api.startNow(j.id))}>
            Start now
          </button>
        ) : j.status === 'paused' || (j.status === 'error' && !(j.needsUpdate && updateReady)) || j.status === 'cancelled' ? (
          <button className="btn" onClick={() => act(api.resume(j.id))}>
            {j.status === 'paused' ? 'Resume' : 'Retry'}
          </button>
        ) : j.status === 'error' ? (
          <button className="btn" onClick={onRetryUpdate}>
            Update &amp; retry
          </button>
        ) : j.status === 'done' ? (
          <button className="btn" onClick={() => act(api.open(j.id))}>
            {kind === 'file' ? 'Open' : 'Play'}
          </button>
        ) : (
          <button className="btn" onClick={() => act(api.openWindow(j.id))}>
            Open window
          </button>
        )}
        <button className="btn" onClick={() => act(api.show(j.id))}>
          Open folder
        </button>
      </div>
    </aside>
  );
}

function BrowserStrip({ tabs, total, onMore, request }: { tabs: Tab[]; total: number; onMore: () => void; request: (r: StartRequest) => void }) {
  return (
    <section className="panel" aria-labelledby="tabs-h">
      <div className="head">
        <h2 id="tabs-h">In your browser now</h2>
        <span>
          {total > tabs.length ? (
            <button className="btn text" style={{ height: 22, padding: 0 }} onClick={onMore}>
              All {total} tabs
            </button>
          ) : (
            `${total} ${total === 1 ? 'tab' : 'tabs'}`
          )}
        </span>
      </div>
      <div className="tabsgrid">
        {tabs.map((t) => {
          const s = t.streams[0];
          const pic = s.thumbnail || '';
          const audioFile = ['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO'].includes(s.format);
          return (
            <div className="tabcard" key={t.tabId}>
              {pic ? <img className="pic" src={pic} alt="" /> : <FileTile ext={s.format === 'YOUTUBE' ? 'mp4' : s.format.toLowerCase()} className="pic" big />}
              <div style={{ minWidth: 0 }}>
                <div className="t">{s.title || s.label || t.title}</div>
                <div className="m">
                  {host(t.url)}
                  {t.streams.length > 1 ? ` · ${t.streams.length} found` : ''}
                </div>
                <div className="chips">
                  <button className="chip solid" onClick={() => request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, thumbnail: pic })}>
                    {audioFile ? 'Save' : 'Video'}
                  </button>
                  {!audioFile && (
                    <button className="chip" onClick={() => request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, mode: 'audio', thumbnail: pic })}>
                      Audio
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Grab links: the pages open in the browser, each with a button that lists its files. */
function GrabTabsView({ tabs, extOnline, act }: { tabs: Tab[] | null; extOnline: boolean; act: Act }) {
  const [opening, setOpening] = useState<number | null>(null);
  const [failed, setFailed] = useState<Record<number, string>>({});
  useEffect(
    () =>
      on<{ tabId: number; error: string }>('grab-failed', (e) => {
        setOpening(null);
        setFailed((f) => ({ ...f, [e.tabId]: e.error }));
      }),
    []
  );
  // the button shows "Opening…" until the window appears (or a few seconds pass)
  useEffect(() => {
    if (opening == null) return;
    const t = setTimeout(() => setOpening(null), 6000);
    return () => clearTimeout(t);
  }, [opening]);

  if (!extOnline && !tabs) {
    return (
      <div className="stack">
        <div className="empty" style={{ textAlign: 'left' }}>
          <b>Connect your browser</b>
          Grab links reads the pages open in Chrome or Edge, so it needs the Spool extension. Add it from the Chrome Web Store, then come back here.
          <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
            <button className="btn primary" onClick={() => act(api.openStore())}>
              Open the Chrome Web Store
            </button>
            <button className="btn" onClick={() => act(api.openExtensionFolder())}>
              Show the full version's folder
            </button>
          </div>
        </div>
      </div>
    );
  }
  const pages = (tabs || []).filter((t) => /^https?:/i.test(t.url)).sort((a, b) => Number(b.active) - Number(a.active));
  const grab = (t: Tab) => {
    setFailed((f) => {
      const next = { ...f };
      delete next[t.tabId];
      return next;
    });
    setOpening(t.tabId);
    void api.grabTab(t.tabId).catch((e) => {
      setOpening(null);
      setFailed((f) => ({ ...f, [t.tabId]: errorText(e, 'The page could not be read.') }));
    });
  };
  return (
    <div className="stack">
      <div className="notebox">
        <b>Pick a page open in your browser.</b> Spool lists every file on it (documents, archives, pictures, videos) and you tick the ones to download. In Chrome you can also right-click any page and choose <b>Grab links with Spool</b>.
      </div>
      {pages.length === 0 ? (
        <div className="empty">
          <b>No web pages open</b>
          Open the page with the files in your browser; it shows up here.
        </div>
      ) : (
        <table className="list grabtabs">
          <thead>
            <tr>
              <th>Page</th>
              <th className="act" aria-label="Grab" />
            </tr>
          </thead>
          <tbody>
            {pages.map((t) => (
              <tr key={t.tabId} className="row">
                <td>
                  <div className="who">
                    <span className="gthumb favtile">{t.favIconUrl ? <img src={t.favIconUrl} alt="" width={20} height={20} /> : <Icon name="tabs" />}</span>
                    <div style={{ minWidth: 0 }}>
                      <div className="name">{t.title || host(t.url)}</div>
                      {failed[t.tabId] ? (
                        <div className="why">{failed[t.tabId]}</div>
                      ) : (
                        <div className="sub">
                          {host(t.url)}
                          {t.active ? ' · the tab you are on' : ''}
                        </div>
                      )}
                    </div>
                  </div>
                </td>
                <td className="act">
                  <div>
                    <button className="btn text sm" onClick={() => act(api.focusTab(t.tabId))}>
                      Go to tab
                    </button>
                    <button className={`btn sm ${t.active ? 'primary' : ''}`} disabled={opening === t.tabId} onClick={() => grab(t)}>
                      {opening === t.tabId ? 'Opening…' : 'Grab links'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function TabsView({ tabs, extOnline, request, act }: { tabs: Tab[] | null; extOnline: boolean; request: (r: StartRequest) => void; act: Act }) {
  if (!extOnline && !tabs) {
    return (
      <div className="stack">
        <div className="empty" style={{ textAlign: 'left' }}>
          <b>Connect your browser</b>
          Add the Spool extension to Chrome, Edge or Brave from the Chrome Web Store. For YouTube, Instagram and the other big video sites, load the full version from its folder instead, in your browser's extensions page with Developer mode on.
          <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
            <button className="btn primary" onClick={() => act(api.openStore())}>
              Open the Chrome Web Store
            </button>
            <button className="btn" onClick={() => act(api.openExtensionFolder())}>
              Show the full version's folder
            </button>
          </div>
        </div>
      </div>
    );
  }
  const withVideos = (tabs || []).filter((t) => t.streams.length);
  const others = (tabs || []).filter((t) => !t.streams.length);
  return (
    <div className="stack">
      {withVideos.length === 0 && (
        <div className="empty">
          <b>No videos found in your tabs yet</b>
          Open a page with a video and press play; it shows up here within a second.
        </div>
      )}
      {withVideos.map((t) => (
        <section className="panel" key={t.tabId}>
          <div className="head">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              {t.favIconUrl ? <img src={t.favIconUrl} alt="" width={16} height={16} /> : null}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
            </h2>
            <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <button className="chip" onClick={() => act(api.focusTab(t.tabId))}>
                Go to tab
              </button>
              <button className="chip" onClick={() => act(api.rescanTab(t.tabId))}>
                Scan again
              </button>
            </span>
          </div>
          {t.streams.map((s) => {
            const audioFile = ['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO'].includes(s.format);
            const kind = s.format === 'YOUTUBE' ? 'YouTube video · best quality' : `${s.format === 'HLS' || s.format === 'DASH' ? `${s.format} stream` : s.format}${s.resolution ? ` · ${s.resolution}` : ''}${s.size ? ` · ${bytes(s.size)}` : ''}`;
            return (
              <div key={s.id} className="who" style={{ padding: '10px 0', borderTop: '1px solid #222' }}>
                {s.thumbnail ? <img className="thumb" src={s.thumbnail} alt="" /> : <FileTile ext={s.format === 'YOUTUBE' ? 'mp4' : s.format.toLowerCase()} className="ftype" />}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="name">{s.label || s.title || 'Video'}</div>
                    <div className="sub">{kind}</div>
                  </div>
                  <div className="chips" style={{ flexWrap: 'nowrap' }}>
                    <button className="chip solid" onClick={() => request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, thumbnail: s.thumbnail })}>
                      {audioFile ? 'Save' : 'Video'}
                    </button>
                    {!audioFile && (
                      <button className="chip" onClick={() => request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, mode: 'audio', thumbnail: s.thumbnail })}>
                        Audio
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      ))}
      {others.length > 0 && (
        <section className="panel">
          <div className="head">
            <h2>Other tabs</h2>
            <span>Spool can try any page with yt-dlp</span>
          </div>
          {others.map((t) => (
            <div key={t.tabId} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0', borderTop: '1px solid #222' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="name">{t.title}</div>
                <div className="sub">{host(t.url)}</div>
              </div>
              {/youtube\.com$|youtu\.be$/i.test(host(t.url)) ? (
                <span className="sub">Open a video to download it</span>
              ) : (
                <button className="chip" onClick={() => request({ url: t.url, title: t.title, format: 'PAGE', pageUrl: t.url, tabId: t.tabId })}>
                  Try this page
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
