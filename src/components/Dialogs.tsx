import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Lightbulb,
  Play,
  Puzzle,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSettings, CategoryItem, DownloadItem } from '../types';
import { TIPS_OF_THE_DAY } from '../data/initialData';
import { downloadExtensionZip, formatBytes } from '../utils/formatters';

interface ModalShellProps {
  title: string;
  onClose: () => void;
  maxWidthClass?: string;
  children: React.ReactNode;
}

const ModalShell: React.FC<ModalShellProps> = ({
  title,
  onClose,
  maxWidthClass = 'max-w-lg',
  children,
}) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3">
    <div
      className={`w-full ${maxWidthClass} rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 shadow-2xl overflow-hidden text-xs`}
    >
      <div className="flex items-center justify-between px-3.5 py-2 bg-gradient-to-r from-sky-700 to-blue-800 text-white">
        <span className="font-semibold">{title}</span>
        <button type="button" onClick={onClose} className="p-0.5 rounded hover:bg-white/20">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-4">{children}</div>
    </div>
  </div>
);

/* 1. Add URL / Batch Links Dialog */
export const AddUrlDialog: React.FC<{
  initialBatchMode?: boolean;
  initialText?: string;
  onClose: () => void;
  onSubmitUrls: (urls: string[]) => void;
}> = ({ initialBatchMode = false, initialText = '', onClose, onSubmitUrls }) => {
  const [batchMode, setBatchMode] = useState(initialBatchMode);
  const [singleUrl, setSingleUrl] = useState(initialText);
  const [batchText, setBatchText] = useState(initialText);
  const [useAuth, setUseAuth] = useState(false);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleOk = (e: React.FormEvent) => {
    e.preventDefault();
    const rawList = batchMode
      ? batchText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [singleUrl.trim()].filter(Boolean);

    if (rawList.length === 0) {
      setError('Please enter at least one valid URL.');
      return;
    }
    const normalized = rawList.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`));
    onSubmitUrls(normalized);
  };

  return (
    <ModalShell title="Enter new address to download" onClose={onClose}>
      <form onSubmit={handleOk} className="space-y-3">
        <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
          <button
            type="button"
            onClick={() => setBatchMode(false)}
            className={`px-2.5 py-1 rounded font-medium ${
              !batchMode ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-800'
            }`}
          >
            Single Address
          </button>
          <button
            type="button"
            onClick={() => setBatchMode(true)}
            className={`px-2.5 py-1 rounded font-medium ${
              batchMode ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-800'
            }`}
          >
            Batch Links
          </button>
        </div>

        {!batchMode ? (
          <div className="space-y-1">
            <label className="font-medium block">Address:</label>
            <input
              type="text"
              autoFocus
              value={singleUrl}
              onChange={(e) => {
                setSingleUrl(e.target.value);
                setError('');
              }}
              placeholder="https://example.com/video.mp4"
              className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
        ) : (
          <div className="space-y-1">
            <label className="font-medium block">Addresses (one URL per line):</label>
            <textarea
              rows={5}
              autoFocus
              value={batchText}
              onChange={(e) => {
                setBatchText(e.target.value);
                setError('');
              }}
              placeholder={'https://example.com/part1.mp4\nhttps://example.com/part2.mp4'}
              className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px]"
            />
          </div>
        )}

        <div className="pt-1 space-y-2 border-t border-slate-200 dark:border-slate-800">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={useAuth} onChange={(e) => setUseAuth(e.target.checked)} />
            <span>Use authorization</span>
          </label>
          {useAuth && (
            <div className="grid grid-cols-2 gap-2 pl-5">
              <input
                type="text"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="Login"
                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          )}
        </div>

        {error && <div className="text-rose-600 dark:text-rose-400">{error}</div>}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            OK
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

/* 2. Download File Info ("Start Download") Dialog */
export const StartDownloadDialog: React.FC<{
  url: string;
  initialFileName: string;
  initialCategoryId: string;
  initialSizeBytes: number;
  initialDescription: string;
  categories: CategoryItem[];
  onClose: () => void;
  onConfirm: (opts: {
    fileName: string;
    categoryId: string;
    description: string;
    mode: 'now' | 'later';
    queueId: 'main' | 'sync';
  }) => void;
}> = ({
  url,
  initialFileName,
  initialCategoryId,
  initialSizeBytes,
  initialDescription,
  categories,
  onClose,
  onConfirm,
}) => {
  const [fileName, setFileName] = useState(initialFileName);
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [description, setDescription] = useState(initialDescription);
  const [queueId, setQueueId] = useState<'main' | 'sync'>('main');

  const selectedCat = categories.find((c) => c.id === categoryId) || categories[0];

  return (
    <ModalShell title="Download File Info" onClose={onClose}>
      <div className="space-y-3">
        <div className="space-y-1">
          <label className="text-slate-500 block">URL</label>
          <div className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 font-mono text-[11px] truncate">
            {url}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="font-medium block">Category</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="font-medium block">Estimated Size</label>
            <div className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 tabular-nums">
              {initialSizeBytes > 0 ? formatBytes(initialSizeBytes) : 'Auto-detect on connect'}
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <label className="font-medium block">Save As</label>
          <input
            type="text"
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
          <div className="text-[11px] text-slate-500">
            Destination folder: {selectedCat?.saveFolder || 'Downloads'}/{fileName}
          </div>
        </div>

        <div className="space-y-1">
          <label className="font-medium block">Description</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500">Queue:</span>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value as 'main' | 'sync')}
              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="main">Main Download Queue</option>
              <option value="sync">Synchronization Queue</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onConfirm({ fileName, categoryId, description, mode: 'later', queueId })
              }
              className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium"
            >
              Download Later
            </button>
            <button
              type="button"
              onClick={() =>
                onConfirm({ fileName, categoryId, description, mode: 'now', queueId })
              }
              className="px-3.5 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
            >
              Start Download
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};

/* 3. Options Dialog */
export const OptionsDialog: React.FC<{
  settings: AppSettings;
  onSave: (next: AppSettings) => void;
  onClose: () => void;
}> = ({ settings, onSave, onClose }) => {
  const [draft, setDraft] = useState<AppSettings>({ ...settings });
  const [tab, setTab] = useState<'general' | 'filetypes' | 'connection' | 'saveto' | 'proxy' | 'sounds'>('general');
  const [extText, setExtText] = useState(settings.autoCaptureExtensions.join(' '));

  const saveAndClose = () => {
    onSave({
      ...draft,
      autoCaptureExtensions: extText
        .split(/[\s,]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    });
    onClose();
  };

  return (
    <ModalShell title="StreamPulse Configuration" onClose={onClose} maxWidthClass="max-w-2xl">
      <div className="flex flex-wrap gap-1 border-b border-slate-300 dark:border-slate-700 pb-2 mb-3">
        {(
          [
            ['general', 'General'],
            ['filetypes', 'File Types'],
            ['connection', 'Connection'],
            ['saveto', 'Downloads'],
            ['proxy', 'Proxy'],
            ['sounds', 'Sounds'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-1 rounded font-medium ${
              tab === id
                ? 'bg-sky-600 text-white'
                : 'bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-[240px] space-y-3">
        {tab === 'general' && (
          <div className="space-y-3">
            <label className="flex items-center gap-2 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={draft.browserIntegration}
                onChange={(e) => setDraft({ ...draft, browserIntegration: e.target.checked })}
              />
              <span>Enable Browser Extension &amp; Video Grabber Panel integration</span>
            </label>

            <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-2.5">
              <div className="font-semibold">Download panel for web-players in browsers</div>
              <div className="flex items-center gap-4">
                <span>Panel view:</span>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={draft.floatingPanelMode === 'full'}
                    onChange={() => setDraft({ ...draft, floatingPanelMode: 'full' })}
                  />
                  <span>Full mode</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={draft.floatingPanelMode === 'mini'}
                    onChange={() => setDraft({ ...draft, floatingPanelMode: 'mini' })}
                  />
                  <span>Mini mode</span>
                </label>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.dontCaptureAutoFromPlayers}
                  onChange={(e) =>
                    setDraft({ ...draft, dontCaptureAutoFromPlayers: e.target.checked })
                  }
                />
                <span>Don&apos;t capture downloads from web-players automatically (show popup instead)</span>
              </label>
              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="space-y-1">
                  <span className="text-slate-500 block">Min video size (KB):</span>
                  <input
                    type="number"
                    value={draft.minVideoSizeKb}
                    onChange={(e) => setDraft({ ...draft, minVideoSizeKb: Number(e.target.value) || 0 })}
                    className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-500 block">Min audio size (KB):</span>
                  <input
                    type="number"
                    value={draft.minAudioSizeKb}
                    onChange={(e) => setDraft({ ...draft, minAudioSizeKb: Number(e.target.value) || 0 })}
                    className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {tab === 'filetypes' && (
          <div className="space-y-2.5">
            <div className="font-medium">
              Automatically start downloading the following file types:
            </div>
            <textarea
              rows={5}
              value={extText}
              onChange={(e) => setExtText(e.target.value)}
              className="w-full p-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px]"
            />
            <div className="font-medium">Don&apos;t show download panel for the following sites:</div>
            <textarea
              rows={3}
              value={draft.panelExceptions}
              onChange={(e) => setDraft({ ...draft, panelExceptions: e.target.value })}
              className="w-full p-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px]"
            />
          </div>
        )}

        {tab === 'connection' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="font-medium block">Connection Type / Speed</label>
              <select
                value={draft.connectionPreset}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    connectionPreset: e.target.value as AppSettings['connectionPreset'],
                  })
                }
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="high">High speed: Direct connection (Ethernet/Cable/Fiber/Wi-Fi)</option>
                <option value="medium">Medium speed: DSL / Mobile 4G</option>
                <option value="low">Low speed: Mobile Edge / Metered</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="font-medium block">
                Max. connections number per download: <strong>{draft.maxConnections}</strong>
              </label>
              <input
                type="range"
                min={1}
                max={16}
                value={draft.maxConnections}
                onChange={(e) => setDraft({ ...draft, maxConnections: Number(e.target.value) })}
                className="w-full"
              />
              <p className="text-[11px] text-slate-500">
                Splits each file into parallel byte-range connections for maximum throughput.
              </p>
            </div>
          </div>
        )}

        {tab === 'saveto' && (
          <div className="space-y-2.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.showStartDialog}
                onChange={(e) => setDraft({ ...draft, showStartDialog: e.target.checked })}
              />
              <span>Show start download dialog before fetching</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.showCompleteDialog}
                onChange={(e) => setDraft({ ...draft, showCompleteDialog: e.target.checked })}
              />
              <span>Show download complete notification dialog</span>
            </label>
          </div>
        )}

        {tab === 'proxy' && (
          <div className="space-y-2.5">
            {(
              [
                ['none', 'No proxy / direct browser connection'],
                ['system', 'Use browser / system proxy settings'],
                ['manual', 'Manual HTTP/SOCKS proxy configuration'],
              ] as const
            ).map(([val, label]) => (
              <label key={val} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={draft.proxyMode === val}
                  onChange={() => setDraft({ ...draft, proxyMode: val })}
                />
                <span>{label}</span>
              </label>
            ))}
            {draft.proxyMode === 'manual' && (
              <div className="grid grid-cols-[1fr_100px] gap-2 pl-5">
                <input
                  type="text"
                  value={draft.proxyHost}
                  onChange={(e) => setDraft({ ...draft, proxyHost: e.target.value })}
                  placeholder="Proxy host (e.g. 127.0.0.1)"
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="text"
                  value={draft.proxyPort}
                  onChange={(e) => setDraft({ ...draft, proxyPort: e.target.value })}
                  placeholder="Port"
                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            )}
          </div>
        )}

        {tab === 'sounds' && (
          <div className="space-y-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.playSounds}
                onChange={(e) => setDraft({ ...draft, playSounds: e.target.checked })}
              />
              <span>Play sound cues on Download Complete / Failed events</span>
            </label>
          </div>
        )}
      </div>

      <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={saveAndClose}
          className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
        >
          OK
        </button>
      </div>
    </ModalShell>
  );
};

/* 4. Scheduler Dialog */
export const SchedulerDialog: React.FC<{
  downloads: DownloadItem[];
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onReorderQueue: (id: string, dir: 'up' | 'down') => void;
  onRemoveFromQueue: (id: string) => void;
  onStartQueue: (queueId: 'main' | 'sync') => void;
  onStopQueue: (queueId: 'main' | 'sync') => void;
  onClose: () => void;
}> = ({
  downloads,
  settings,
  onUpdateSettings,
  onReorderQueue,
  onRemoveFromQueue,
  onStartQueue,
  onStopQueue,
  onClose,
}) => {
  const [queueId, setQueueId] = useState<'main' | 'sync'>('main');
  const queueItems = downloads.filter((d) => d.queueId === queueId);

  return (
    <ModalShell title="Scheduler & Download Queues" onClose={onClose} maxWidthClass="max-w-xl">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-medium">Queue:</span>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value as 'main' | 'sync')}
              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="main">Main Download Queue</option>
              <option value="sync">Synchronization Queue</option>
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onStartQueue(queueId)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>Start now</span>
            </button>
            <button
              type="button"
              onClick={() => onStopQueue(queueId)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>Stop</span>
            </button>
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-950 max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-900">
          {queueItems.length === 0 ? (
            <div className="p-6 text-center text-slate-400">No items in this queue.</div>
          ) : (
            queueItems.map((item) => (
              <div key={item.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium truncate">{item.fileName}</div>
                  <div className="text-[10px] text-slate-400">{item.status}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onReorderQueue(item.id, 'up')}
                    className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800"
                    title="Move item up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onReorderQueue(item.id, 'down')}
                    className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800"
                    title="Move item down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveFromQueue(item.id)}
                    className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950 text-rose-600"
                    title="Remove item from queue"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
          <label className="flex items-center gap-2">
            <span>Download</span>
            <input
              type="number"
              min={1}
              max={8}
              value={settings.queueConcurrentLimit}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  queueConcurrentLimit: Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                })
              }
              className="w-14 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
            <span>files at the same time</span>
          </label>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.scheduleEnabled}
              onChange={(e) =>
                onUpdateSettings({ ...settings, scheduleEnabled: e.target.checked })
              }
            />
            <span>Start daily at</span>
            <input
              type="time"
              value={settings.scheduleStartTime}
              onChange={(e) =>
                onUpdateSettings({ ...settings, scheduleStartTime: e.target.value })
              }
              className="px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* 5. File Properties Dialog */
export const FilePropertiesDialog: React.FC<{
  item: DownloadItem;
  onUpdate: (id: string, patch: Partial<DownloadItem>) => void;
  onClose: () => void;
}> = ({ item, onUpdate, onClose }) => {
  const [desc, setDesc] = useState(item.description);
  const [savePath, setSavePath] = useState(item.savePath);

  return (
    <ModalShell title={`File Properties — ${item.fileName}`} onClose={onClose}>
      <div className="space-y-2.5">
        <div className="grid grid-cols-[110px_1fr] gap-y-1.5">
          <span className="text-slate-500">Type / Format:</span>
          <span>{item.format || 'File'} {item.resolution ? `(${item.resolution})` : ''}</span>
          <span className="text-slate-500">Size:</span>
          <span>{item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '(unknown)'}</span>
          <span className="text-slate-500">Last try:</span>
          <span>{item.lastTryDate}</span>
          <span className="text-slate-500">Status:</span>
          <span className="capitalize">{item.status}</span>
        </div>

        <div className="space-y-1">
          <label className="text-slate-500 block">Address (URL):</label>
          <div className="px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 font-mono text-[11px] break-all">
            {item.url}
          </div>
        </div>

        <div className="space-y-1">
          <label className="font-medium block">Save To:</label>
          <input
            type="text"
            value={savePath}
            onChange={(e) => setSavePath(e.target.value)}
            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>

        <div className="space-y-1">
          <label className="font-medium block">Description:</label>
          <input
            type="text"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onUpdate(item.id, { description: desc, savePath });
              onClose();
            }}
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            OK
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* 6. Real Browser Extension Package & Setup Modal */
export const ExtensionInstallModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [downloading, setDownloading] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleDownloadZip = async () => {
    setDownloading(true);
    setErr(null);
    try {
      await downloadExtensionZip();
      setDone(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <ModalShell title="StreamPulse Browser Extension (Manifest V3)" onClose={onClose} maxWidthClass="max-w-xl">
      <div className="space-y-3">
        <div className="flex items-start gap-3 p-3 rounded-lg bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800">
          <Puzzle className="w-6 h-6 text-sky-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-sm text-sky-900 dark:text-sky-100">
              Run the Video Popup &amp; Multi-Segment Engine Directly in Your Browser
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              This real Manifest V3 extension injects a floating <strong>&ldquo;Download this video&rdquo;</strong> corner popup on web players across sites, sniffs MP4 / WebM / HLS (.m3u8) / DASH streams via <code>webRequest</code> + DOM hooks, and runs parallel byte-range downloads right inside Chrome, Edge, Brave, or Opera.
            </p>
          </div>
        </div>

        <ol className="list-decimal pl-5 space-y-1.5 text-slate-700 dark:text-slate-200">
          <li>Click <strong>Download Extension (.zip)</strong> below and extract the folder on your computer.</li>
          <li>Open <code>chrome://extensions</code> (or <code>edge://extensions</code>) in your browser.</li>
          <li>Turn on <strong>Developer mode</strong> in the top-right corner.</li>
          <li>Click <strong>Load unpacked</strong> and select the extracted folder. The StreamPulse popup will appear automatically on video sites.</li>
        </ol>

        {err && <div className="text-rose-600 dark:text-rose-400">{err}</div>}
        {done && (
          <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-4 h-4" />
            <span>Downloaded streampulse-browser-extension-mv3.zip!</span>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
          >
            Close
          </button>
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadZip}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            <span>{downloading ? 'Packaging ZIP...' : 'Download Extension (.zip)'}</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* 7. Add Category Dialog */
export const AddCategoryDialog: React.FC<{
  onAdd: (cat: CategoryItem) => void;
  onClose: () => void;
}> = ({ onAdd, onClose }) => {
  const [name, setName] = useState('');
  const [exts, setExts] = useState('mkv mov webm');
  const [folder, setFolder] = useState('Downloads/Custom');

  return (
    <ModalShell title="Add Category" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onAdd({
            id: `cat_${Date.now()}`,
            name: name.trim(),
            extensions: exts.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean),
            saveFolder: folder.trim() || 'Downloads',
            rememberLastPath: true,
          });
          onClose();
        }}
        className="space-y-3"
      >
        <div className="space-y-1">
          <label className="font-medium block">Category name</label>
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. 4K Clips"
            className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <div className="space-y-1">
          <label className="font-medium block">Automatically put file types (space separated):</label>
          <input
            type="text"
            value={exts}
            onChange={(e) => setExts(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <div className="space-y-1">
          <label className="font-medium block">Default folder:</label>
          <input
            type="text"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            Add Category
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

/* 8. Tip of the Day Dialog */
export const TipOfDayDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [idx, setIdx] = useState(0);

  return (
    <ModalShell title="Tip of the Day" onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
            <Lightbulb className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-sm">Did you know...</div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              {TIPS_OF_THE_DAY[idx]}
            </p>
          </div>
        </div>
        <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setIdx((i) => (i + 1) % TIPS_OF_THE_DAY.length)}
            className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
          >
            Next Tip
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/* 9. About Dialog */
export const AboutDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <ModalShell title="About StreamPulse Download Manager" onClose={onClose}>
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-sky-500 to-blue-700 text-white font-bold text-lg flex items-center justify-center shadow">
          SP
        </div>
        <div>
          <div className="font-bold text-sm">StreamPulse Download Manager</div>
          <div className="text-slate-500">Web Manager + Manifest V3 Browser Extension Engine</div>
        </div>
      </div>
      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
        Multi-connection segmented downloader with browser extension video sniffing, floating web-player popup controls, speed limiter, queues, and category auto-sorting.
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold"
        >
          OK
        </button>
      </div>
    </div>
  </ModalShell>
);

/* 10. Download Complete Dialog */
export const DownloadCompleteDialog: React.FC<{
  item: DownloadItem;
  onSave: (item: DownloadItem) => void;
  onClose: () => void;
}> = ({ item, onSave, onClose }) => (
  <ModalShell title="Download Complete" onClose={onClose}>
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <div className="font-semibold text-sm truncate">{item.fileName}</div>
          <div className="text-slate-500">
            Downloaded {formatBytes(item.downloadedBytes)} • Saved to {item.savePath}
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
        >
          Close
        </button>
        <button
          type="button"
          onClick={() => {
            onSave(item);
            onClose();
          }}
          className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
        >
          Save File
        </button>
      </div>
    </div>
  </ModalShell>
);
