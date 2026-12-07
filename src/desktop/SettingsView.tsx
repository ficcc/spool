import { useEffect, useState } from 'react';
import { AppVersionRow } from './AppUpdate';
import { api, type Settings, type ToolsStatus } from './api';
import { startAtLogin } from './platform';

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function SettingsView({
  settings,
  onChange,
  tools,
  extOnline,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
  tools: ToolsStatus | null;
  extOnline: boolean;
}) {
  const [site, setSite] = useState('');
  const [info, setInfo] = useState<{ version: string; downloadDir: string } | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    void api.info().then(setInfo);
  }, [settings.downloadDir]);

  const save = (patch: Partial<Settings>) => void api.setSettings({ ...settings, ...patch }).then(onChange);

  return (
    <div className="settings">
      <div className="titlerow">
        <div>
          <h1>Settings</h1>
          <p className="finding">Saved as you change them.</p>
        </div>
      </div>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="head">
          <h2>Downloading</h2>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Ask before every download</b>
            <span>Shows the window with the name, quality, folder and connections before anything starts.</span>
          </div>
          <Switch on={settings.askBeforeDownload} label="Ask before every download" onChange={(v) => save({ askBeforeDownload: v })} />
        </div>
        <div className="setrow">
          <div className="l">
            <b>Save downloads to</b>
            <span className="num">{info?.downloadDir}</span>
          </div>
          <span style={{ display: 'flex', gap: 8 }}>
            {settings.downloadDir && (
              <button className="btn text" onClick={() => save({ downloadDir: '' })}>
                Use Downloads\Spool
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                void api.pickFolder(info?.downloadDir || '').then((p) => {
                  if (p) save({ downloadDir: p });
                })
              }
            >
              Change…
            </button>
          </span>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Connections per download</b>
            <span>More parts at once is usually faster; some sites allow only one.</span>
          </div>
          <div className="seg num">
            {[1, 4, 8, 16].map((n) => (
              <button key={n} aria-pressed={settings.connections === n} onClick={() => save({ connections: n })}>
                {n}
              </button>
            ))}
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Audio downloads as</b>
            <span>MP3 plays everywhere; M4A keeps the site's original quality.</span>
          </div>
          <div className="seg">
            {(['mp3', 'm4a'] as const).map((f) => (
              <button key={f} aria-pressed={settings.audioFormat === f} onClick={() => save({ audioFormat: f })}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Speed limit</b>
            <span>Used when you switch on "Limit speed" in a download's window.</span>
          </div>
          <div className="seg num">
            {[256, 1024, 4096].map((k) => (
              <button key={k} aria-pressed={settings.speedLimitKbps === k} onClick={() => save({ speedLimitKbps: k })}>
                {k >= 1024 ? `${k / 1024} MB/s` : `${k} KB/s`}
              </button>
            ))}
          </div>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Hide a download's window to the tray after Start</b>
            <span>The download keeps going. Open it again from the tray icon or the downloads list.</span>
          </div>
          <Switch on={settings.hideWindowAfterStart} label="Hide window after Start" onChange={(v) => save({ hideWindowAfterStart: v })} />
        </div>
        <div className="setrow">
          <div className="l">
            <b>Close a download's window when it finishes</b>
            <span>Otherwise it stays open showing Saved, with Play and Open folder.</span>
          </div>
          <Switch on={settings.closeWindowWhenDone} label="Close window when finished" onChange={(v) => save({ closeWindowWhenDone: v })} />
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="head">
          <h2>Browser</h2>
          <span>{extOnline ? 'Extension connected' : 'Extension not connected'}</span>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Catch downloads from the browser</b>
            <span>Files you download in Chrome or Edge open in Spool instead. Hold Alt while clicking to let the browser keep one.</span>
          </div>
          <Switch on={settings.catchDownloads} label="Catch downloads from the browser" onChange={(v) => save({ catchDownloads: v })} />
        </div>
        <div className="setrow" style={{ display: 'block' }}>
          <div className="l">
            <b>Sites where the browser keeps its downloads</b>
            <span>You can also switch a site off from the extension's popup.</span>
          </div>
          <div className="sites">
            {settings.skipSites.length === 0 && <span style={{ padding: '0 12px' }}>None</span>}
            {settings.skipSites.map((s) => (
              <span key={s}>
                {s}
                <button aria-label={`Catch downloads on ${s} again`} onClick={() => save({ skipSites: settings.skipSites.filter((x) => x !== s) })}>
                  ×
                </button>
              </span>
            ))}
          </div>
          <form
            className="field-inline"
            onSubmit={(e) => {
              e.preventDefault();
              const h = site.trim().replace(/^https?:\/\//, '').split('/')[0];
              if (h) save({ skipSites: [...settings.skipSites, h] });
              setSite('');
            }}
          >
            <div className="input" style={{ flex: 1 }}>
              <input aria-label="Add a site" placeholder="Add a site, like 1fichier.com" value={site} onChange={(e) => setSite(e.target.value)} />
            </div>
            <button className="btn" type="submit">
              Add
            </button>
          </form>
        </div>
        <div className="setrow">
          <div className="l">
            <b>The extension</b>
            <span>Add it from the Chrome Web Store, in Chrome, Edge or Brave. For YouTube, Instagram and the other big video sites, load the full version from its folder instead, in your browser's extensions page with Developer mode on.</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button className="btn" onClick={() => void api.openStore()}>
              Chrome Web Store
            </button>
            <button className="btn" onClick={() => void api.openExtensionFolder()}>
              Show its folder
            </button>
          </div>
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="head">
          <h2>Updates and start-up</h2>
          <span className="num">Spool {info?.version}</span>
        </div>
        <AppVersionRow />
        <div className="setrow">
          <div className="l">
            <b>Check for updates</b>
            <span>For Spool and yt-dlp, when Spool opens and twice a day while it runs. It always asks before installing anything.</span>
          </div>
          <Switch on={settings.checkUpdatesOnOpen} label="Check for updates on open" onChange={(v) => save({ checkUpdatesOnOpen: v })} />
        </div>
        <div className="setrow">
          <div className="l">
            <b>yt-dlp</b>
            <span className="num">
              {tools?.ready
                ? `Version ${tools.ytdlpVersion}${tools.latestYtdlp ? (tools.updateAvailable ? ` · ${tools.latestYtdlp} is available` : ' · up to date') : ''}`
                : 'Not set up yet'}
              {tools?.jsRuntime ? ` · YouTube helper: ${tools.jsRuntime}` : ''}
              {tools ? ` · ffmpeg ${tools.ffmpeg ? 'ready' : 'missing'}` : ''}
            </span>
          </div>
          <span style={{ display: 'flex', gap: 8 }}>
            {tools?.ready ? (
              tools.updateAvailable ? (
                <button className="btn primary" disabled={tools.busy} onClick={() => void api.updateTools()}>
                  {tools.busy ? 'Updating…' : 'Update now'}
                </button>
              ) : (
                <button
                  className="btn"
                  disabled={checking}
                  onClick={() => {
                    setChecking(true);
                    void api.checkUpdates().finally(() => setChecking(false));
                  }}
                >
                  {checking ? 'Checking…' : 'Check now'}
                </button>
              )
            ) : (
              <button className="btn primary" disabled={tools?.busy} onClick={() => void api.setupTools()}>
                {tools?.busy ? tools.message : 'Set up'}
              </button>
            )}
          </span>
        </div>
        <div className="setrow">
          <div className="l">
            <b>Start Spool {startAtLogin}</b>
            <span>Starts quietly in the tray, so scheduled downloads run on time and the browser always finds it.</span>
          </div>
          <Switch on={settings.startWithWindows} label={`Start ${startAtLogin}`} onChange={(v) => save({ startWithWindows: v })} />
        </div>
      </section>
    </div>
  );
}
