import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, bytes, host, type GrabItem, type GrabKind, type GrabSession } from './api';
import { FileTile, Icon } from './icons';
import { Check } from './parts';
import { TbButton, TitleBar, usePinned } from './TitleBar';
import { isMac } from './platform';

type Filter = 'all' | GrabKind;

const KIND_NAME: Record<GrabKind, string> = {
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  document: 'Documents',
  archive: 'Archives',
  program: 'Programs',
  other: 'Other',
};
const KIND_ORDER: GrabKind[] = ['image', 'video', 'audio', 'document', 'archive', 'program', 'other'];
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...KIND_ORDER.map((kind) => ({ id: kind as Filter, label: KIND_NAME[kind] })),
];

// the file tile to draw when a file's own type says nothing
const KIND_EXT: Record<GrabKind, string> = { document: 'pdf', archive: 'zip', image: 'jpg', video: 'mp4', audio: 'mp3', program: 'exe', other: '' };

const VIEW_KEY = 'sp-grab-grid';
const AT_ONCE_KEY = 'sp-grab-at-once';

function clockLength(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

function sizeText(i: GrabItem) {
  return i.size > 0 ? bytes(i.size) : '';
}

function dims(i: GrabItem) {
  return i.width > 0 && i.height > 0 ? `${i.width} × ${i.height}` : '';
}

function formatOf(i: GrabItem) {
  return i.format || i.ext.toUpperCase() || 'Unknown';
}

function typeLabel(i: GrabItem) {
  if (i.state === 'checking' && !i.ext) return 'type not known yet';
  return formatOf(i);
}

/** A picked file's picture (or its file tile), the size of a list row's slot. */
function Pic({ item, big }: { item: GrabItem; big?: boolean }) {
  // the picture that failed to show (a newer one is tried again)
  const [broken, setBroken] = useState('');
  if (item.picture && broken !== item.picture) return <img key={item.picture.length} src={item.picture} alt="" draggable={false} onError={() => setBroken(item.picture)} />;
  return <FileTile ext={item.ext || KIND_EXT[item.kind]} className={big ? 'gtile' : 'ftype'} big={big} />;
}

export function GrabWindow({ id }: { id: string }) {
  const [sess, setSess] = useState<GrabSession | null>(null);
  const [gone, setGone] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [fmt, setFmt] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [grid, setGrid] = useState(() => localStorage.getItem(VIEW_KEY) !== 'list');
  const [atOnce, setAtOnce] = useState(() => Math.min(16, Math.max(1, Number(localStorage.getItem(AT_ONCE_KEY)) || 3)));
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [peek, setPeek] = useState<{ item: GrabItem; top: number; left: number } | null>(null);
  // files whose tick box the person changed (their choice stays, whatever the checks find)
  const touched = useRef<Set<string>>(new Set());
  // files already given their first tick (so a check finishing doesn't re-tick them)
  const seen = useRef<Map<string, string>>(new Map());
  const win = useMemo(() => getCurrentWindow(), []);
  const [pinned, togglePinned] = usePinned();

  // Pictures arrive once each, beside the updates (which leave them out to stay small).
  const pictures = useRef<Map<string, string>>(new Map());
  const withPictures = (s: GrabSession): GrabSession => ({ ...s, items: s.items.map((i) => ({ ...i, picture: pictures.current.get(i.id) || i.picture })) });

  useEffect(() => {
    let updated = false;
    void api.grab(id).then((s) => {
      if (!s) return setGone(true);
      for (const i of s.items) if (i.picture) pictures.current.set(i.id, i.picture);
      // an update that came in meanwhile is newer than this first look
      if (!updated) setSess(withPictures(s));
      else setSess((cur) => (cur ? withPictures(cur) : withPictures(s)));
    });
    void api.info().then((i) => setDir((d) => d || i.downloadDir));
    // Updates are sent to this window only, so they are heard on the window itself.
    let stop: (() => void) | null = null;
    let dead = false;
    void getCurrentWebviewWindow()
      .listen<{ session: GrabSession; pictures: Record<string, string> }>('grab', ({ payload: { session, pictures: pics } }) => {
        if (session.id !== id) return;
        updated = true;
        for (const [k, v] of Object.entries(pics || {})) pictures.current.set(k, v);
        setSess(withPictures(session));
      })
      .then((un) => (dead ? un() : (stop = un)));
    return () => {
      dead = true;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // First ticks: files the page links to start ticked; pictures that are part of the page, and
  // files that turn out not to come through, start (or become) unticked.
  useEffect(() => {
    if (!sess) return;
    setPicked((prev) => {
      let next: Set<string> | null = null;
      const edit = () => (next ??= new Set(prev));
      for (const i of sess.items) {
        const was = seen.current.get(i.id);
        if (was === undefined) {
          seen.current.set(i.id, i.state);
          if (!i.partOfPage && i.state !== 'failed') edit().add(i.id);
        } else if (was !== i.state) {
          seen.current.set(i.id, i.state);
          if (i.state === 'failed' && !touched.current.has(i.id)) edit().delete(i.id);
        }
      }
      return next ?? prev;
    });
  }, [sess]);

  useEffect(() => localStorage.setItem(VIEW_KEY, grid ? 'grid' : 'list'), [grid]);
  useEffect(() => localStorage.setItem(AT_ONCE_KEY, String(atOnce)), [atOnce]);

  const items = sess?.items ?? [];
  const counts = useMemo(() => {
    const c: Partial<Record<Filter, number>> = { all: items.length };
    for (const i of items) c[i.kind] = (c[i.kind] || 0) + 1;
    return c;
  }, [items]);
  const formats = useMemo(() => {
    if (filter === 'all') return [] as [string, number][];
    const m = new Map<string, number>();
    for (const i of items) {
      if (i.kind !== filter) continue;
      const f = formatOf(i);
      m.set(f, (m.get(f) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [items, filter]);
  const activeFmt = fmt && formats.length > 1 && formats.some(([l]) => l === fmt) ? fmt : null;
  useEffect(() => {
    if (fmt && !formats.some(([l]) => l === fmt)) setFmt(null);
  }, [fmt, formats]);
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (i) =>
      (filter === 'all' || (i.kind === filter && (!activeFmt || formatOf(i) === activeFmt))) &&
      (!q || i.name.toLowerCase().includes(q) || i.text.toLowerCase().includes(q)),
  );
  const groups = KIND_ORDER.filter((k) => filter === 'all' || k === filter)
    .map((kind) => {
      const list = shown.filter((i) => i.kind === kind);
      return {
        kind,
        list,
        size: list.reduce((n, i) => n + (i.size > 0 ? i.size : 0), 0),
        allPicked: list.length > 0 && list.every((i) => picked.has(i.id)),
      };
    })
    .filter((g) => g.list.length > 0);
  const pickable = filter === 'image' || filter === 'video';
  const asGrid = pickable && grid;
  const fmtCount = filter === 'all' ? 0 : counts[filter] || 0;
  const heading = filter === 'all' ? 'All files' : activeFmt ? `${KIND_NAME[filter]} · ${activeFmt}` : KIND_NAME[filter];

  const chosen = items.filter((i) => picked.has(i.id));
  const total = chosen.reduce((n, i) => n + (i.size || 0), 0);
  const unknown = chosen.filter((i) => !(i.size > 0)).length;
  const chosenChecking = chosen.filter((i) => i.state === 'checking').length;
  const checking = items.filter((i) => i.state === 'checking').length;
  const byKind = useMemo(() => {
    const m = new Map<GrabKind, { n: number; size: number }>();
    for (const i of chosen) {
      const e = m.get(i.kind) || { n: 0, size: 0 };
      e.n += 1;
      e.size += i.size || 0;
      m.set(i.kind, e);
    }
    return KIND_ORDER.filter((k) => m.has(k)).map((k) => [k, m.get(k)!] as const);
  }, [chosen]);

  const toggle = (itemId: string) => {
    touched.current.add(itemId);
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };
  const setAll = (on: boolean) => {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const i of shown) {
        touched.current.add(i.id);
        if (on) next.add(i.id);
        else next.delete(i.id);
      }
      return next;
    });
  };
  const setGroup = (list: GrabItem[], on: boolean) => {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const i of list) {
        touched.current.add(i.id);
        if (on) next.add(i.id);
        else next.delete(i.id);
      }
      return next;
    });
  };
  const shownPicked = shown.filter((i) => picked.has(i.id)).length;

  async function download() {
    if (!chosen.length || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.grabDownload(id, { items: chosen.map((i) => i.id), dir, atOnce });
      // Spool closes this window and shows the Downloads list.
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  const showPeek = (item: GrabItem, el: HTMLElement) => {
    if (!item.picture) return;
    const r = el.getBoundingClientRect();
    const w = 300;
    const h = 260;
    const top = Math.max(48, Math.min(window.innerHeight - h - 12, r.top + r.height / 2 - h / 2));
    setPeek({ item, top, left: Math.min(window.innerWidth - w - 12, r.right + 12) });
  };

  const titleBar = (
    <TitleBar
      lead={<span className="tb-title">Grab links</span>}
      actions={<TbButton icon="pin" label={pinned ? 'Stop keeping on top' : 'Keep on top of other windows'} on={pinned} onClick={togglePinned} />}
      controls={
        !isMac && (
          <>
            <TbButton icon="minus" label="Minimise" onClick={() => void win.minimize()} />
            <TbButton icon="max" label="Maximise" onClick={() => void win.toggleMaximize()} />
            <TbButton icon="close" kind="close" label="Close (nothing is downloaded)" onClick={() => void win.close()} />
          </>
        )
      }
    />
  );

  if (gone || !sess) {
    return (
      <div className="shell">
        {titleBar}
        <div className="canvas">
          {gone ? (
            <div className="empty">
              <b>This list is gone</b>
              Grab the links again from the page.
            </div>
          ) : (
            <div className="skeleton" />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="shell" onMouseLeave={() => setPeek(null)}>
      {titleBar}
      <div className="grab">
        <div className="titlerow">
          <div>
            <h1>
              {items.length} {items.length === 1 ? 'file' : 'files'} on this page
            </h1>
            <p className="finding">
              {sess.pageTitle ? `${sess.pageTitle} · ` : ''}
              <b>{sess.site || host(sess.pageUrl)}</b>
              {checking > 0 && <span> · checking {checking}…</span>}
            </p>
          </div>
        </div>
        <div className="grab-cols">
          <div className="grab-left">
            <div className="grab-tools">
              <div className="grab-filters">
                <div className="chips grab-chips" role="tablist" aria-label="Show">
                  {FILTERS.filter((f) => f.id === 'all' || counts[f.id] || f.id === filter).map((f) => (
                    <button
                      key={f.id}
                      role="tab"
                      aria-selected={filter === f.id}
                      className={`chip ${filter === f.id ? 'solid' : ''}`}
                      onClick={() => {
                        setFilter(f.id);
                        setFmt(null);
                      }}
                    >
                      {f.label} <i className="num">{counts[f.id] || 0}</i>
                    </button>
                  ))}
                </div>
                {filter !== 'all' && formats.length > 1 && (
                  <div className="chips grab-formats" role="group" aria-label="Show format">
                    <button className={`chip ${!activeFmt ? 'solid' : ''}`} aria-pressed={!activeFmt} onClick={() => setFmt(null)}>
                      All formats <i className="num">{fmtCount}</i>
                    </button>
                    {formats.map(([label, n]) => (
                      <button key={label} className={`chip ${activeFmt === label ? 'solid' : ''}`} aria-pressed={activeFmt === label} onClick={() => setFmt(label)}>
                        {label} <i className="num">{n}</i>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <label className="grab-search">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M7 2.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9zM10.5 10.5l3 3" />
                </svg>
                <input placeholder="Filter by name" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter by name" />
              </label>
            </div>

            <div className="listhead">
              <h2>{heading}</h2>
              <div className="listtools">
                <button className="btn text sm" onClick={() => setAll(true)} disabled={!shown.length}>
                  Select all
                </button>
                <button className="btn text sm" onClick={() => setAll(false)} disabled={!shownPicked}>
                  Select none
                </button>
                <span className="meta num">
                  {shownPicked} of {shown.length} picked
                </span>
                {pickable && (
                  <div className="seg" role="group" aria-label="Show as">
                    <button aria-pressed={grid} onClick={() => setGrid(true)}>
                      Grid
                    </button>
                    <button aria-pressed={!grid} onClick={() => setGrid(false)}>
                      List
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="grab-list" onScroll={() => setPeek(null)}>
              {!shown.length ? (
                <div className="empty">
                  <b>{q ? 'No file names match' : 'Nothing of this kind'}</b>
                  {q ? 'Try another word.' : 'Pick another type above.'}
                </div>
              ) : (
                groups.map((g) => (
                  <section className="grab-group" key={g.kind}>
                    {!asGrid && (
                      <div className="grab-group-head">
                        <div className="gl">
                          <b>
                            {KIND_NAME[g.kind]}
                            {activeFmt ? ` · ${activeFmt}` : ''}
                          </b>
                          <span className="num">
                            {g.list.length} {g.list.length === 1 ? 'file' : 'files'}
                            {g.size > 0 ? ` · ${bytes(g.size)}` : ''}
                          </span>
                        </div>
                        <button
                          className="btn text sm"
                          onClick={() => setGroup(g.list, !g.allPicked)}
                          aria-label={`${g.allPicked ? 'Select none' : 'Select all'} in ${KIND_NAME[g.kind]}`}
                        >
                          {g.allPicked ? 'Select none' : 'Select all'}
                        </button>
                      </div>
                    )}
                    {asGrid ? (
                      <div className="ggrid">
                        {g.list.map((i) => {
                          const on = picked.has(i.id);
                          const len = clockLength(i.duration);
                          return (
                            <button key={i.id} className={`gcard ${on ? 'on' : ''}`} onClick={() => toggle(i.id)} aria-pressed={on} title={i.url}>
                              <span className="gpic">
                                <Pic item={i} big />
                                <span className={`box ${on ? 'on' : ''}`}>{on && <Check />}</span>
                                {len && <em className="num">{len}</em>}
                              </span>
                              <span className="gname">{i.name}</span>
                              <span className="gmeta num">
                                {i.state === 'failed' ? <span className="bad">Can't download</span> : [typeLabel(i), dims(i), sizeText(i)].filter(Boolean).join(' · ')}
                                {i.partOfPage ? ' · part of the page' : ''}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <table className="list grablist">
                        <thead>
                          <tr>
                            <th className="cb" aria-label="Picked" />
                            <th>Name</th>
                            <th className="num c-size">Size</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.list.map((i) => {
                            const on = picked.has(i.id);
                            const len = clockLength(i.duration);
                            const extra = i.kind === 'image' ? dims(i) : i.kind === 'video' ? len : '';
                            return (
                              <tr
                                key={i.id}
                                className={`row ${on ? 'picked' : 'off'}`}
                                tabIndex={0}
                                onClick={() => toggle(i.id)}
                                onKeyDown={(e) => {
                                  if (e.target !== e.currentTarget || (e.key !== ' ' && e.key !== 'Enter')) return;
                                  e.preventDefault();
                                  toggle(i.id);
                                }}
                                title={i.url}
                              >
                                <td className="cb">
                                  <span className={`box ${on ? 'on' : ''}`} role="checkbox" aria-checked={on} aria-label={`Download ${i.name}`}>
                                    {on && <Check />}
                                  </span>
                                </td>
                                <td>
                                  <div className="who">
                                    <span className="gthumb" onMouseEnter={(e) => showPeek(i, e.currentTarget)} onMouseLeave={() => setPeek(null)}>
                                      <Pic item={i} />
                                      {i.kind === 'video' && len && <em className="num">{len}</em>}
                                    </span>
                                    <div style={{ minWidth: 0 }}>
                                      <div className="name">{i.name}</div>
                                      {i.state === 'failed' ? (
                                        <div className="why">{i.error || "This file can't be downloaded."}</div>
                                      ) : (
                                        <div className="sub">
                                          {host(i.url)} · {typeLabel(i)}
                                          {i.partOfPage ? ' · part of the page' : ''}
                                          {i.text && i.text !== i.name ? ` · ${i.text}` : ''}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </td>
                                <td className="num c-size">
                                  {i.state === 'checking' ? (
                                    <span className="checking">
                                      <span className="spin" />
                                      Checking
                                    </span>
                                  ) : (
                                    <div className="two">
                                      <div>{sizeText(i) || '—'}</div>
                                      {extra && <div className="lo">{extra}</div>}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </section>
                ))
              )}
            </div>
          </div>

          <aside className="panel grab-rail">
            <div className="big num">
              <span className="pct num">
                {chosen.length} {chosen.length === 1 ? 'file' : 'files'}
              </span>
              <span className="of num">{total > 0 ? bytes(total) : ''}</span>
            </div>
            <div className="lanes-h">
              <span>{chosen.length ? 'Selected' : 'Tick the files you want'}</span>
              <span className="num">{chosenChecking ? `${chosenChecking} still checking` : unknown ? `${unknown} of unknown size` : chosen.length ? 'Sizes known' : ''}</span>
            </div>
            {byKind.length > 0 && (
              <div className="kindlanes num">
                {byKind.map(([kind, v]) => (
                  <div className="kindlane" key={kind}>
                    <span>{KIND_NAME[kind]}</span>
                    <i>
                      <b style={{ width: `${total > 0 ? Math.max(2, (v.size / total) * 100) : 100 / byKind.length}%` }} />
                    </i>
                    <span className="lo">
                      {v.n}
                      {v.size > 0 ? ` · ${bytes(v.size)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="field">
              <span className="label">Save to</span>
              <div className="joined">
                <div className="input" title={dir}>
                  <input value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Save to" spellCheck={false} />
                </div>
                <button
                  onClick={() =>
                    void api.pickFolder(dir).then((p) => {
                      if (p) setDir(p);
                    })
                  }
                >
                  Browse
                </button>
              </div>
            </div>
            <div className="field">
              <span className="label">Download at the same time</span>
              <div className="stepper" style={{ width: 140 }}>
                <button aria-label="Fewer at once" onClick={() => setAtOnce((n) => Math.max(1, n - 1))}>
                  −
                </button>
                <span className="num">{atOnce}</span>
                <button aria-label="More at once" onClick={() => setAtOnce((n) => Math.min(16, n + 1))}>
                  +
                </button>
              </div>
              <div className="hint">The rest wait their turn in Downloads.</div>
            </div>

            {error && <div className="errbox">{error}</div>}

            <div className="grab-go">
              <button className="btn primary" disabled={!chosen.length || busy || !dir.trim()} onClick={() => void download()}>
                <Icon name="downloads" />
                {busy ? 'Adding…' : chosen.length ? `Download ${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}` : 'Download'}
              </button>
              <button className="btn text" onClick={() => void win.close()}>
                Cancel
              </button>
            </div>
          </aside>
        </div>
      </div>

      {peek && (
        <div className="peek" style={{ top: peek.top, left: peek.left }} aria-hidden="true">
          <img src={peek.item.picture} alt="" />
          <div className="cap">
            <span>{peek.item.name}</span>
            <span className="num">{[dims(peek.item), clockLength(peek.item.duration), sizeText(peek.item)].filter(Boolean).join(' · ')}</span>
          </div>
        </div>
      )}
    </div>
  );
}
