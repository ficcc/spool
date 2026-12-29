import { useEffect, useState } from 'react';
import { api, errorText, limitText, type Settings } from './api';

function timeLeft(until: number | null): string {
  if (until === null) return 'until turned off';
  const ms = until - Date.now();
  if (ms <= 0) return 'ending…';
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins}m left`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m left`;
}

export function SpeedLimitControl({ settings, onError }: { settings: Settings; onError: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, setNow] = useState(Date.now());
  const active = settings.temporaryLimitKbps > 0 && (settings.temporaryLimitUntil === null || settings.temporaryLimitUntil > Date.now());

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);

  async function start(minutes: number | null) {
    setBusy(true);
    try {
      await api.setTemporaryLimit(settings.speedLimitKbps, minutes);
      setOpen(false);
    } catch (e) {
      onError(errorText(e, 'The temporary speed limit could not be set.'));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    try {
      await api.stopTemporaryLimit();
      setOpen(false);
    } catch (e) {
      onError(errorText(e, 'The temporary speed limit could not be stopped.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="speedctl" onClick={(e) => e.stopPropagation()}>
      <button
        className={`tb-chip ${active ? 'lit' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Temporarily limit every download"
      >
        {active ? `Limited ${limitText(settings.temporaryLimitKbps)} · ${timeLeft(settings.temporaryLimitUntil)}` : 'Temporary limit'}
      </button>
      {open && (
        <div className="speedmenu" role="menu">
          <span className="speedmenu-title">Limit downloads to {limitText(settings.speedLimitKbps)}</span>
          <button role="menuitem" disabled={busy} onClick={() => void start(15)}>
            For 15 minutes
          </button>
          <button role="menuitem" disabled={busy} onClick={() => void start(60)}>
            For 1 hour
          </button>
          <button role="menuitem" disabled={busy} onClick={() => void start(null)}>
            Until I turn it off
          </button>
          {active && (
            <button role="menuitem" className="danger" disabled={busy} onClick={() => void stop()}>
              Turn off temporary limit
            </button>
          )}
        </div>
      )}
    </div>
  );
}
