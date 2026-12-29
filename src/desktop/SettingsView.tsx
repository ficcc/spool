import { useEffect, useState } from 'react';
import { AppVersionRow } from './AppUpdate';
import { api, blocklistProblem, errorText, limitText, proxyProblem, type Settings, type ToolsStatus } from './api';
import { startAtLogin } from './platform';
import { SpeedScheduleDialog } from './SpeedScheduleDialog';
import { scheduleSummary } from './scheduleModel';

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

/** A typed number kept within its limits, or null when it isn't a number. */
function typed(text: string, min: number, max: number, whole = true): number | null {
  const t = text.trim().replace(',', '.');
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, whole ? Math.floor(n) : n));
}

export function SettingsView({
  settings,
  tools,
  extOnline,
}: {
  settings: Settings;
  tools: ToolsStatus | null;
  extOnline: boolean;
}) {
  const [site, setSite] = useState('');
  const [info, setInfo] = useState<{ version: string; downloadDir: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [ruleMatch, setRuleMatch] = useState<'ext' | 'domain'>('ext');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleDir, setRuleDir] = useState('');
  const [proxyDraft, setProxyDraft] = useState(settings.proxy);
  const [proxyError, setProxyError] = useState('');
  const [downLimit, setDownLimit] = useState(String(settings.torrentDownloadLimitKbps));
  const [upLimit, setUpLimit] = useState(String(settings.torrentUploadLimitKbps));
  const [blocklistDraft, setBlocklistDraft] = useState(settings.torrentBlocklistUrl);
  const [blocklistError, setBlocklistError] = useState('');
  const [blocklistLoadError, setBlocklistLoadError] = useState('');
  const [engineError, setEngineError] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [ratioDraft, setRatioDraft] = useState(String(settings.seedRatioLimit));
  const [timeDraft, setTimeDraft] = useState(String(settings.seedTimeLimitMinutes));
  const [maxPeersDraft, setMaxPeersDraft] = useState(String(settings.torrentMaxPeers));
  const [listenPortDraft, setListenPortDraft] = useState(String(settings.torrentListenPort));
  const [listenPortError, setListenPortError] = useState('');
  const [listenPort, setListenPort] = useState(0);
  const [listenWarning, setListenWarning] = useState('');
  const [commandDraft, setCommandDraft] = useState(settings.postDownloadCommand);
  const [saveError, setSaveError] = useState('');
  const [toolsError, setToolsError] = useState('');
  // goes up when a change has been applied, to ask the torrent engine how that went
  const [applied, setApplied] = useState(0);
  useEffect(() => {
    setCommandDraft(settings.postDownloadCommand);
  }, [settings.postDownloadCommand]);
  useEffect(() => {
    void api.info().then(setInfo).catch(() => {});
  }, [settings.downloadDir]);
  useEffect(() => {
    setProxyDraft(settings.proxy);
  }, [settings.proxy]);
  useEffect(() => {
    setDownLimit(String(settings.torrentDownloadLimitKbps));
  }, [settings.torrentDownloadLimitKbps]);
  useEffect(() => {
    setUpLimit(String(settings.torrentUploadLimitKbps));
  }, [settings.torrentUploadLimitKbps]);
  useEffect(() => {
    setRatioDraft(String(settings.seedRatioLimit));
  }, [settings.seedRatioLimit]);
  useEffect(() => {
    setTimeDraft(String(settings.seedTimeLimitMinutes));
  }, [settings.seedTimeLimitMinutes]);
  useEffect(() => {
    setBlocklistDraft(settings.torrentBlocklistUrl);
  }, [settings.torrentBlocklistUrl]);
  useEffect(() => {
    setMaxPeersDraft(String(settings.torrentMaxPeers));
  }, [settings.torrentMaxPeers]);
  useEffect(() => {
    setListenPortDraft(String(settings.torrentListenPort));
  }, [settings.torrentListenPort]);
  useEffect(() => {
    let dead = false;
    void api
      .torrentEngineStatus()
      .then((s) => {
        if (!dead) {
          setBlocklistLoadError(s.blocklistError);
          setEngineError(s.engineError);
          setListenPort(s.listenPort);
          setListenWarning(s.listenWarning);
        }
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [applied]);

  // Only what changed is sent, so two quick changes never undo each other. The new values come
  // back through the "settings" event; this answers once the torrent engine has taken them too.
  const save = (patch: Partial<Settings>) => {
    setSaveError('');
    void api
      .patchSettings(patch)
      .catch((e) => setSaveError(errorText(e, 'That setting did not save.')))
      .finally(() => setApplied((n) => n + 1));
  };
  const runTools = (p: Promise<unknown>) => {
    setToolsError('');
    void p.catch((e) => setToolsError(errorText(e, 'That did not work. Check the internet connection and try again.')));
  };
  const commitProxy = () => {
    const problem = proxyProblem(proxyDraft);
    setProxyError(problem);
    if (!problem && proxyDraft.trim() !== settings.proxy) save({ proxy: proxyDraft.trim() });
  };
  const commitCommand = () => {
    if (commandDraft.trim() !== settings.postDownloadCommand) save({ postDownloadCommand: commandDraft.trim() });
  };
  // Leaving a number field: what isn't a number puts the old value back.
  const commitNumber = (
    key: 'torrentDownloadLimitKbps' | 'torrentUploadLimitKbps' | 'seedRatioLimit' | 'seedTimeLimitMinutes' | 'torrentMaxPeers',
    text: string,
    setText: (v: string) => void,
    min: number,
    max: number,
    whole = true
  ) => {
    const n = typed(text, min, max, whole) ?? settings[key];
    setText(String(n));
    if (n !== settings[key]) save({ [key]: n });
  };
  const commitDownLimit = () => commitNumber('torrentDownloadLimitKbps', downLimit, setDownLimit, 0, 1_000_000);
  const commitUpLimit = () => commitNumber('torrentUploadLimitKbps', upLimit, setUpLimit, 0, 1_000_000);
  const commitRatio = () => commitNumber('seedRatioLimit', ratioDraft, setRatioDraft, 0, 1000, false);
  const commitTime = () => commitNumber('seedTimeLimitMinutes', timeDraft, setTimeDraft, 0, 1_000_000);
  const commitMaxPeers = () => commitNumber('torrentMaxPeers', maxPeersDraft, setMaxPeersDraft, 10, 1000);
  const commitBlocklist = () => {
    const problem = blocklistProblem(blocklistDraft);
    setBlocklistError(problem);
    if (!problem && blocklistDraft.trim() !== settings.torrentBlocklistUrl) save({ torrentBlocklistUrl: blocklistDraft.trim() });
  };
  const commitListenPort = () => {
    const n = typed(listenPortDraft, -1, 65536);
    if (n === null || !(n === 0 || (n >= 1024 && n <= 65535))) {
      setListenPortError('Use 1024–65535, or 0 for automatic.');
      return;
    }
    setListenPortError('');
    setListenPortDraft(String(n));
    if (n !== settings.torrentListenPort) save({ torrentListenPort: n });
  };

  const addRule = () => {
    // "zip, .mp4" makes a rule for each type; a site may be pasted as a whole address
    const patterns = rulePattern
      .split(/[\s,;]+/)
      .map((p) => (ruleMatch === 'ext' ? p.replace(/^[*.]+/, '') : p.replace(/^https?:\/\//i, '').split('/')[0]).toLowerCase())
      .filter(Boolean);
    const dir = ruleDir.trim();
    if (!patterns.length || !dir) return;
    save({ routingRules: [...settings.routingRules, ...[...new Set(patterns)].map((pattern) => ({ match: ruleMatch, pattern, dir }))] });
    setRulePattern('');
    setRuleDir('');
  };

  return (
    <div>
      <div className="titlerow">
        <div>
          <h1>Settings</h1>
          <p className="finding">Saved as you change them.</p>
        </div>
      </div>

      {saveError && (
        <div className="notice warn" role="alert">
          <div className="txt">
            <b>{saveError}</b>
          </div>
        </div>
      )}

      <div className="settings-grid">
        <section className="panel">
          <div className="head">
            <h2>Downloading</h2>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Ask before every download</b>
              <span>Shows the window with the name, quality, folder and connections before anything starts. Torrents show their files and folder first.</span>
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
                  void api
                    .pickFolder(info?.downloadDir || '')
                    .then((p) => {
                      if (p) save({ downloadDir: p });
                    })
                    .catch((e) => setSaveError(errorText(e, 'The folder could not be picked.')))
                }
              >
                Change…
              </button>
            </span>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Proxy</b>
              <span>Route web downloads through an http://, https:// or socks5:// proxy; torrents use socks5:// proxies. A change applies straight away. Empty means a direct connection.</span>
              {proxyError && (
                <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                  {proxyError}
                </span>
              )}
            </div>
            <div className="input" style={{ maxWidth: 280 }}>
              <input
                aria-label="Proxy"
                placeholder="socks5://127.0.0.1:1080"
                spellCheck={false}
                value={proxyDraft}
                onChange={(e) => setProxyDraft(e.target.value)}
                onBlur={commitProxy}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow" style={{ display: 'block' }}>
            <div className="l">
              <b>After a download finishes</b>
              <span>Run a command with the file and its address in the environment. Windows uses cmd, elsewhere sh. Leave empty for nothing.</span>
            </div>
            <div className="input" style={{ marginTop: 8 }}>
              <input
                aria-label="Post-download command"
                placeholder='e.g. move "%DL_FILE_PATH%" "D:\done"'
                spellCheck={false}
                value={commandDraft}
                onChange={(e) => setCommandDraft(e.target.value)}
                onBlur={commitCommand}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow" style={{ display: 'block' }}>
            <div className="l">
              <b>Routing rules</b>
              <span>Send downloads to a folder automatically by file type or the site they come from. You can still change the folder in each download window.</span>
            </div>
            <div className="sites">
              {settings.routingRules.length === 0 && <span style={{ padding: '0 12px' }}>None</span>}
              {settings.routingRules.map((r, i) => (
                <span key={i} title={`${r.pattern} → ${r.dir}`}>
                  <i>
                    {r.match === 'ext' ? 'Type' : 'Site'} · {r.pattern} → {r.dir}
                  </i>
                  <button aria-label="Remove rule" onClick={() => save({ routingRules: settings.routingRules.filter((_, n) => n !== i) })}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            <form
              className="field-inline"
              onSubmit={(e) => {
                e.preventDefault();
                addRule();
              }}
            >
              <select value={ruleMatch} onChange={(e) => setRuleMatch(e.target.value as 'ext' | 'domain')} style={{ height: 38, background: 'var(--surface)', border: '1px solid #262626', borderRadius: 10, padding: '0 10px' }} aria-label="Match on">
                <option value="ext">File type</option>
                <option value="domain">Site</option>
              </select>
              <div className="input" style={{ flex: 1 }}>
                <input aria-label="Pattern" placeholder={ruleMatch === 'ext' ? 'zip, mp4, pdf…' : 'example.com'} value={rulePattern} onChange={(e) => setRulePattern(e.target.value)} />
              </div>
              <div className="input" style={{ flex: 1 }}>
                <input aria-label="Folder" placeholder="Folder to save into" value={ruleDir} onChange={(e) => setRuleDir(e.target.value)} />
              </div>
              <button className="btn" type="submit" disabled={!rulePattern.trim() || !ruleDir.trim()}>
                Add
              </button>
            </form>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Connections per download</b>
              <span>More parts at once is usually faster; some sites allow only one.</span>
            </div>
            <div className="seg num">
              {[1, 4, 8, 16, 32].map((n) => (
                <button key={n} aria-pressed={settings.connections === n} onClick={() => save({ connections: n })}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Downloads at once</b>
              <span>The most downloads that run at the same time. The rest wait their turn. "Any" means no limit.</span>
            </div>
            <div className="seg num">
              {[0, 2, 4, 6, 8].map((n) => (
                <button key={n} aria-pressed={settings.maxConcurrent === n} onClick={() => save({ maxConcurrent: n })}>
                  {n === 0 ? 'Any' : n}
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
                  {limitText(k)}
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

        <section className="panel">
          <div className="head">
            <h2>Speed schedule</h2>
            <span>Local time</span>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Weekly limits and quiet hours</b>
              <span>Set download and upload caps for times you choose, or pause downloading during a window. Zero means no extra limit. Seed uploads follow the upload cap.</span>
            </div>
            <button className="btn" onClick={() => setScheduleOpen(true)}>
              Edit schedule…
            </button>
          </div>
          <div className="setrow">
            <div className="l">
              <span>
                {settings.speedWindows?.length
                  ? `${settings.speedWindows.length} ${settings.speedWindows.length === 1 ? 'window' : 'windows'} saved.`
                  : 'No windows saved yet.'}
                {settings.speedWindows?.length ? ` ${scheduleSummary(settings.speedWindows, clock)}` : ''}
              </span>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="head">
            <h2>Torrents</h2>
          </div>
          {engineError && (
            <div className="setrow" style={{ display: 'block' }}>
              <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                The torrent engine could not start: {engineError}
              </span>
            </div>
          )}
          <div className="setrow">
            <div className="l">
              <b>Stop seeding after download</b>
              <span>Finished torrents keep sharing in the background, like qBittorrent. Turn this on to stop as soon as the download completes.</span>
            </div>
            <Switch on={settings.stopSeedingAfterDownload} label="Stop seeding after download" onChange={(v) => save({ stopSeedingAfterDownload: v })} />
          </div>
          <div className="setrow">
            <div className="l">
              <b>Seed ratio limit</b>
              <span>Stop seeding when a torrent has uploaded this many times what it downloaded. 0 means no limit. A manual Start seeding goes past it.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Seed ratio limit"
                inputMode="decimal"
                value={ratioDraft}
                onChange={(e) => setRatioDraft(e.target.value)}
                onBlur={commitRatio}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Seed time limit</b>
              <span>Stop seeding after this many minutes of sharing. 0 means no limit.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Seed time limit (minutes)"
                inputMode="numeric"
                value={timeDraft}
                onChange={(e) => setTimeDraft(e.target.value)}
                onBlur={commitTime}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Torrent download limit</b>
              <span>Top download speed for all torrents, in KB/s. 0 means no limit. Applies straight away.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Torrent download limit"
                inputMode="numeric"
                value={downLimit}
                onChange={(e) => setDownLimit(e.target.value)}
                onBlur={commitDownLimit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Torrent upload limit</b>
              <span>Top upload speed for all seeding torrents, in KB/s. 0 means no limit. Applies straight away.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Torrent upload limit"
                inputMode="numeric"
                value={upLimit}
                onChange={(e) => setUpLimit(e.target.value)}
                onBlur={commitUpLimit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Forward the torrent port with UPnP</b>
              <span>Asks your router to open the torrent port, so more peers can connect. On by default. Applies straight away.</span>
            </div>
            <Switch on={settings.torrentUpnp} label="Forward the torrent port with UPnP" onChange={(v) => save({ torrentUpnp: v })} />
          </div>
          <div className="setrow">
            <div className="l">
              <b>Listening port</b>
              <span>Port other peers use to reach you (1024–65535). 0 picks a free port. Forward it on your router or leave UPnP on. Applies when the torrent session restarts.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Torrent listening port"
                inputMode="numeric"
                value={listenPortDraft}
                onChange={(e) => setListenPortDraft(e.target.value)}
                onBlur={commitListenPort}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          {listenPortError && (
            <div className="setrow" style={{ display: 'block' }}>
              <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                {listenPortError}
              </span>
            </div>
          )}
          <div className="setrow">
            <div className="l">
              <b>Maximum peers per torrent</b>
              <span>How many peers one torrent may connect to (10–1000). More peers can speed up a popular torrent; the session reconnects briefly when this changes.</span>
            </div>
            <div className="input" style={{ maxWidth: 140 }}>
              <input
                aria-label="Maximum peers per torrent"
                inputMode="numeric"
                value={maxPeersDraft}
                onChange={(e) => setMaxPeersDraft(e.target.value)}
                onBlur={commitMaxPeers}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          </div>
          <div className="setrow" style={{ display: 'block' }}>
            <div className="l">
              <b>Peer blocklist</b>
              <span>An http:// or https:// address for a peer blocklist (a plain or gzipped CIDR list). Empty means no blocklist.</span>
            </div>
            <div className="input" style={{ marginTop: 8 }}>
              <input
                aria-label="Peer blocklist URL"
                placeholder="https://example.com/blocklist.gz"
                spellCheck={false}
                value={blocklistDraft}
                onChange={(e) => setBlocklistDraft(e.target.value)}
                onBlur={commitBlocklist}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
            {blocklistError && (
              <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                {blocklistError}
              </span>
            )}
            {blocklistLoadError && (
            <span className="num" style={{ fontSize: 12 }}>
                The blocklist could not be loaded: {blocklistLoadError}
              </span>
            )}
          </div>
          {listenWarning && (
            <div className="setrow" style={{ display: 'block' }}>
              <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                {listenWarning}
              </span>
            </div>
          )}
          {listenPort > 0 && (
            <div className="setrow" style={{ display: 'block' }}>
              <span className="num" style={{ fontSize: 12 }}>
                Listening on port {listenPort}
                {settings.torrentUpnp ? ' · UPnP on' : ''}.
              </span>
            </div>
          )}
          <div className="setrow">
            <div className="l">
              <span>Peer country codes: IP Geolocation by DB-IP — https://db-ip.com (CC BY 4.0).</span>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="head">
            <h2>Browser</h2>
            <span>{extOnline ? 'Extension connected' : 'Extension not connected'}</span>
          </div>
          <div className="setrow">
            <div className="l">
              <b>Catch downloads from the browser</b>
              <span>While Spool is running, files you download in Chrome or Edge open here, and the browser's own download popup stays hidden. Hold Alt while clicking to let the browser keep one.</span>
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
                  <i>{s}</i>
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
                const h = site.trim().replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
                if (h && !settings.skipSites.includes(h)) save({ skipSites: [...settings.skipSites, h] });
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

        <section className="panel">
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
              {toolsError && (
                <span role="alert" style={{ color: '#f87171', fontSize: 12 }}>
                  {toolsError}
                </span>
              )}
            </div>
            <span style={{ display: 'flex', gap: 8 }}>
              {tools?.ready && tools.missing.length > 0 && (
                <button className="btn" disabled={tools.busy} title={`Adds ${tools.missing.join(', ')}`} onClick={() => runTools(api.setupTools())}>
                  {tools.busy ? 'Working…' : "Add what's missing"}
                </button>
              )}
              {tools?.ready ? (
                tools.updateAvailable ? (
                  <button className="btn primary" disabled={tools.busy} onClick={() => runTools(api.updateTools())}>
                    {tools.busy ? 'Updating…' : 'Update now'}
                  </button>
                ) : (
                  <button
                    className="btn"
                    disabled={checking}
                    onClick={() => {
                      setChecking(true);
                      runTools(api.checkUpdates().finally(() => setChecking(false)));
                    }}
                  >
                    {checking ? 'Checking…' : 'Check now'}
                  </button>
                )
              ) : (
                <button className="btn primary" disabled={tools?.busy} onClick={() => runTools(api.setupTools())}>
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
      {scheduleOpen && <SpeedScheduleDialog settings={settings} close={() => setScheduleOpen(false)} />}
    </div>
  );
}
