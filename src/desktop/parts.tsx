import { useEffect, useRef, useState } from 'react';
import { extOf, type Job } from './api';
import { FileTile } from './icons';

export { Mark } from './icons';

/** The download's picture, or its file type when it has none (or it fails to load). */
export function Thumb({ job, className = 'thumb' }: { job: Job; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (job.thumbnail && !broken) return <img className={className} src={job.thumbnail} alt="" onError={() => setBroken(true)} />;
  return <FileTile ext={extOf(job)} className="ftype" />;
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
