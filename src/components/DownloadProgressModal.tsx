import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Download, Pause, Play, X } from 'lucide-react';
import type { DownloadItem } from '../types';
import { formatBytes, formatDuration, formatSpeed } from '../utils/formatters';

interface DownloadProgressModalProps {
  item: DownloadItem;
  onClose: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onUpdateSpeedLimit: (id: string, kbps: number | null) => void;
  onUpdateOnComplete: (id: string, action: 'none' | 'dialog' | 'sound') => void;
  onSaveFile: (item: DownloadItem) => void;
}

export const DownloadProgressModal: React.FC<DownloadProgressModalProps> = ({
  item,
  onClose,
  onPause,
  onResume,
  onCancel,
  onUpdateSpeedLimit,
  onUpdateOnComplete,
  onSaveFile,
}) => {
  const [tab, setTab] = useState<'status' | 'limiter' | 'complete'>('status');
  const [showDetails, setShowDetails] = useState(true);
  const [limitEnabled, setLimitEnabled] = useState(item.speedLimitKbps != null);
  const [limitInput, setLimitInput] = useState(String(item.speedLimitKbps ?? 1024));

  const total = Math.max(1, item.sizeBytes || item.downloadedBytes || 1);
  const pct = Math.min(100, (item.downloadedBytes / total) * 100);
  const isRunning = item.status === 'downloading' || item.status === 'connecting' || item.status === 'mixing';

  const statusText = (() => {
    switch (item.status) {
      case 'connecting':
        return 'Connecting...';
      case 'downloading':
        return 'Receiving data...';
      case 'mixing':
        return 'Mixing audio and video streams into one file...';
      case 'complete':
        return 'Download complete';
      case 'paused':
        return 'Paused';
      case 'stopped':
        return 'Stopped';
      case 'queued':
        return 'Waiting in queue';
      case 'error':
        return item.errorMessage || 'Download error';
    }
  })();

  const applyLimit = (enabled: boolean, rawVal: string) => {
    setLimitEnabled(enabled);
    setLimitInput(rawVal);
    if (!enabled) {
      onUpdateSpeedLimit(item.id, null);
    } else {
      const parsed = Math.max(32, Number(rawVal) || 512);
      onUpdateSpeedLimit(item.id, parsed);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3">
      <div className="w-full max-w-xl rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 shadow-2xl overflow-hidden text-xs">
        {/* Title bar */}
        <div className="flex items-center justify-between px-3 py-2 bg-gradient-to-r from-sky-700 to-blue-800 text-white">
          <div className="font-semibold truncate pr-4">
            {pct.toFixed(1)}% {item.fileName} — Download Progress
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 rounded hover:bg-white/20"
            aria-label="Close progress window"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-300 dark:border-slate-700 bg-slate-200/70 dark:bg-slate-800 px-2 pt-1.5 gap-1">
          {(
            [
              ['status', 'Download status'],
              ['limiter', 'Speed Limiter'],
              ['complete', 'Options on completion'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1 rounded-t border border-b-0 font-medium ${
                tab === id
                  ? 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white'
                  : 'bg-transparent border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="p-3 space-y-3">
          {tab === 'status' && (
            <>
              <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-2.5 space-y-1.5">
                <div className="truncate text-slate-500 dark:text-slate-400" title={item.url}>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">URL: </span>
                  {item.url}
                </div>
                <div className="grid grid-cols-[125px_1fr] gap-y-1">
                  <span className="text-slate-500">Status</span>
                  <span className={item.status === 'error' ? 'text-rose-600 dark:text-rose-400 font-medium' : 'font-medium text-sky-700 dark:text-sky-400'}>
                    {statusText}
                  </span>

                  <span className="text-slate-500">File size</span>
                  <span className="tabular-nums">
                    {item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '(unknown)'}
                  </span>

                  <span className="text-slate-500">Downloaded</span>
                  <span className="tabular-nums">
                    {formatBytes(item.downloadedBytes)} ({pct.toFixed(2)}%)
                  </span>

                  <span className="text-slate-500">Transfer rate</span>
                  <span className="tabular-nums">
                    {isRunning ? formatSpeed(item.transferRateBps) || 'Measuring...' : '0 KB/sec'}
                    {item.speedLimitKbps ? ` (Limit: ${item.speedLimitKbps} KB/s)` : ''}
                  </span>

                  <span className="text-slate-500">Time left</span>
                  <span className="tabular-nums">
                    {item.status === 'complete'
                      ? '0 sec'
                      : isRunning
                      ? formatDuration(item.timeLeftSec) || '(calculating)'
                      : '—'}
                  </span>

                  <span className="text-slate-500">Resume capability</span>
                  <span className={item.resumeCapable ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600'}>
                    {item.resumeCapable ? 'Yes' : 'No'}
                  </span>
                </div>
              </div>

              {/* Overall progress bar */}
              <div>
                <div className="h-4 w-full rounded bg-slate-200 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 overflow-hidden relative">
                  <div
                    className={`h-full transition-all duration-150 ${
                      item.status === 'complete'
                        ? 'bg-emerald-500'
                        : item.status === 'error'
                        ? 'bg-rose-500'
                        : 'bg-gradient-to-r from-sky-500 to-blue-600'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                  <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-slate-900 dark:text-white drop-shadow-xs">
                    {pct.toFixed(1)}%
                  </span>
                </div>
              </div>

              {/* Action buttons row */}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowDetails((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  {showDetails ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>Hide details</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>Show details</span>
                    </>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  {item.status === 'complete' ? (
                    <button
                      type="button"
                      onClick={() => onSaveFile(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Open / Save File</span>
                    </button>
                  ) : isRunning ? (
                    <button
                      type="button"
                      onClick={() => onPause(item.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onResume(item.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-medium"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Start</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onCancel(item.id);
                      onClose();
                    }}
                    className="px-3 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>

              {/* Iconic Multi-Connection Segmented Progress Visualizer */}
              {showDetails && (
                <div className="space-y-2 pt-1 border-t border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Start positions and download progress by connections ({item.segments.length}x parallel segments):
                  </div>

                  <div className="flex gap-0.5 h-4 p-0.5 rounded bg-slate-200 dark:bg-slate-800 border border-slate-300 dark:border-slate-700">
                    {item.segments.map((seg) => {
                      const cap = Math.max(1, seg.endByte - seg.startByte + 1);
                      const segPct = Math.min(100, (seg.downloadedBytes / cap) * 100);
                      return (
                        <div
                          key={seg.index}
                          className="flex-1 bg-white dark:bg-slate-950 rounded-xs overflow-hidden relative"
                          title={`Conn #${seg.index}: ${segPct.toFixed(1)}%`}
                        >
                          <div
                            className={`h-full transition-all duration-150 ${
                              seg.status === 'completed'
                                ? 'bg-emerald-500'
                                : seg.status === 'receiving'
                                ? 'bg-sky-500'
                                : 'bg-amber-500'
                            }`}
                            style={{ width: `${segPct}%` }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="max-h-36 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-950">
                    <table className="w-full text-[11px] border-collapse">
                      <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                        <tr>
                          <th className="px-2 py-1 text-left w-10">N.</th>
                          <th className="px-2 py-1 text-left w-28">Downloaded</th>
                          <th className="px-2 py-1 text-left">Info</th>
                        </tr>
                      </thead>
                      <tbody>
                        {item.segments.map((seg) => (
                          <tr
                            key={seg.index}
                            className="border-b border-slate-100 dark:border-slate-900 last:border-0"
                          >
                            <td className="px-2 py-0.5 tabular-nums text-slate-500">{seg.index}</td>
                            <td className="px-2 py-0.5 tabular-nums font-medium">
                              {formatBytes(seg.downloadedBytes)}
                            </td>
                            <td className="px-2 py-0.5 text-slate-600 dark:text-slate-300">
                              {seg.status === 'completed'
                                ? 'Completed'
                                : seg.status === 'receiving'
                                ? `Receiving data (${formatSpeed(seg.speedBps) || 'active'})...`
                                : seg.status === 'paused'
                                ? 'Paused'
                                : 'Connecting...'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'limiter' && (
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-4 space-y-3">
              <label className="flex items-center gap-2 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={limitEnabled}
                  onChange={(e) => applyLimit(e.target.checked, limitInput)}
                />
                <span>Use Speed Limiter for this download</span>
              </label>

              <div className="flex items-center gap-2 pl-5">
                <span className="text-slate-500">Maximum download speed:</span>
                <input
                  type="number"
                  min={32}
                  step={64}
                  disabled={!limitEnabled}
                  value={limitInput}
                  onChange={(e) => applyLimit(limitEnabled, e.target.value)}
                  className="w-24 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 disabled:opacity-50"
                />
                <span className="text-slate-500">KB/sec</span>
              </div>
              <p className="text-[11px] text-slate-500 pl-5">
                Adjusting the speed cap updates parallel segment throughput immediately without interrupting active connections.
              </p>
            </div>
          )}

          {tab === 'complete' && (
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-4 space-y-2.5">
              <div className="font-medium text-slate-700 dark:text-slate-200">
                Action when this download completes:
              </div>
              {(
                [
                  ['dialog', 'Show Download Complete dialog'],
                  ['sound', 'Play completion chime only'],
                  ['none', 'Silent completion (update list only)'],
                ] as const
              ).map(([val, label]) => (
                <label key={val} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name={`on-complete-${item.id}`}
                    checked={item.onCompleteAction === val}
                    onChange={() => onUpdateOnComplete(item.id, val)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
