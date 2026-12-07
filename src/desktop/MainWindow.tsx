import { useEffect, useMemo, useRef, useState } from 'react';
import { UpdateNotices } from './AppUpdate';
import {
  api,
  bytes,
  clock,
  displayName,
  duration,
  extOf,
  formatLabel,
  host,
  isRunning,
  kindOf,
  on,
  speed,
  timeLeft,
  type Job,
  type Settings,
  type Tab,
  type ToolsStatus,
} from './api';
import { MainControls, TbButton, TitleBar, usePinned } from './TitleBar';
import { Lanes, Thumb } from './parts';
import { FileTile, Icon, type IconName } from './icons';
import { SettingsView } from './SettingsView';

type View = 'all' | 'active' | 'paused' | 'scheduled' | 'failed' | 'saved' | 'video' | 'audio' | 'file' | 'tabs' | 'grab' | 'settings';

const VIEW_TITLE: Record<View, string> = {
  all: 'Downloads',
  active: 'Downloading',
  paused: 'Paused',
  scheduled: 'Scheduled',
  failed: 'Failed',
  saved: 'Saved',
  video: 'Videos',
  audio: 'Music',
  file: 'Files',
  tabs: 'Videos in my tabs',
  grab: 'Grab links',
  settings: 'Settings',
};

function inView(j: Job, v: View): boolean {
  if (j.status === 'cancelled') return v === 'all';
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
    case 'video':
    case 'audio':
    case 'file':
      return kindOf(j) === v;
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
  const [view, setView] = useState<View>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [updatePromptDismissed, setUpdatePromptDismissed] = useState(false);
  const [confirmRetry, setConfirmRetry] = useState<Job | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [busyUpdate, setBusyUpdate] = useState(false);

  useEffect(() => {
    void api.jobs().then(setJobs);
    void api.tabs().then((t) => t && setTabs(t));
    void api.extensionConnected().then(setExtOnline);
    void api.tools().then(setTools);
    void api.settings().then(setSettings);
    const offs = [
      on<Job[]>('jobs', setJobs),
      on<Tab[]>('tabs', setTabs),
      on<{ connected: boolean }>('ext', (e) => setExtOnline(e.connected)),
      on<ToolsStatus>('tools', setTools),
      on<Settings>('settings', setSettings),
      // "Show in main window" on a download's title bar
      on<string>('select-job', (id) => {
        setView('all');
        setSelected(id);
      }),
      // files picked in a "Grab links" window: show them in Downloading
      on<string>('show-view', (v) => setView(v as View)),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  const visible = useMemo(() => jobs.filter((j) => j.status !== 'pending' || view === 'active'), [jobs, view]);
  const counts = useMemo(() => {
    const c: Partial<Record<View, number>> = {};
    for (const v of ['paused', 'failed', 'video', 'audio', 'file', 'scheduled'] as View[]) {
      c[v] = visible.filter((j) => inView(j, v)).length;
    }
    return c;
  }, [visible]);
  const list = visible.filter((j) => inView(j, view));
  // "Clear finished": what this view shows that is over (saved, failed or cancelled). Files stay.
  const finishedHere = list.filter((j) => j.status === 'done' || j.status === 'error' || j.status === 'cancelled');
  const sel = jobs.find((j) => j.id === selected) || list[0] || null;

  // The title row's one finding: what's moving, how long, and what needs you.
  const moving = jobs.filter((j) => j.status === 'downloading' && j.size > 0);
  const saving = jobs.filter((j) => j.status === 'saving').length;
  const left = moving.reduce((n, j) => n + Math.max(0, j.size - j.downloaded), 0);
  const rate = moving.reduce((n, j) => n + j.speed, 0);
  const failed = jobs.filter((j) => j.status === 'error').length;
  const inLine = jobs.filter((j) => j.status === 'queued').length;
  const scheduledNext = jobs.filter((j) => j.status === 'scheduled' && j.startAt).sort((a, b) => (a.startAt || 0) - (b.startAt || 0))[0];

  // Title bar: what's running overall, and quick controls for all of it.
  const running = jobs.filter(isRunning);
  const pausedJobs = jobs.filter((j) => j.status === 'paused');
  const runningSize = running.reduce((n, j) => n + j.size, 0);
  const overall = runningSize > 0 ? running.reduce((n, j) => n + Math.min(j.downloaded, j.size), 0) / runningSize : 0;
  const allLimited = running.length > 0 && running.every((j) => j.limitKbps > 0);
  const [pinned, togglePinned] = usePinned();
  const limitLabel = settings ? (settings.speedLimitKbps >= 1024 ? `${settings.speedLimitKbps / 1024} MB/s` : `${settings.speedLimitKbps} KB/s`) : '';

  const streamTabs = (tabs || []).filter((t) => t.streams.length > 0).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.audible) - Number(a.audible));
  const askUpdate = Boolean(tools?.updateAvailable && !updatePromptDismissed && !tools.busy);

  async function submitPaste(e: React.FormEvent, mode: 'video' | 'audio' = 'video') {
    e.preventDefault();
    const url = paste.trim();
    if (!/^https?:\/\//i.test(url)) {
      setPasteError('Paste a web address that starts with http:// or https://');
      return;
    }
    setPasteError('');
    try {
      await api.request({ url, mode });
      setPaste('');
    } catch (err) {
      setPasteError(String(err));
    }
  }

  function primaryAction(j: Job): { label: string; due?: boolean; run: () => void } {
    if (j.status === 'pending') return { label: 'Open', run: () => void api.openWindow(j.id) };
    if (isRunning(j)) return { label: 'Pause', run: () => void api.pause(j.id) };
    if (j.status === 'queued') return { label: 'Start now', run: () => void api.startNow(j.id) };
    if (j.status === 'paused') return { label: 'Resume', due: true, run: () => void api.resume(j.id) };
    if (j.status === 'scheduled') return { label: 'Edit time', run: () => void api.openWindow(j.id) };
    // offered only when a newer yt-dlp really exists; otherwise a failed download gets a plain Retry
    if (j.status === 'error' && j.needsUpdate && tools?.updateAvailable) return { label: 'Update & retry', due: true, run: () => setConfirmRetry(j) };
    if (j.status === 'error' || j.status === 'cancelled') return { label: 'Retry', due: j.status === 'error', run: () => void api.resume(j.id) };
    if (kindOf(j) === 'file') return { label: 'Open', run: () => void api.open(j.id) };
    return { label: 'Play', run: () => void api.open(j.id) };
  }

  // Counts only on the queues that need you: paused (to resume) and failed (to retry).
  const nav = (v: View, icon: IconName, label: string, count?: number, act?: boolean) => (
    <button key={v} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>
      <Icon name={icon} />
      <span className="lbl">{label}</span>
      {count ? <span className={`count num ${act ? 'act' : ''}`}>{count}</span> : null}
    </button>
  );

  return (
    <div className="shell">
      <TitleBar
        lead={<span className="tb-name">Spool</span>}
        middle={
          <>
            {running.length > 0 && (
              <button className="tb-chip num" onClick={() => setView('active')} title="Show what's downloading">
                <span className="tb-meter">
                  <i style={{ width: `${Math.round(overall * 100)}%` }} />
                </span>
                {running.length} downloading{rate > 0 ? ` · ${speed(rate)}` : ''}
              </button>
            )}
            {running.length > 0 && settings && (
              <button
                className={`tb-chip ${allLimited ? 'lit' : ''}`}
                onClick={() => running.forEach((j) => void api.setLimit(j.id, !allLimited))}
                title={allLimited ? 'Let these downloads go at full speed' : `Limit each running download to ${limitLabel}`}
              >
                {allLimited ? `Limited to ${limitLabel}` : 'Full speed'}
              </button>
            )}
            <button className="tb-chip" onClick={() => (extOnline ? setView('tabs') : void api.openStore())} title={extOnline ? 'The browser extension is connected' : 'Add the Spool extension to Chrome or Edge'}>
              <span className={`dot ${extOnline ? '' : 'off'}`} />
              {extOnline ? 'Browser connected' : 'Browser not connected'}
            </button>
          </>
        }
        actions={
          <>
            {running.length > 0 ? (
              <TbButton icon="pause" label="Pause all" onClick={() => running.forEach((j) => void api.pause(j.id))} />
            ) : pausedJobs.length > 0 ? (
              <TbButton icon="play" label="Resume all" onClick={() => pausedJobs.forEach((j) => void api.resume(j.id))} />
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
          <div className="navgroup">Kind</div>
          {nav('video', 'video', 'Videos')}
          {nav('audio', 'music', 'Music')}
          {nav('file', 'files', 'Files')}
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
              <input aria-label="Paste a link to download" placeholder="Paste a link to download (a video page, a stream or any file)" value={paste} onChange={(e) => setPaste(e.target.value)} />
              {paste && (
                <>
                  <button type="submit" className="go">Download</button>
                  <button type="button" className="go" onClick={(e) => void submitPaste(e, 'audio')}>Audio</button>
                </>
              )}
            </form>
          </div>
          <div className="status num">
            <span>{tools?.ready ? `yt-dlp ${tools.ytdlpVersion}` : tools?.missing.length ? 'Video tools not set up' : ''}</span>
          </div>
        </header>

        <div className="scroll">
          <main className="canvas">
            {view === 'settings' ? (
              settings && <SettingsView settings={settings} onChange={setSettings} tools={tools} extOnline={extOnline} />
            ) : (
              <>
                <div className="titlerow">
                  <div>
                    <h1>{VIEW_TITLE[view]}</h1>
                    <p className="finding num">
                      {moving.length || saving ? (
                        <>
                          <b>{moving.length} downloading</b>
                          {saving ? `, ${saving} finishing` : ''}
                          {moving.length ? ` · ${bytes(left)} left at ${speed(rate)}, about ${duration(rate > 0 ? left / rate : NaN)}` : ''}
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
                    {view !== 'grab' && (
                      <button className="btn" onClick={() => setView('grab')} title="List the files on a page open in your browser and pick which to download">
                        <Icon name="grab" />
                        Grab links
                      </button>
                    )}
                    <button className="btn" onClick={() => void api.openFolder()}>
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
                {tools?.checking && (
                  <div className="notice" role="status">
                    <span className="spin" />
                    <div className="txt">
                      <b>Checking for updates…</b>
                      <span>Seeing whether a newer yt-dlp is out. Nothing is installed without asking you.</span>
                    </div>
                  </div>
                )}
                {tools && !tools.ready && tools.missing.length > 0 && (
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
                      <button className="btn primary" onClick={() => void api.setupTools()}>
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

                <div className={`cols ${view === 'tabs' || view === 'grab' ? 'single' : ''}`}>
                  <div>
                    {view === 'grab' ? (
                      <GrabTabsView tabs={tabs} extOnline={extOnline} />
                    ) : view === 'tabs' ? (
                      <TabsView tabs={tabs} extOnline={extOnline} />
                    ) : (
                      <>
                        {view === 'all' && streamTabs.length > 0 && <BrowserStrip tabs={streamTabs.slice(0, 3)} total={streamTabs.length} onMore={() => setView('tabs')} />}
                        <div className="listhead">
                          <h2>{view === 'all' ? 'All downloads' : VIEW_TITLE[view]}</h2>
                          <div className="listtools">
                            <span className="meta num">{list.length} {list.length === 1 ? 'download' : 'downloads'} · newest first</span>
                            {finishedHere.length > 0 && (
                              <button
                                className="btn sm"
                                title="Take saved, failed and cancelled downloads off this list. The files stay in your folder."
                                onClick={() => void api.remove(finishedHere.map((j) => j.id))}
                              >
                                <Icon name="check" />
                                Clear finished ({finishedHere.length})
                              </button>
                            )}
                          </div>
                        </div>
                        {list.length === 0 ? (
                          <div className="empty">
                            <b>{view === 'all' ? 'No downloads yet' : `Nothing here`}</b>
                            {view === 'all'
                              ? 'Paste a link above, or click Download on a video in your browser.'
                              : 'Downloads show up here when they reach this state.'}
                          </div>
                        ) : (
                          <table className="list">
                            <thead>
                              <tr>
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
                                    className={`row ${sel?.id === j.id ? 'sel' : ''}`}
                                    tabIndex={0}
                                    onClick={() => setSelected(j.id)}
                                    onDoubleClick={() => void api.openWindow(j.id)}
                                    onKeyDown={(e) => e.key === 'Enter' && void api.openWindow(j.id)}
                                  >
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
                                    <td className="act">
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
                                            setMenu({ id: j.id, x: r.right, y: r.bottom });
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
                  {view !== 'tabs' && view !== 'grab' && sel && <Rail job={sel} updateReady={Boolean(tools?.updateAvailable)} onRetryUpdate={() => setConfirmRetry(sel)} />}
                </div>
              </>
            )}
          </main>
        </div>
      </div>

      {menu && <RowMenu job={jobs.find((j) => j.id === menu.id)!} x={menu.x} y={menu.y} close={() => setMenu(null)} />}

      {askUpdate && tools && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="upd-h">
          <div className="dialog">
            <h2 id="upd-h">A newer yt-dlp is available</h2>
            <p className="num">
              yt-dlp is what keeps YouTube and other video sites working. Yours is {tools.ytdlpVersion}; the newest is {tools.latestYtdlp}.
            </p>
            <p>Update it now? It takes a few seconds and doesn't touch your downloads.</p>
            <div className="buttons">
              <button className="btn text" onClick={() => setUpdatePromptDismissed(true)}>
                Not now
              </button>
              <button
                className="btn primary"
                disabled={busyUpdate}
                onClick={() => {
                  setBusyUpdate(true);
                  void api.updateTools().finally(() => {
                    setBusyUpdate(false);
                    setUpdatePromptDismissed(true);
                  });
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
              <button className="btn text" onClick={() => setConfirmRetry(null)}>
                Not now
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  const id = confirmRetry.id;
                  setConfirmRetry(null);
                  void api.updateAndRetry(id);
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
  const opt = j.options.find((o) => o.id === j.optionId);
  const what = opt ? opt.label : j.mode === 'audio' ? `Audio only · ${(j.audioFormat || 'mp3').toUpperCase()}` : formatLabel(j.format);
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
  return <>{j.size ? bytes(j.size) : <span className="lo">—</span>}</>;
}

function TimeCell({ job: j }: { job: Job }) {
  if (j.status === 'downloading' && j.speed > 0)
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
  return <span className="lo">Saved {new Date(j.finishedAt || j.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>;
}

function Rail({ job: j, updateReady, onRetryUpdate }: { job: Job; updateReady: boolean; onRetryUpdate: () => void }) {
  const kind = kindOf(j);
  const opt = j.options.find((o) => o.id === j.optionId);
  const pct = j.size ? Math.min(1, j.downloaded / j.size) : j.status === 'done' ? 1 : 0;
  return (
    <aside className="panel rail" aria-label="Selected download">
      {j.thumbnail ? <img className="hero" src={j.thumbnail} alt="" /> : <FileTile ext={extOf(j)} className="heroft" big />}
      <div className="nm">{displayName(j)}</div>
      <div className="sub">
        {host(j.pageUrl || j.url)}
        {opt ? ` · ${opt.label}` : ''}
        {j.duration ? ` · ${duration(j.duration)}` : ''}
      </div>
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
        {kind === 'file' && j.status !== 'done' && (
          <div>
            <dt>Can resume</dt>
            <dd>{j.resumable ? 'Yes' : 'No, starts over'}</dd>
          </div>
        )}
      </dl>
      <div className="railacts">
        {isRunning(j) ? (
          <button className="btn" onClick={() => void api.pause(j.id)}>
            Pause
          </button>
        ) : j.status === 'queued' ? (
          <button className="btn" onClick={() => void api.startNow(j.id)}>
            Start now
          </button>
        ) : j.status === 'paused' || (j.status === 'error' && !(j.needsUpdate && updateReady)) || j.status === 'cancelled' ? (
          <button className="btn" onClick={() => void api.resume(j.id)}>
            {j.status === 'paused' ? 'Resume' : 'Retry'}
          </button>
        ) : j.status === 'error' ? (
          <button className="btn" onClick={onRetryUpdate}>
            Update &amp; retry
          </button>
        ) : j.status === 'done' ? (
          <button className="btn" onClick={() => void api.open(j.id)}>
            {kind === 'file' ? 'Open' : 'Play'}
          </button>
        ) : (
          <button className="btn" onClick={() => void api.openWindow(j.id)}>
            Open window
          </button>
        )}
        <button className="btn" onClick={() => void api.show(j.id)}>
          Open folder
        </button>
      </div>
    </aside>
  );
}

function RowMenu({ job, x, y, close }: { job: Job; x: number; y: number; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  if (!job) return null;
  const item = (label: string, run: () => void, danger?: boolean) => (
    <button
      className={`menuitem ${danger ? 'danger' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        run();
        close();
      }}
    >
      {label}
    </button>
  );
  return (
    <div ref={ref} className="menu" style={{ position: 'fixed', top: Math.min(y + 4, window.innerHeight - 220), left: Math.max(8, x - 220), zIndex: 40 }} onClick={(e) => e.stopPropagation()}>
      {item('Open its window', () => void api.openWindow(job.id))}
      {job.status === 'done' && item('Show in folder', () => void api.show(job.id))}
      {item('Copy link', () => void navigator.clipboard?.writeText(job.url))}
      {job.pageUrl && item('Copy page address', () => void navigator.clipboard?.writeText(job.pageUrl))}
      {job.status === 'queued' && item('Take out of the line (pause)', () => void api.pause(job.id))}
      {job.status !== 'done' && job.status !== 'cancelled' && item('Cancel download', () => void api.cancel(job.id), true)}
      {item(job.status === 'done' ? 'Remove from list (keeps the file)' : 'Remove from list', () => void api.remove([job.id]), job.status !== 'done')}
    </div>
  );
}

function BrowserStrip({ tabs, total, onMore }: { tabs: Tab[]; total: number; onMore: () => void }) {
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
                  <button className="chip solid" onClick={() => void api.request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, thumbnail: pic })}>
                    {audioFile ? 'Save' : 'Video'}
                  </button>
                  {!audioFile && (
                    <button className="chip" onClick={() => void api.request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, mode: 'audio', thumbnail: pic })}>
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
function GrabTabsView({ tabs, extOnline }: { tabs: Tab[] | null; extOnline: boolean }) {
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
      <div className="empty" style={{ textAlign: 'left' }}>
        <b>Connect your browser</b>
        Grab links reads the pages open in Chrome or Edge, so it needs the Spool extension. Add it from the Chrome Web Store, then come back here.
        <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
          <button className="btn primary" onClick={() => void api.openStore()}>
            Open the Chrome Web Store
          </button>
          <button className="btn" onClick={() => void api.openExtensionFolder()}>
            Show the full version's folder
          </button>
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
    void api.grabTab(t.tabId);
  };
  return (
    <>
      <div className="notebox" style={{ marginTop: 0, marginBottom: 16 }}>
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
                    <button className="btn text sm" onClick={() => void api.focusTab(t.tabId)}>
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
    </>
  );
}

function TabsView({ tabs, extOnline }: { tabs: Tab[] | null; extOnline: boolean }) {
  if (!extOnline && !tabs) {
    return (
      <div className="empty" style={{ textAlign: 'left' }}>
        <b>Connect your browser</b>
        Add the Spool extension to Chrome, Edge or Brave from the Chrome Web Store. For YouTube, Instagram and the other big video sites, load the full version from its folder instead, in your browser's extensions page with Developer mode on.
        <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
          <button className="btn primary" onClick={() => void api.openStore()}>
            Open the Chrome Web Store
          </button>
          <button className="btn" onClick={() => void api.openExtensionFolder()}>
            Show the full version's folder
          </button>
        </div>
      </div>
    );
  }
  const withVideos = (tabs || []).filter((t) => t.streams.length);
  const others = (tabs || []).filter((t) => !t.streams.length);
  return (
    <>
      {withVideos.length === 0 && (
        <div className="empty">
          <b>No videos found in your tabs yet</b>
          Open a page with a video and press play; it shows up here within a second.
        </div>
      )}
      {withVideos.map((t) => (
        <section className="panel" key={t.tabId} style={{ marginBottom: 14 }}>
          <div className="head">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              {t.favIconUrl ? <img src={t.favIconUrl} alt="" width={16} height={16} /> : null}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
            </h2>
            <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <button className="chip" onClick={() => void api.focusTab(t.tabId)}>
                Go to tab
              </button>
              <button className="chip" onClick={() => void api.rescanTab(t.tabId)}>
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
                    <button className="chip solid" onClick={() => void api.request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, thumbnail: s.thumbnail })}>
                      {audioFile ? 'Save' : 'Video'}
                    </button>
                    {!audioFile && (
                      <button className="chip" onClick={() => void api.request({ url: s.url, title: s.title || t.title, format: s.format, pageUrl: s.pageUrl || t.url, tabId: t.tabId, mode: 'audio', thumbnail: s.thumbnail })}>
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
                <button className="chip" onClick={() => void api.request({ url: t.url, title: t.title, format: 'PAGE', pageUrl: t.url, tabId: t.tabId })}>
                  Try this page
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
