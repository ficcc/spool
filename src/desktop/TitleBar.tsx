import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon, Mark, type IconName } from './icons';
import { isMac } from './platform';

export function TbButton({ icon, label, onClick, on, kind }: { icon: IconName; label: string; onClick: () => void; on?: boolean; kind?: 'close' }) {
  return (
    <button className={`tb-btn ${kind === 'close' ? 'close' : ''} ${on ? 'on' : ''}`} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : on} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** Keep on top, for the window it sits in. */
export function usePinned() {
  const win = useMemo(() => getCurrentWindow(), []);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    void win.isAlwaysOnTop().then(setPinned).catch(() => {});
  }, [win]);
  const toggle = () => {
    const next = !pinned;
    setPinned(next);
    void win.setAlwaysOnTop(next);
  };
  return [pinned, toggle] as const;
}

/**
 * Spool's own title bar (on Windows and Linux the windows have no system frame). The empty
 * parts drag the window; double-clicking them maximises it, as on any Windows title bar.
 * On macOS the system's traffic-light buttons sit at its left end instead of Spool's own.
 */
export function TitleBar({ lead, middle, actions, controls }: { lead: ReactNode; middle?: ReactNode; actions?: ReactNode; controls: ReactNode }) {
  return (
    <div className={isMac ? 'tb mac' : 'tb'} data-tauri-drag-region>
      <div className="tb-lead" data-tauri-drag-region>
        <Mark size={18} />
        {lead}
      </div>
      <div className="tb-fill" data-tauri-drag-region />
      {middle && <div className="tb-mid">{middle}</div>}
      {actions && <div className="tb-actions">{actions}</div>}
      <div className="tb-controls">{controls}</div>
    </div>
  );
}

/** Minimise, maximise/restore and close for the main window (macOS has its own). */
export function MainControls() {
  if (isMac) return null;
  return <WindowsControls />;
}

function WindowsControls() {
  const win = useMemo(() => getCurrentWindow(), []);
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    const read = () => void win.isMaximized().then(setMaxed).catch(() => {});
    read();
    const off = win.onResized(read);
    return () => void off.then((f) => f());
  }, [win]);
  return (
    <>
      <TbButton icon="minus" label="Minimise" onClick={() => void win.minimize()} />
      <TbButton icon={maxed ? 'restore' : 'max'} label={maxed ? 'Restore' : 'Maximise'} onClick={() => void win.toggleMaximize()} />
      <TbButton icon="close" kind="close" label="Close to the tray (downloads keep going)" onClick={() => void win.close()} />
    </>
  );
}
