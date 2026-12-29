import { useEffect, useRef, useState } from 'react';
import { extOf, type Job } from './api';
import { FileTile } from './icons';
import { chooseArtwork, type ArtSource } from './fileIdentity';

export { Mark } from './icons';

/** The download's picture, page preview, site icon or its Spool file mark. */
export function Thumb({ job, className = 'thumb', big = false }: { job: Job; className?: string; big?: boolean }) {
  const [failed, setFailed] = useState<Set<ArtSource>>(new Set());
  const artKey = `${job.id}\n${job.thumbnail}\n${job.pagePreview}\n${job.siteIcon}`;
  useEffect(() => setFailed(new Set()), [artKey]);
  const art = chooseArtwork(job, failed);
  const reject = (source: ArtSource) =>
    setFailed((prev) => {
      if (prev.has(source)) return prev;
      const next = new Set(prev);
      next.add(source);
      return next;
    });
  if (art.kind === 'image') {
    return (
      <img
        className={className}
        src={art.src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => reject(art.source)}
      />
    );
  }
  if (art.kind === 'site-icon') {
    return (
      <div className={`${className} siteart ${big ? 'big' : ''}`}>
        <img
          src={art.src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => reject('site-icon')}
        />
        {extOf(job) && <span className="markext">{extOf(job).toUpperCase()}</span>}
      </div>
    );
  }
  return <FileTile ext={extOf(job)} className={className === 'thumb' ? 'ftype' : className} big={big} />;
}

/** One line per connection, filled as far as that part has got. */
export function Lanes({ job }: { job: Job }) {
  const parts = job.parts;
  const finished = parts.filter((p) => p.start + p.done > p.end).length;
  return (
    <>
      <div className="lanes-h num">
        <span>{parts.length} segments</span>
        <span>
          {job.status === 'paused'
            ? 'each picks up where it stopped'
            : finished === parts.length
              ? 'all parts received'
              : finished
                ? `${finished} finished · ${parts.length - finished} receiving`
                : 'all receiving'}
        </span>
      </div>
      <div className="lanes num">
        {parts.map((p, i) => {
          const size = p.end - p.start + 1;
          const pct = size > 0 ? Math.min(1, p.done / size) : 0;
          return (
            <div className="lane" key={i}>
              <i>
                <b style={{ width: `${(pct * 100).toFixed(1)}%` }} />
              </i>
              <span>{pct >= 1 ? 'done' : `${Math.floor(pct * 100)}%`}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function Check() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M1.5 5.2l2.2 2.2L8.5 2.6" fill="none" stroke="#000" strokeWidth="1.6" />
    </svg>
  );
}

/** A tiny throughput sparkline: the last ~30 s of speed, sampled as updates arrive. */
export function Sparkline({ speed, width = 96, height = 24 }: { speed: number; width?: number; height?: number }) {
  const history = useRef<number[]>([]);
  useEffect(() => {
    const h = history.current;
    h.push(speed);
    if (h.length > 60) h.shift();
  }, [speed]);
  const h = history.current;
  if (h.length < 2) return null;
  const max = Math.max(1, ...h);
  const pts = h.map((v, i) => `${(i / (h.length - 1)) * width},${height - 1 - (v / max) * (height - 2)}`).join(' ');
  return (
    <svg width={width} height={height} className="spark" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
