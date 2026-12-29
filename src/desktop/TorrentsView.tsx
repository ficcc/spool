import { useEffect, useState } from 'react';
import { api, bytes, clock, displayName, errorText, isRunning, proxyProblem, speed, trackerLines, type Job, type Settings, type TorrentDetails } from './api';
import { Icon } from './icons';
import { Thumb } from './parts';
import { TriStateCheckbox } from './ListToolbar';
import { LabelChips } from './LabelsDialog';

/** The Torrents section's list: one row per torrent, with its live numbers. */
export function TorrentsList({
  jobs,
  selectedId,
  checkedIds,
  onSelect,
  onToggleChecked,
  onToggleAll,
  onMenu,
  onError,
}: {
  jobs: Job[];
  selectedId: string | null;
  checkedIds: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onToggleChecked: (id: string) => void;
  onToggleAll: () => void;
  onMenu: (job: Job, x: number, y: number) => void;
  onError: (message: string) => void;
}) {
  if (jobs.length === 0) {
    return (
      <div className="empty">
        <b>No torrents yet</b>
        Paste a magnet link or a .torrent address above, drop a .torrent file on the window, or press Add .torrent file.
      </div>
    );
  }
  const allChecked = jobs.length > 0 && jobs.every((j) => checkedIds.has(j.id));
  const someChecked = jobs.some((j) => checkedIds.has(j.id));
  return (
    <table className="list torrents">
      <thead>
        <tr>
          <th className="checkcol">
            <TriStateCheckbox
              checked={allChecked}
              indeterminate={someChecked && !allChecked}
              onChange={onToggleAll}
              label="Select all shown torrents"
            />
          </th>
          <th>Name</th>
          <th className="num">Size</th>
          <th className="num">Download</th>
          <th className="num">Seeders</th>
          <th className="num">Peers</th>
          <th>
            <span className="sr">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => {
          const a = action(j);
          const pct = j.size > 0 ? Math.min(1, j.downloaded / j.size) : 0;
          return (
            <tr
              key={j.id}
              className={`row ${selectedId === j.id ? 'sel' : ''} ${checkedIds.has(j.id) ? 'checked' : ''}`}
              tabIndex={0}
              onClick={() => onSelect(j.id)}
              onDoubleClick={() => void api.openWindow(j.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenu(j, e.clientX, e.clientY + 4);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.target === e.currentTarget) void api.openWindow(j.id);
              }}
            >
              <td className="checkcol" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                <TriStateCheckbox checked={checkedIds.has(j.id)} onChange={() => onToggleChecked(j.id)} label={`Select ${displayName(j)}`} />
              </td>
              <td>
                <div className="who">
                  <Thumb job={j} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="name">{displayName(j)}</div>
                    <div className="sub">{j.phase}</div>
                    <div className="track">
                      <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
                    </div>
                  </div>
                </div>
              </td>
              <td className="num">{j.size > 0 ? `${bytes(j.downloaded)} of ${bytes(j.size)}` : j.downloaded > 0 ? bytes(j.downloaded) : '—'}</td>
              <td className="num">{j.speed > 0 ? speed(j.speed) : '—'}</td>
              <td className="num">{j.torrent.seeders}</td>
              <td className="num">{j.torrent.peers}</td>
              <td className="act" onDoubleClick={(e) => e.stopPropagation()}>
                <div>
                  <button
                    className="btn sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      void a.run().catch((err) => onError(errorText(err, 'That did not work.')));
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
                      onMenu(j, Math.max(8, r.right - 230), r.bottom + 4);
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
  );
}

function action(j: Job): { label: string; run: () => Promise<void> } {
  if (j.status === 'pending') return { label: 'Open window', run: () => api.openWindow(j.id) };
  if (isRunning(j)) return { label: 'Pause', run: () => api.pause(j.id) };
  if (j.status === 'paused') return { label: 'Resume', run: () => api.resume(j.id) };
  if (j.status === 'queued') return { label: 'Start now', run: () => api.startNow(j.id) };
  if (j.status === 'scheduled') return { label: 'Start now', run: () => api.resume(j.id) };
  if (j.status === 'error' || j.status === 'cancelled') return { label: 'Retry', run: () => api.resume(j.id) };
  return { label: 'Open', run: () => api.open(j.id) };
}

type PeerRates = { down: number; up: number };

/** Live files, peers and trackers of a torrent while its panel is open. */
function useTorrentDetails(id: string): {
  details: TorrentDetails | null;
  speeds: Record<string, PeerRates>;
  setFileSelected: (index: number, selected: boolean) => void;
} {
  const [details, setDetails] = useState<TorrentDetails | null>(null);
  const [speeds, setSpeeds] = useState<Record<string, PeerRates>>({});
  useEffect(() => {
    setDetails(null);
    setSpeeds({});
    let dead = false;
    let timer: number | undefined;
    let previous: { at: number; bytes: Record<string, { down: number; up: number }> } | null = null;
    const tick = async () => {
      try {
        const next = await api.torrentDetails(id);
        if (!dead) {
          const at = performance.now();
          const bytes: Record<string, { down: number; up: number }> = {};
          const rates: Record<string, PeerRates> = {};
          for (const p of next.peers) {
            const key = `${p.ip}:${p.port}`;
            bytes[key] = { down: p.downloaded, up: p.uploaded };
            const prev = previous?.bytes[key];
            const seconds = previous ? (at - previous.at) / 1000 : 0;
            if (prev && seconds > 0) {
              rates[key] = { down: Math.max(0, (p.downloaded - prev.down) / seconds), up: Math.max(0, (p.uploaded - prev.up) / seconds) };
            }
          }
          previous = { at, bytes };
          setDetails(next);
          setSpeeds(rates);
        }
      } catch {
        // the torrent is gone or the app is closing
      }
      if (!dead) timer = window.setTimeout(tick, 1200);
    };
    void tick();
    return () => {
      dead = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [id]);
  const setFileSelected = (index: number, selected: boolean) => {
    setDetails((d) => (d ? { ...d, files: d.files.map((f) => (f.index === index ? { ...f, selected } : f)) } : d));
  };
  return { details, speeds, setFileSelected };
}

function shortHash(hash: string): string {
  return hash ? `${hash.slice(0, 12)}…` : '—';
}

function countryName(code: string): string {
  if (!code) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function proxyNote(proxy: string): string {
  if (!proxy) return 'Torrents use no proxy.';
  const lower = proxy.toLowerCase();
  if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) return 'Torrents use this SOCKS5 proxy. Changes apply to running torrents straight away.';
  if (lower.startsWith('http://') || lower.startsWith('https://')) return 'HTTP proxies apply to web downloads only — torrents need a socks5:// proxy.';
  return 'Torrents need a socks5:// proxy URL (or leave it empty).';
}

/** The selected torrent's details: progress, speeds, trackers, files, peers and the proxy. */
export function TorrentPanel({
  job,
  settings,
  editTrackersRequest,
  onEditTrackersConsumed,
}: {
  job: Job;
  settings: Settings | null;
  editTrackersRequest?: number;
  onEditTrackersConsumed?: () => void;
}) {
  const { details, speeds, setFileSelected } = useTorrentDetails(job.id);
  const [proxyError, setProxyError] = useState('');
  const [actionError, setActionError] = useState('');
  const [fileError, setFileError] = useState('');
  const [editingTrackers, setEditingTrackers] = useState(false);
  const [trackerDraft, setTrackerDraft] = useState('');
  const [trackerError, setTrackerError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  type PeerSortKey = 'address' | 'client' | 'country' | 'down' | 'up' | 'downloaded' | 'uploaded';
  const [peerSort, setPeerSort] = useState<{ key: PeerSortKey; asc: boolean }>({ key: 'down', asc: false });
  useEffect(() => {
    setActionError('');
    setProxyError('');
    setFileError('');
    setEditingTrackers(false);
    setTrackerDraft('');
    setTrackerError('');
    setActionBusy(false);
    setPeerSort({ key: 'down', asc: false });
  }, [job.id]);
  useEffect(() => {
    if (!editTrackersRequest) return;
    const list = details?.trackers?.length ? details.trackers : job.torrent.trackers;
    setTrackerDraft(list.join('\n'));
    setTrackerError('');
    setEditingTrackers(true);
    onEditTrackersConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTrackersRequest]);
  const toggleFile = (index: number, on: boolean) => {
    if (!details) return;
    const next = details.files.map((f) => (f.index === index ? { ...f, selected: on } : f));
    const picked = next.filter((f) => f.selected).map((f) => f.index);
    if (picked.length === 0) {
      setFileError('Keep at least one file selected.');
      return;
    }
    setFileError('');
    const all = picked.length === next.length;
    setFileSelected(index, on);
    void api.setTorrentFiles(job.id, all ? null : picked).catch((e) => {
      setFileSelected(index, !on);
      setFileError(typeof e === 'string' ? e : 'That file selection did not save.');
    });
  };
  const saveTrackers = () => {
    const { trackers: next, error } = trackerLines(trackerDraft);
    if (error) {
      setTrackerError(error);
      return;
    }
    setTrackerError('');
    setActionBusy(true);
    void api
      .setTorrentTrackers(job.id, next)
      .then(
        () => {
          setEditingTrackers(false);
          setActionBusy(false);
        },
        (e) => {
          setTrackerError(typeof e === 'string' ? e : 'The trackers did not save.');
          setActionBusy(false);
        },
      );
  };
  const [proxyInput, setProxyInput] = useState(settings?.proxy ?? '');
  useEffect(() => {
    setProxyInput(settings?.proxy ?? '');
  }, [settings?.proxy]);

  const pct = job.size > 0 ? Math.min(1, job.downloaded / job.size) : 0;
  const trackers = details?.trackers?.length ? details.trackers : job.torrent.trackers;
  const proxy = proxyInput.trim();
  const a = action(job);
  const act = (p: Promise<unknown>) => {
    setActionError('');
    void p.catch((e) => setActionError(errorText(e, 'That did not work.')));
  };
  const saveProxy = () => {
    if (!settings) return;
    const problem = proxyProblem(proxy);
    setProxyError(problem);
    if (problem) return;
    void api.patchSettings({ proxy }).catch((e) => setProxyError(errorText(e, 'The proxy did not save.')));
  };

  const peerRows = (details?.peers ?? []).map((p) => {
    const key = `${p.ip}:${p.port}`;
    return { p, key, rate: speeds[key] ?? { down: 0, up: 0 } };
  });
  const peerNum = (r: (typeof peerRows)[number], k: PeerSortKey): number => {
    if (k === 'down') return r.rate.down;
    if (k === 'up') return r.rate.up;
    if (k === 'downloaded') return r.p.downloaded;
    if (k === 'uploaded') return r.p.uploaded;
    return 0;
  };
  const peerText = (r: (typeof peerRows)[number], k: PeerSortKey): string => {
    if (k === 'address') return `${r.p.ip}:${r.p.port}`;
    if (k === 'client') return r.p.client;
    if (k === 'country') return r.p.country;
    return '';
  };
  const sortedPeers = [...peerRows].sort((a, b) => {
    const numeric = peerSort.key === 'down' || peerSort.key === 'up' || peerSort.key === 'downloaded' || peerSort.key === 'uploaded';
    const diff = numeric
      ? peerNum(a, peerSort.key) - peerNum(b, peerSort.key)
      : peerText(a, peerSort.key).localeCompare(peerText(b, peerSort.key), undefined, { numeric: true });
    const directed = peerSort.asc ? diff : -diff;
    return directed || a.p.ip.localeCompare(b.p.ip) || a.p.port - b.p.port;
  });
  const sortBy = (key: PeerSortKey) => setPeerSort((s) => ({ key, asc: s.key === key ? !s.asc : ['address', 'client', 'country'].includes(key) }));
  const peerCols: { key: PeerSortKey; label: string; numeric?: boolean }[] = [
    { key: 'address', label: 'Address' },
    { key: 'client', label: 'Client' },
    { key: 'country', label: 'Country' },
    { key: 'down', label: 'Download', numeric: true },
    { key: 'up', label: 'Upload', numeric: true },
    { key: 'downloaded', label: 'Downloaded', numeric: true },
    { key: 'uploaded', label: 'Uploaded', numeric: true },
  ];

  return (
    <>
      <div className="nm">{displayName(job)}</div>
      <LabelChips job={job} />
      {job.status === 'done' ? (
        <div className="donebar">
          <span className="pill pos">
            <Icon name="check" /> Completed
          </span>
          <span className="num">{bytes(job.size)}</span>
          <span>
            {job.phase !== 'Saved' && job.phase !== 'Seeding'
              ? job.phase
              : job.torrent.seeding
                ? '· seeding'
                : '· not seeding'}
          </span>
        </div>
      ) : (
        <>
          <div className="sub">{job.phase}</div>
          <div className="track">
            <i style={{ width: `${(pct * 100).toFixed(1)}%` }} />
          </div>
          <div className="phase num">
            {job.size > 0 ? `${(pct * 100).toFixed(1)}% · ${bytes(job.downloaded)} of ${bytes(job.size)}` : 'Size not known yet'}
          </div>
        </>
      )}
      {(job.status === 'error' || job.status === 'done') && job.error && (
        <div className="tnote" role="alert">
          {job.error}
        </div>
      )}
      <dl className="kv num">
        <div>
          <dt>Download speed</dt>
          <dd>{speed(job.speed)}</dd>
        </div>
        <div>
          <dt>Upload speed</dt>
          <dd>{speed(job.torrent.uploadSpeed)}</dd>
        </div>
        <div>
          <dt>Uploaded</dt>
          <dd>{bytes(job.torrent.uploaded)}</dd>
        </div>
        <div>
          <dt>Ratio</dt>
          <dd>{job.torrent.ratio > 0 ? job.torrent.ratio.toFixed(2) : '—'}</dd>
        </div>
        <div>
          <dt>Seeders</dt>
          <dd>{job.torrent.seeders}</dd>
        </div>
        <div>
          <dt>Peers</dt>
          <dd>{job.torrent.peers}</dd>
        </div>
        <div>
          <dt>Info hash</dt>
          <dd title={job.torrent.infoHash}>{shortHash(job.torrent.infoHash)}</dd>
        </div>
        <div>
          <dt>Saved to</dt>
          <dd title={job.dir}>{job.dir}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{clock(job.startedAt)}</dd>
        </div>
      </dl>

      <div className="tsec">
        <h3>Proxy</h3>
        <div className="joined">
          <div className="input">
            <input
              aria-label="Torrent proxy"
              placeholder="socks5://127.0.0.1:1080"
              spellCheck={false}
              value={proxyInput}
              onChange={(e) => setProxyInput(e.target.value)}
            />
          </div>
          <button onClick={saveProxy} disabled={!settings}>
            Save
          </button>
        </div>
        <div className="tnote">{proxyError || proxyNote(proxy)}</div>
      </div>

      <div className="tsec">
        <h3>Trackers</h3>
        {editingTrackers ? (
          <>
            <textarea
              aria-label="Trackers"
              className="tedit"
              spellCheck={false}
              rows={5}
              value={trackerDraft}
              onChange={(e) => setTrackerDraft(e.target.value)}
            />
            {trackerError && (
              <div className="tnote" role="alert">
                {trackerError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button className="btn" disabled={actionBusy} onClick={saveTrackers}>
                Save
              </button>
              <button
                className="btn"
                onClick={() => {
                  setEditingTrackers(false);
                  setTrackerError('');
                }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            {trackers.length === 0 ? (
              <div className="tnote">{job.torrent.fetchingMetadata ? 'Fetching metadata…' : 'No trackers yet.'}</div>
            ) : (
              <div className="tscroll">
                {trackers.map((t) => (
                  <div className="tpeer" key={t}>
                    <span title={t}>{t}</span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 8 }}>
              <button
                className="btn"
                disabled={isRunning(job) || job.torrent.fetchingMetadata || job.phase === 'Checking…' || actionBusy}
                title={isRunning(job) ? 'Pause the torrent to change its trackers' : undefined}
                onClick={() => {
                  setTrackerDraft(trackers.join('\n'));
                  setTrackerError('');
                  setEditingTrackers(true);
                }}
              >
                Edit
              </button>
            </div>
          </>
        )}
      </div>

      <div className="tsec">
        <h3>Files</h3>
        {fileError && (
          <div className="tnote" role="alert">
            {fileError}
          </div>
        )}
        {!details || details.files.length === 0 ? (
          <div className="tnote">No files listed yet.</div>
        ) : (
          <div className="tscroll">
            {details.files.map((f) => (
              <div className="tpeer" key={f.index}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <input
                    type="checkbox"
                    aria-label={`Download ${f.name}`}
                    checked={f.selected}
                    disabled={job.status === 'done' || job.torrent.fetchingMetadata}
                    onChange={(e) => toggleFile(f.index, e.target.checked)}
                  />
                  <span title={f.name}>{f.name}</span>
                </label>
                <span className="num">
                  {bytes(f.done)} of {bytes(f.length)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {details && details.peers.length > 0 && (
        <div className="tsec">
          <h3>Peers</h3>
          <div className="pscroll">
            <table className="ptable">
                <thead>
                  <tr>
                    {peerCols.map((c) => {
                      const active = peerSort.key === c.key;
                      return (
                        <th
                          key={c.key}
                          scope="col"
                          className={c.numeric ? 'num' : undefined}
                          aria-sort={active ? (peerSort.asc ? 'ascending' : 'descending') : 'none'}
                        >
                          <button type="button" onClick={() => sortBy(c.key)} title={`Sort by ${c.label}`}>
                            {c.label}
                            {active ? (peerSort.asc ? ' ↑' : ' ↓') : ''}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {sortedPeers.map(({ p, key, rate }) => (
                    <tr key={key}>
                      <td>{p.ip}:{p.port}</td>
                      <td>
                        {p.client || '—'}
                        {p.connection && <span className="ptag">{p.connection}</span>}
                      </td>
                      <td title={p.country ? countryName(p.country) : undefined}>{p.country || '—'}</td>
                      <td className="num">{rate.down > 0 ? speed(rate.down) : '—'}</td>
                      <td className="num">{rate.up > 0 ? speed(rate.up) : '—'}</td>
                      <td className="num">{bytes(p.downloaded)}</td>
                      <td className="num">{bytes(p.uploaded)}</td>
                    </tr>
                  ))}
                </tbody>
            </table>
          </div>
        </div>
      )}

      {actionError && (
        <div className="tnote" role="alert">
          {actionError}
        </div>
      )}

      <div className="tacts">
        <button className="btn" onClick={() => act(a.run())}>
          {a.label}
        </button>
        <button className="btn" onClick={() => act(api.show(job.id))}>
          Open folder
        </button>
        {job.status === 'done' && job.torrent.seeding && (
          <button
            className="btn"
            onClick={() => {
              setActionError('');
              void api.stopSeeding(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not stop seeding.'));
            }}
          >
            Stop seeding
          </button>
        )}
        {job.status === 'done' && !job.torrent.seeding && (
          <button
            className="btn"
            onClick={() => {
              setActionError('');
              void api.startSeeding(job.id).catch((e) => setActionError(typeof e === 'string' ? e : 'Could not start seeding.'));
            }}
          >
            Start seeding
          </button>
        )}
        {job.engine === 'torrent' && (job.status === 'paused' || job.status === 'done') && (
          <button
            className="btn"
            disabled={job.torrent.fetchingMetadata || job.phase === 'Checking…' || actionBusy}
            onClick={() => {
              setActionError('');
              setActionBusy(true);
              void api.torrentRecheck(job.id).then(
                () => setActionBusy(false),
                (e) => {
                  setActionError(typeof e === 'string' ? e : 'Could not recheck.');
                  setActionBusy(false);
                },
              );
            }}
          >
            Recheck
          </button>
        )}
        {job.engine === 'torrent' && job.status === 'done' && job.torrent.seeding && (
          <button
            className="btn"
            disabled={job.phase === 'Checking…' || actionBusy}
            onClick={() => {
              setActionError('');
              setActionBusy(true);
              void api.torrentReannounce(job.id).then(
                () => setActionBusy(false),
                (e) => {
                  setActionError(typeof e === 'string' ? e : 'Could not re-announce.');
                  setActionBusy(false);
                },
              );
            }}
          >
            Reannounce
          </button>
        )}
        <button className="btn danger" onClick={() => act(api.remove([job.id]))}>
          Remove
        </button>
      </div>
    </>
  );
}
