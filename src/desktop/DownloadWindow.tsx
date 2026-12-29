import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, bytes, clock, displayName, duration, errorText, extOf, host, isRunning, limitText, on, speed, timeLeft, type Job, type Settings, type ToolsStatus, type TorrentPreview } from './api';
import { Check, Lanes, Sparkline, Thumb } from './parts';
import { Icon } from './icons';
import { TbButton, TitleBar, usePinned } from './TitleBar';
import { isMac, startAtLogin } from './platform';
import { TorrentPanel } from './TorrentsView';
import { LabelChips } from './LabelsDialog';

function Picture({ job, className }: { job: Job; className: string }) {
  return <Thumb job={job} className={className} big />;
}

function toLocalInput(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function at(hour: number, dayOffset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, 0, 0, 0);
  if (dayOffset === 0 && d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Why a download can't start at this time, or ''. */
function timeProblem(ms: number): string {
  if (!isFinite(ms)) return 'Pick a date and a time.';
  return ms <= Date.now() ? 'That time has already passed. Pick a later one.' : '';
}

/** Picks when a download starts: a few usual times, or any date and time. */
function StartTime({ when, setWhen }: { when: string; setWhen: (v: string) => void }) {
  const ms = new Date(when).getTime();
  const problem = timeProblem(ms);
  return (
    <div className="schedule">
      <div className="presets">
        <button className="chip" onClick={() => setWhen(toLocalInput(Date.now() + 3600_000))}>In 1 hour</button>
        <button className="chip" onClick={() => setWhen(toLocalInput(at(1)))}>Tonight 1:00 AM</button>
        <button className="chip" onClick={() => setWhen(toLocalInput(at(8, 1)))}>Tomorrow 8:00 AM</button>
      </div>
      <div className="input">
        <input type="datetime-local" aria-label="Start time" value={when} onChange={(e) => setWhen(e.target.value)} />
      </div>
      <div className="phase num" role={problem ? 'alert' : undefined}>
        {problem || `Starts ${clock(ms)}. Spool needs to be running then (it can start ${startAtLogin}, in Settings).`}
      </div>
    </div>
  );
}

export function DownloadWindow({ id }: { id: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [gone, setGone] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  // the confirm form
  const [name, setName] = useState('');
  const [optionId, setOptionId] = useState('');
  const [dir, setDir] = useState('');
  const [connections, setConnections] = useState(16);
  const [limit, setLimit] = useState(false);
  const [checksum, setChecksum] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState(() => toLocalInput(at(1)));
  const [askRetry, setAskRetry] = useState(false);
  const [changingLink, setChangingLink] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<TorrentPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewTry, setPreviewTry] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [confirmError, setConfirmError] = useState('');
  const touched = useRef({ name: false, option: false, dir: false, connections: false });
  const win = useMemo(() => getCurrentWindow(), []);
  const [actionError, setActionError] = useState('');
  const act = (p: Promise<unknown>, fallback = 'That did not work.') => {
    setActionError('');
    void p.catch((e) => setActionError(errorText(e, fallback)));
  };
  const toggleAsk = (s: Settings) => act(api.patchSettings({ askBeforeDownload: !s.askBeforeDownload }), 'That setting did not save.');
  const changeConnections = (by: number) => {
    touched.current.connections = true;
    setConnections((c) => Math.max(1, Math.min(32, c + by)));
  };
  const [pinned, togglePinned] = usePinned();

  useEffect(() => {
    void api.job(id).then((j) => (j ? setJob(j) : setGone(true)));
    void api.settings().then(setSettings);
    void api.tools().then(setTools);
    const offs = [
      on<Job[]>('jobs', (jobs) => {
        const j = jobs.find((x) => x.id === id);
        if (j) setJob(j);
        else setGone(true);
      }),
      on<ToolsStatus>('tools', setTools),
      on<Settings>('settings', setSettings),
    ];
    return () => offs.forEach((f) => f());
  }, [id]);

  // Fill the form from the job until the person edits a field.
  useEffect(() => {
    if (!job || job.status !== 'pending') return;
    if (!touched.current.name) setName(job.fileName);
    if (!touched.current.option) setOptionId(job.optionId);
    if (!touched.current.dir) setDir(job.dir);
    if (!touched.current.connections) setConnections(job.connections || 16);
  }, [job]);

  useEffect(() => {
    if (job) setLimit(job.limitKbps > 0);
  }, [job?.limitKbps]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!job || job.engine !== 'torrent' || job.status !== 'pending') return;
    let dead = false;
    setPreview(null);
    setPreviewError('');
    setConfirmError('');
    setPreviewLoading(true);
    void api.torrentPreview(id).then(
      (p) => {
        if (dead) return;
        setPreview(p);
        setSelected(p.files.map((f) => f.index));
        setPreviewLoading(false);
      },
      (e) => {
        if (dead) return;
        setPreviewError(typeof e === 'string' ? e : 'Could not read the torrent.');
        setPreviewLoading(false);
      },
    );
    return () => {
      dead = true;
    };
  }, [id, job?.engine, job?.status, previewTry]);

  // The window title follows the download (it shows in the taskbar).
  useEffect(() => {
    if (!job) return;
    const n = displayName(job);
    const title =
      job.status === 'pending'
        ? `${job.engine === 'torrent' ? 'Add torrent' : 'New download'} · Spool`
        : isRunning(job)
          ? `${Math.floor(job.fraction * 100)}% · ${n}`
          : job.status === 'done'
            ? `Saved · ${n}`
            : `${job.phase || job.status} · ${n}`;
    void win.setTitle(title);
  }, [job?.status, job?.fraction, job?.fileName, job?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // A hidden window comes back if its download fails, so the problem isn't missed.
  useEffect(() => {
    if (job?.status === 'error') void win.show();
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Optionally close when finished (not when the window was opened on one that already was).
  const sawUnfinished = useRef(false);
  useEffect(() => {
    if (job && job.status !== 'done') sawUnfinished.current = true;
    if (job?.status === 'done' && sawUnfinished.current && settings?.closeWindowWhenDone) {
      const t = setTimeout(() => void win.close(), 1500);
      return () => clearTimeout(t);
    }
  }, [job?.status, settings?.closeWindowWhenDone]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- the window's own title bar ----------
  const tbPct = job ? Math.floor((job.size > 0 ? job.downloaded / job.size : job.fraction) * 100) : 0;
  const live = Boolean(job && (isRunning(job) || job.status === 'paused'));
  const waiting = !job || job.status === 'pending';
  const frame = (body: ReactNode) => (
    <div className="shell">
      <TitleBar
        lead={
          <>
            {live && <span className={`tb-pct num ${job?.status === 'paused' ? 'paused' : ''}`}>{job?.status === 'paused' ? 'Paused' : `${tbPct}%`}</span>}
            <span className="tb-title">{!job ? 'Spool' : waiting ? (job?.engine === 'torrent' ? 'Add torrent' : 'New download') : displayName(job)}</span>
          </>
        }
        actions={
          <>
            <TbButton icon="pin" label={pinned ? 'Stop keeping on top' : 'Keep on top of other windows'} on={pinned} onClick={togglePinned} />
            {!waiting && <TbButton icon="list" label="Show in the main window" onClick={() => void api.showInMain(id)} />}
          </>
        }
        controls={
          <>
            {waiting ? (
              !isMac && <TbButton icon="minus" label="Minimise" onClick={() => void win.minimize()} />
            ) : (
              <TbButton icon="tray" label="Hide to the tray (the download keeps going)" onClick={() => void win.hide()} />
            )}
            {!isMac && (
              <TbButton icon="close" kind="close" label={waiting ? 'Close (cancels this download)' : live ? 'Close (the download keeps going)' : 'Close'} onClick={() => void win.close()} />
            )}
          </>
        }
      />
      {live && (
        <div className={`tb-progress ${job?.status === 'paused' ? 'paused' : ''}`}>
          <i style={{ width: `${tbPct}%` }} />
        </div>
      )}
      {body}
    </div>
  );

  if (gone)
    return frame(
      <div className="win">
        <h1>This download is no longer in the list</h1>
        <div className="buttons">
          <button className="btn" onClick={() => void win.close()}>
            Close
          </button>
        </div>
      </div>
    );
  if (!job) return frame(<div className="win" />);

  const opt = job.options.find((o) => o.id === (job.status === 'pending' ? optionId : job.optionId));
  const ext = opt?.ext || extOf(job);
  const site = host(job.pageUrl || job.url);
  const whenMs = new Date(when).getTime();
  const problemBox = actionError && (
    <div className="notebox" role="alert">
      <b>{actionError}</b>
    </div>
  );

  const header = (
    <div className="obj">
      <Picture job={job} className="pic" />
      <div style={{ minWidth: 0 }}>
        <div className="nm">{job.status === 'pending' ? job.title || name || site : displayName(job)}</div>
        {job.status !== 'pending' && <LabelChips job={job} />}
        <div className="sub num">
          {site}
          {job.duration ? ` · ${duration(job.duration)}` : ''}
          {job.status !== 'pending' && opt ? ` · ${opt.label}` : ''}
        </div>
      </div>
    </div>
  );

  // ---------- torrents ----------
  if (job.engine === 'torrent' && job.status !== 'pending') {
    return frame(
      <div className="win">
        <TorrentPanel job={job} settings={settings} />
      </div>
    );
  }

  // ---------- a torrent before it starts ----------
  if (job.engine === 'torrent') {
    const selectedBytes = preview ? preview.files.filter((f) => selected.includes(f.index)).reduce((n, f) => n + f.length, 0) : 0;
    const toggleFile = (index: number, on: boolean) => setSelected((list) => (on ? [...new Set([...list, index])] : list.filter((i) => i !== index)));
    const download = async () => {
      if (!preview || selected.length === 0) return;
      setBusy(true);
      setConfirmError('');
      try {
        await api.confirm(id, {
          fileName: '',
          optionId: '',
          dir: dir.trim(),
          connections: 0,
          startAt: null,
          limit: false,
          checksum: '',
          onlyFiles: selected.length === preview.files.length ? null : [...selected].sort((a, b) => a - b),
        });
        if (settings?.hideWindowAfterStart) void win.hide();
      } catch (e) {
        setConfirmError(typeof e === 'string' ? e : 'The torrent could not be started.');
      } finally {
        setBusy(false);
      }
    };
    return frame(
      <div className="win">
        <div className="obj">
          <Picture job={job} className="pic" />
          <div style={{ minWidth: 0 }}>
            <div className="nm">{preview?.name || job.title || 'Torrent'}</div>
            <div className="sub num">
              {host(job.url)}
              {preview ? ` · ${bytes(preview.totalBytes)}` : ''}
            </div>
          </div>
        </div>
        {previewLoading && (
          <div className="notebox">
            <span className="spin" /> <b>Fetching metadata…</b>
            <div>The files and folder appear here once the torrent's metadata is read.</div>
          </div>
        )}
        {previewError && (
          <div className="notebox" role="alert">
            <b>Couldn't read the torrent.</b> {previewError}
            <div className="buttons">
              <button className="btn" onClick={() => setPreviewTry((n) => n + 1)}>
                Try again
              </button>
            </div>
          </div>
        )}
        {preview && (
          <>
            <div className="field">
              <label>Files</label>
              <div className="tscroll" style={{ maxHeight: 240 }}>
                {preview.files.map((f) => (
                  <div className="tpeer" key={f.index}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <input
                        type="checkbox"
                        aria-label={`Download ${f.name}`}
                        checked={selected.includes(f.index)}
                        disabled={busy}
                        onChange={(e) => toggleFile(f.index, e.target.checked)}
                      />
                      <span title={f.name}>{f.name}</span>
                    </label>
                    <span className="num">{bytes(f.length)}</span>
                  </div>
                ))}
              </div>
              <div className="phase num">
                {selected.length} of {preview.files.length} files selected · {bytes(selectedBytes)}
              </div>
            </div>
            <div className="field">
              <label htmlFor="tdir">Save to</label>
              <div className="joined">
                <div className="input">
                  <input
                    id="tdir"
                    value={dir}
                    onChange={(e) => {
                      touched.current.dir = true;
                      setDir(e.target.value);
                    }}
                  />
                </div>
                <button
                  onClick={() =>
                    void api.pickFolder(dir).then((p) => {
                      if (p) {
                        touched.current.dir = true;
                        setDir(p);
                      }
                    })
                  }
                >
                  Browse
                </button>
              </div>
            </div>
            {settings && (
              <button
                className="checkrow"
                style={{ marginTop: 10 }}
                role="checkbox"
                aria-checked={settings.askBeforeDownload}
                onClick={() => toggleAsk(settings)}
              >
                <span className={`box ${settings.askBeforeDownload ? 'on' : ''}`}>{settings.askBeforeDownload && <Check />}</span>
                Ask me before every download
              </button>
            )}
          </>
        )}
        {problemBox}
        {confirmError && (
          <div className="notebox" role="alert">
            {confirmError}
          </div>
        )}
        <div className="buttons sticky">
          <button
            className="btn text"
            onClick={() => {
              void api.remove([id]);
              void win.close();
            }}
          >
            Cancel
          </button>
          <span className="spacer" />
          <button className="btn primary" disabled={busy || previewLoading || !preview || selected.length === 0} onClick={() => void download()}>
            Download
          </button>
        </div>
      </div>
    );
  }

  // ---------- before it starts ----------
  if (job.status === 'pending') {
    const probing = job.probe === 'probing';
    const needsSetup = job.engine === 'ytdlp' && tools && !tools.ready;
    const start = async (startAt: number | null) => {
      if (startAt !== null && timeProblem(startAt)) return;
      setBusy(true);
      setActionError('');
      try {
        await api.confirm(id, { fileName: name.trim(), optionId, dir: dir.trim(), connections, startAt, limit, checksum: checksum.trim() });
        if (startAt) void win.close();
        else if (settings?.hideWindowAfterStart) void win.hide();
      } catch (e) {
        setActionError(errorText(e, 'The download could not be started.'));
      } finally {
        setBusy(false);
      }
    };
    return frame(
      <div className="win">
        {header}
        {needsSetup && (
          <div className="errbox" style={{ background: '#1c1410', color: 'var(--muted)' }}>
            <b style={{ color: '#fff' }}>Video downloads need a one-time setup</b>
            <div>Spool needs {tools.missing.join(', ')}.</div>
            <div className="buttons">
              <button className="btn primary" disabled={tools.busy} onClick={() => act(api.setupTools().then(() => api.reprobe(id)))}>
                {tools.busy ? tools.message : 'Set up now'}
              </button>
            </div>
          </div>
        )}
        {job.probe === 'failed' && !needsSetup && (
          // Not being able to list the qualities doesn't stop the download: say so quietly.
          <div className="notebox">
            <b>{job.engine === 'ytdlp' ? "Couldn't list the qualities for this page." : "Couldn't check this link."}</b> {job.probeError} Start download still tries
            {job.engine === 'ytdlp' ? ', at the best quality' : ''}.
            {job.needsUpdate && tools?.updateAvailable && (
              <div className="buttons">
                <span style={{ color: 'var(--muted)', fontSize: 13 }} className="num">
                  yt-dlp {tools.latestYtdlp} is out, and a newer version often fixes this.
                </span>
                <span className="spacer" />
                <button className="btn primary" disabled={busy} onClick={() => { setBusy(true); act(api.updateTools().then(() => api.reprobe(id)).finally(() => setBusy(false)), 'yt-dlp could not be updated.'); }}>
                  {busy ? 'Updating…' : 'Update yt-dlp and look again'}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="field">
          <label htmlFor="fn">File name</label>
          <div className="input">
            <input
              id="fn"
              value={name}
              placeholder={probing ? 'Looking at the link…' : 'File name'}
              onChange={(e) => {
                touched.current.name = true;
                setName(e.target.value);
              }}
            />
            {ext && <span className="side-txt">.{ext}</span>}
          </div>
        </div>

        <div className="field">
          <label htmlFor="cksum">Checksum (SHA-256, optional)</label>
          <div className="input">
            <input
              id="cksum"
              value={checksum}
              placeholder="Verify the file matches this hash after it downloads"
              spellCheck={false}
              onChange={(e) => setChecksum(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <span className="label">{job.options.length !== 1 || probing ? 'Quality' : 'File'}</span>
          <div className="qual num" role="radiogroup" aria-label="Quality">
            {probing && job.options.length === 0 ? (
              <>
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="phase">Looking at the link for the qualities on offer…</div>
              </>
            ) : job.options.length === 0 ? (
              // nothing could be listed: the download asks for the best the page offers
              <div className="opt" aria-checked="true" role="radio">
                <span className="r" />
                <span>{job.mode === 'audio' ? 'Best audio available' : 'Best quality available'}</span>
                <span className="sz" />
              </div>
            ) : (
              job.options.map((o) => (
                <button
                  key={o.id}
                  className="opt"
                  role="radio"
                  aria-checked={optionId === o.id}
                  onClick={() => {
                    touched.current.option = true;
                    setOptionId(o.id);
                  }}
                >
                  <span className="r" />
                  <span>{o.kind === 'file' ? `${o.label}${job.resumable ? ' · can pause and resume' : ''}` : o.label}</span>
                  <span className="sz">{o.size ? bytes(o.size) : job.size && o.kind === 'file' ? bytes(job.size) : ''}</span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="field">
          <label htmlFor="dir">Save to</label>
          <div className="joined">
            <div className="input">
              <input
                id="dir"
                value={dir}
                onChange={(e) => {
                  touched.current.dir = true;
                  setDir(e.target.value);
                }}
              />
            </div>
            <button
              onClick={() =>
                void api.pickFolder(dir).then((p) => {
                  if (p) {
                    touched.current.dir = true;
                    setDir(p);
                  }
                })
              }
            >
              Browse
            </button>
          </div>
        </div>

        <div className="field row2">
          <div>
            <label htmlFor="ln">Link</label>
            <div className="input">
              <input id="ln" value={job.url} readOnly title={job.url} />
            </div>
          </div>
          <div>
            <span className="label">Connections</span>
            <div className="stepper num">
              <button aria-label="Fewer connections" onClick={() => changeConnections(-1)}>
                −
              </button>
              <span>{connections}</span>
              <button aria-label="More connections" onClick={() => changeConnections(1)}>
                +
              </button>
            </div>
          </div>
        </div>

        <button className="checkrow" onClick={() => setLimit((v) => !v)} role="checkbox" aria-checked={limit}>
          <span className={`box ${limit ? 'on' : ''}`}>{limit && <Check />}</span>
          Limit speed to {settings ? limitText(settings.speedLimitKbps) : ''}
        </button>
        {settings && (
          <button
            className="checkrow"
            style={{ marginTop: 10 }}
            role="checkbox"
            aria-checked={settings.askBeforeDownload}
            onClick={() => toggleAsk(settings)}
          >
            <span className={`box ${settings.askBeforeDownload ? 'on' : ''}`}>{settings.askBeforeDownload && <Check />}</span>
            Ask me before every download
          </button>
        )}

        {scheduling && <StartTime when={when} setWhen={setWhen} />}
        {problemBox}

        <div className="buttons sticky">
          <button
            className="btn text"
            onClick={() => {
              void api.remove([id]);
              void win.close();
            }}
          >
            Cancel
          </button>
          <span className="spacer" />
          {scheduling ? (
            <>
              <button className="btn" onClick={() => setScheduling(false)}>
                Back
              </button>
              <button className="btn primary" disabled={busy || needsSetup === true || timeProblem(whenMs) !== ''} onClick={() => void start(whenMs)}>
                Schedule download
              </button>
            </>
          ) : (
            <>
              <button className="btn" onClick={() => setScheduling(true)}>
                Schedule…
              </button>
              <button className="btn primary" disabled={busy || probing || needsSetup === true} onClick={() => void start(null)}>
                {probing ? 'Looking…' : 'Start download'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // ---------- finished ----------
  if (job.status === 'done') {
    // the time it was really downloading (older entries in the list don't know it)
    const took = job.activeMs / 1000;
    return frame(
      <div className="win">
        <Picture job={job} className="donehero" />
        <div className="saved">
          <span className="tick">
            <Icon name="check" size={12} />
          </span>
          Saved
        </div>
        <div className="sub num">
          {bytes(job.size)}
          {took > 0 ? ` in ${duration(took)} · average ${speed(job.size / Math.max(1, took))}` : ''}
        </div>
        <dl className="kv num">
          <div>
            <dt>File</dt>
            <dd title={job.files.join(', ')}>{job.files.join(', ')}</dd>
          </div>
          <div>
            <dt>Folder</dt>
            <dd title={job.dir}>{job.dir}</dd>
          </div>
          {opt && (
            <div>
              <dt>Format</dt>
              <dd>{opt.label}</dd>
            </div>
          )}
          {job.checksumResult === 'ok' && (
            <div>
              <dt>Checksum</dt>
              <dd>verified ✓</dd>
            </div>
          )}
        </dl>
        {settings && (
          <button className="checkrow" role="checkbox" aria-checked={settings.closeWindowWhenDone} onClick={() => act(api.patchSettings({ closeWindowWhenDone: !settings.closeWindowWhenDone }), 'That setting did not save.')}>
            <span className={`box ${settings.closeWindowWhenDone ? 'on' : ''}`}>{settings.closeWindowWhenDone && <Check />}</span>
            Close this window when a download finishes
          </button>
        )}
        {problemBox}
        <div className="buttons">
          <button className="btn text" onClick={() => void win.close()}>
            Close
          </button>
          <span className="spacer" />
          <button className="btn" onClick={() => act(api.show(id))}>
            <Icon name="folder" />
            Open folder
          </button>
          <button className="btn primary" onClick={() => act(api.open(id))}>
            {job.mode === 'audio' || job.options.find((o) => o.id === job.optionId)?.kind !== 'file' ? (
              <>
                <Icon name="play" />
                Play
              </>
            ) : (
              'Open'
            )}
          </button>
        </div>
      </div>
    );
  }

  // ---------- downloading, paused, scheduled, failed ----------
  const pct = job.size ? Math.min(1, job.downloaded / job.size) : 0;
  const running = isRunning(job);
  const busyBar = running && (!job.size || job.status === 'saving' || job.status === 'starting');
  return frame(
    <div className="win">
      {header}
      {job.status === 'scheduled' ? (
        <div className="schedule" style={{ marginTop: 18 }}>
          <div style={{ font: '600 18px/24px var(--font-display)' }} className="num">
            Starts {clock(job.startAt || 0)}
          </div>
          {!scheduling && <div className="phase">Spool starts it then, as long as it's running (it can start {startAtLogin}, in Settings).</div>}
          {scheduling ? (
            <>
              <StartTime when={when} setWhen={setWhen} />
              <div className="buttons">
                <button className="btn text" onClick={() => setScheduling(false)}>
                  Back
                </button>
                <span className="spacer" />
                <button
                  className="btn"
                  disabled={busy || timeProblem(whenMs) !== ''}
                  onClick={() => {
                    setBusy(true);
                    act(api.reschedule(id, whenMs).then(() => setScheduling(false)).finally(() => setBusy(false)), 'The time could not be changed.');
                  }}
                >
                  Save time
                </button>
              </div>
            </>
          ) : (
            <button
              className="btn sm"
              style={{ marginTop: 10 }}
              onClick={() => {
                setWhen(toLocalInput(job.startAt || at(1)));
                setScheduling(true);
              }}
            >
              Change time
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="big num">
            <span className="pct">{job.size ? `${Math.floor(pct * 100)}%` : bytes(job.downloaded)}</span>
            <span className="of">{job.size ? `${bytes(job.downloaded)} of ${bytes(job.size)}` : ''}</span>
          </div>
          <div className={`track ${job.status === 'paused' || job.status === 'error' ? 'paused' : ''} ${busyBar ? 'busy' : ''}`}>
            <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
          </div>
          {running && <Sparkline speed={job.speed} />}
          <div className="phase">
            {job.status === 'paused'
              ? job.engine === 'http'
                ? job.resumable
                  ? 'Paused. Every connection will pick up where it stopped.'
                  : 'Paused. This server can\'t continue, so Resume starts it over.'
                : 'Paused. Resume carries on from the pieces already downloaded.'
              : job.status === 'error'
                ? 'Stopped.'
                : job.status === 'cancelled'
                  ? 'Cancelled. What was downloaded so far was removed.'
                  : job.engine === 'ytdlp' && job.mode !== 'audio' && job.phase.startsWith('Downloading')
                    ? `${job.phase}. Picture and sound are joined into one MP4 at the end.`
                    : job.phase}
          </div>
        </>
      )}

      {job.status !== 'scheduled' && (
        <dl className="strip num">
          <div>
            <dt>Speed</dt>
            <dd>{running && job.speed ? speed(job.speed) : '—'}</dd>
          </div>
          <div>
            <dt>Time left</dt>
            <dd>{running ? duration(timeLeft(job)) : '—'}</dd>
          </div>
          <div>
            <dt>Resumable</dt>
            <dd>{job.engine === 'ytdlp' ? 'Yes' : job.resumable ? 'Yes' : 'No'}</dd>
          </div>
        </dl>
      )}

      {job.status === 'error' && (
        <div className="errbox">
          {job.error}
          {job.needsUpdate && tools?.updateAvailable && !askRetry && (
            <div className="buttons">
              <button className="btn primary" onClick={() => setAskRetry(true)}>
                Update yt-dlp and retry…
              </button>
            </div>
          )}
          {askRetry && (
            <div style={{ marginTop: 10, color: 'var(--muted)' }}>
              <div className="num">Update yt-dlp{tools?.latestYtdlp ? ` to ${tools.latestYtdlp}` : ''} now and start this download again?</div>
              <div className="buttons">
                <button className="btn text" onClick={() => setAskRetry(false)}>
                  Not now
                </button>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    act(
                      api.updateAndRetry(id).finally(() => {
                        setBusy(false);
                        setAskRetry(false);
                      }),
                      'yt-dlp could not be updated.'
                    );
                  }}
                >
                  {busy ? 'Updating…' : 'Update and retry'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {job.parts.length > 1 && job.status !== 'scheduled' && <Lanes job={job} />}

      <dl className="kv num">
        <div>
          <dt>Saving to</dt>
          <dd title={job.dir}>{job.dir}</dd>
        </div>
        <div>
          <dt>Link</dt>
          <dd title={job.url}>{job.url.replace(/^https?:\/\//, '')}</dd>
        </div>
      </dl>
      {(job.status === 'error' || job.status === 'paused' || job.status === 'cancelled') && (
        <div className="field">
          <span className="label">Change link</span>
          {changingLink ? (
            <div className="joined">
              <div className="input">
                <input value={newUrl} placeholder="Paste a fresh link for this file" spellCheck={false} onChange={(e) => setNewUrl(e.target.value)} />
              </div>
              <button
                onClick={() =>
                  // (a bad link keeps the editor open, with the reason below)
                  act(
                    api.updateJobUrl(id, newUrl.trim()).then(() => {
                      setChangingLink(false);
                      setNewUrl('');
                    }),
                    'The link could not be changed.'
                  )
                }
              >
                Save
              </button>
            </div>
          ) : (
            <button className="btn text sm" onClick={() => { setNewUrl(job.url); setChangingLink(true); }}>
              Change link
            </button>
          )}
        </div>
      )}
      {running && (
        <div className="toggle">
          <span>
            Limit speed
            {job.engine === 'ytdlp' && limit !== job.limitKbps > 0 ? ' (from the next resume for videos)' : ''}
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={limit}
            aria-label="Limit speed"
            onClick={() => {
              setLimit(!limit);
              act(api.setLimit(id, !limit));
            }}
          />
        </div>
      )}

      {problemBox}
      <div className="buttons">
        {job.status !== 'cancelled' && (
          <button className="btn text danger" onClick={() => act(api.cancel(id))}>
            Cancel
          </button>
        )}
        <span className="spacer" />
        <button className="btn" onClick={() => void (running ? win.hide() : win.close())}>
          {running ? 'Hide to tray' : 'Close'}
        </button>
        {running && (
          <button className="btn" onClick={() => act(api.pause(id))}>
            Pause
          </button>
        )}
        {job.status === 'paused' && (
          <button className="btn primary" onClick={() => act(api.resume(id))}>
            Resume
          </button>
        )}
        {job.status === 'queued' && (
          <button className="btn primary" onClick={() => act(api.startNow(id))}>
            Start now
          </button>
        )}
        {job.status === 'scheduled' && (
          <button className="btn primary" onClick={() => act(api.resume(id))}>
            Start now
          </button>
        )}
        {(job.status === 'cancelled' || (job.status === 'error' && !(job.needsUpdate && tools?.updateAvailable))) && (
          <button className="btn primary" onClick={() => act(api.resume(id))}>
            {job.status === 'cancelled' ? 'Start again' : 'Retry'}
          </button>
        )}
      </div>
    </div>
  );
}
