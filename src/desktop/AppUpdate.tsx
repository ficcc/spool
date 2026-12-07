import { useEffect, useState } from 'react';
import { api, bytes, isRunning, olderVersion, on, type AppUpdate, type ExtensionInfo, type Job } from './api';

/** The first line of the release notes ("Videos from the big sites download whole."), short. */
function summary(notes: string): string {
  const line = notes.split('\n').map((l) => l.replace(/[*_`#>]/g, '').trim()).find((l) => l && !l.startsWith('-')) || '';
  return line.length > 160 ? `${line.slice(0, 157).trimEnd()}…` : line;
}

/** Spool's own update, and a browser extension left older than the app (main window, top). */
export function UpdateNotices({ jobs }: { jobs: Job[] }) {
  const [up, setUp] = useState<AppUpdate | null>(null);
  const [ext, setExt] = useState<ExtensionInfo | null>(null);
  const [later, setLater] = useState(() => sessionStorage.getItem('sp-update-later') || '');
  const [extSeen, setExtSeen] = useState(() => localStorage.getItem('sp-ext-reminded') || '');
  const [installError, setInstallError] = useState('');

  useEffect(() => {
    void api.appUpdate().then(setUp);
    void api.extensionInfo().then(setExt);
    const offs = [on<AppUpdate>('app-update', setUp), on<ExtensionInfo>('ext-info', setExt)];
    return () => offs.forEach((f) => f());
  }, []);

  if (!up) return null;
  const busy = jobs.filter((j) => isRunning(j) || j.status === 'queued').length;
  const install = () => {
    setInstallError('');
    void api.installAppUpdate().catch((e) => setInstallError(String(e)));
  };
  const notices = [];

  if (up.state === 'downloading' || up.state === 'installing') {
    const pct = up.total > 0 ? Math.min(100, Math.floor((up.downloaded / up.total) * 100)) : 0;
    notices.push(
      <div className="notice" role="status" key="up">
        <span className="spin" />
        <div className="txt">
          <b>{up.state === 'installing' ? `Installing Spool ${up.available}…` : `Downloading Spool ${up.available}…${up.total ? ` ${pct}%` : ''}`}</b>
          <span>
            {up.state === 'installing'
              ? 'Spool closes and opens again in a moment.'
              : up.total
                ? `${bytes(up.downloaded)} of ${bytes(up.total)}`
                : 'Starting the download.'}
          </span>
        </div>
      </div>
    );
  } else if (up.available && (up.state === 'error' || installError)) {
    notices.push(
      <div className="notice warn" role="alert" key="up">
        <div className="txt">
          <b>Spool {up.available} didn't install</b>
          <span>{installError || up.error} You can try again, or download it from the releases page.</span>
        </div>
        <button className="btn text" onClick={() => void api.openReleases()}>
          Releases page
        </button>
        <button className="btn primary" onClick={install}>
          Try again
        </button>
      </div>
    );
  } else if (up.available && later !== up.available) {
    const what = summary(up.notes);
    notices.push(
      <div className="notice update" role="status" key="up">
        <div className="txt">
          <b>Spool {up.available} is ready</b>
          <span>
            {what ? `${what} ` : ''}
            {up.canInstall
              ? busy
                ? busy === 1 ? 'Your download pauses for the restart and carries on after it.' : `Your ${busy} downloads pause for the restart and carry on after it.`
                : 'It installs in a few seconds and Spool opens again.'
              : 'Download the new version from the releases page.'}
          </span>
        </div>
        <button
          className="btn text"
          onClick={() => {
            sessionStorage.setItem('sp-update-later', up.available);
            setLater(up.available);
          }}
        >
          Later
        </button>
        {up.canInstall ? (
          <button className="btn primary" onClick={install}>
            Install and restart
          </button>
        ) : (
          <button className="btn primary" onClick={() => void api.openReleases()}>
            Download
          </button>
        )}
      </div>
    );
  } else if (up.justUpdated && later !== `done-${up.current}`) {
    notices.push(
      <div className="notice" role="status" key="up">
        <div className="txt">
          <b>Spool is now version {up.current}</b>
          <span>Downloads that were running when it updated have carried on.</span>
        </div>
        <button className="btn text" onClick={() => void api.openReleases()}>
          What's new
        </button>
        <button
          className="btn text"
          onClick={() => {
            sessionStorage.setItem('sp-update-later', `done-${up.current}`);
            setLater(`done-${up.current}`);
          }}
        >
          Dismiss
        </button>
      </div>
    );
  }

  // A store copy of the extension updates by itself; a folder copy only when reloaded.
  if (ext && ext.version && ext.installType === 'development' && olderVersion(ext.version, up.current) && extSeen !== up.current) {
    notices.push(
      <div className="notice" role="status" key="ext">
        <div className="txt">
          <b>Your browser extension is still version {ext.version}</b>
          <span>
            Spool {up.current} comes with a newer one. In your browser's extensions page, press the reload arrow on Spool. If you loaded it from a folder you
            downloaded, load Spool's own copy instead (Show its folder): it stays up to date with Spool.
          </span>
        </div>
        <button className="btn text" onClick={() => void api.openExtensionFolder()}>
          Show its folder
        </button>
        <button
          className="btn text"
          onClick={() => {
            localStorage.setItem('sp-ext-reminded', up.current);
            setExtSeen(up.current);
          }}
        >
          Dismiss
        </button>
      </div>
    );
  }
  return <>{notices}</>;
}

/** The "Spool" row in Settings: its version, the newest one, and Check now. */
export function AppVersionRow() {
  const [up, setUp] = useState<AppUpdate | null>(null);
  useEffect(() => {
    void api.appUpdate().then(setUp);
    return on<AppUpdate>('app-update', setUp);
  }, []);
  if (!up) return null;
  const line =
    up.state === 'checking'
      ? 'Checking…'
      : up.available
        ? `Version ${up.current} · ${up.available} is available`
        : up.state === 'error'
          ? `Version ${up.current} · ${up.error}`
          : up.checkedAt
            ? `Version ${up.current} · up to date`
            : `Version ${up.current}`;
  return (
    <div className="setrow">
      <div className="l">
        <b>Spool</b>
        <span className="num">{line}</span>
      </div>
      {up.available && up.canInstall ? (
        <button className="btn primary" disabled={up.state === 'downloading' || up.state === 'installing'} onClick={() => void api.installAppUpdate().catch(() => {})}>
          Install and restart
        </button>
      ) : (
        <button className="btn" disabled={up.state === 'checking'} onClick={() => void api.checkAppUpdate()}>
          Check now
        </button>
      )}
    </div>
  );
}
