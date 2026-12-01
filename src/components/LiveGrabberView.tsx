import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  Globe,
  Music,
  Radio,
  RefreshCw,
  Search,
  Volume2,
  Youtube,
} from 'lucide-react';
import type { ExtStream, ExtTab } from '../engine/extensionBridge';
import type { DownloadItem } from '../types';
import { formatBytes } from '../utils/formatters';

interface LiveGrabberViewProps {
  tabs: ExtTab[] | null;
  downloads: DownloadItem[];
  onDownload: (stream: ExtStream, tab: ExtTab, mode: 'video' | 'audio') => void;
  onDownloadPage: (url: string, mode: 'video' | 'audio', tab?: ExtTab) => void;
  onFocusTab: (tabId: number) => void;
  onRescanTab: (tabId: number) => void;
  /** Windows app: the browser extension hasn't connected yet. */
  waitingForExtension?: boolean;
  onOpenExtensionFolder?: () => void;
}

const AUDIO_FORMATS = new Set(['MP3', 'M4A', 'OGG', 'FLAC', 'WAV', 'AUDIO']);

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function isYouTube(url: string) {
  return /(^|\.)(youtube\.com|youtu\.be)$/i.test(hostOf(url));
}

function formatLabel(s: ExtStream) {
  if (s.format === 'YOUTUBE') return 'YouTube video • best quality';
  const kind = s.format === 'HLS' || s.format === 'DASH' ? `${s.format} stream` : s.format;
  const parts = [kind];
  if (s.resolution) parts.push(s.resolution);
  if (s.size > 0) parts.push(formatBytes(s.size));
  return parts.join(' • ');
}

function timeAgo(ms: number) {
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  return `${Math.round(sec / 3600)} h ago`;
}

const TabIcon: React.FC<{ tab: ExtTab; className?: string }> = ({ tab, className = 'w-4 h-4' }) => {
  const [broken, setBroken] = useState(false);
  if (tab.favIconUrl && !broken) {
    return <img src={tab.favIconUrl} alt="" className={`${className} rounded-sm shrink-0`} onError={() => setBroken(true)} />;
  }
  return <Globe className={`${className} text-slate-400 shrink-0`} />;
};

const StreamIcon: React.FC<{ format: string }> = ({ format }) => {
  if (format === 'YOUTUBE') return <Youtube className="w-5 h-5 text-red-500 shrink-0" />;
  if (AUDIO_FORMATS.has(format)) return <Music className="w-5 h-5 text-emerald-500 shrink-0" />;
  if (format === 'HLS' || format === 'DASH') return <Radio className="w-5 h-5 text-violet-500 shrink-0" />;
  return <Film className="w-5 h-5 text-sky-500 shrink-0" />;
};

export const LiveGrabberView: React.FC<LiveGrabberViewProps> = ({
  tabs,
  downloads,
  onDownload,
  onDownloadPage,
  onFocusTab,
  onRescanTab,
  waitingForExtension,
  onOpenExtensionFolder,
}) => {
  const [selectedTabId, setSelectedTabId] = useState<number | null>(null);
  const [pasteUrl, setPasteUrl] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [showAllTabs, setShowAllTabs] = useState(false);

  const withVideos = useMemo(() => (tabs || []).filter((t) => t.streams.length > 0), [tabs]);
  const withoutVideos = useMemo(() => (tabs || []).filter((t) => t.streams.length === 0), [tabs]);
  const totalStreams = withVideos.reduce((n, t) => n + t.streams.length, 0);

  // Keep a sensible tab selected: the one picked, else the active tab with videos, else the first.
  useEffect(() => {
    if (!tabs) return;
    if (selectedTabId != null && tabs.some((t) => t.tabId === selectedTabId)) return;
    const pick = withVideos.find((t) => t.active) || withVideos[0] || null;
    setSelectedTabId(pick ? pick.tabId : null);
  }, [tabs, withVideos, selectedTabId]);

  const selected = (tabs || []).find((t) => t.tabId === selectedTabId) || null;

  // Latest download of each address, to show its progress next to the video.
  const downloadByUrl = useMemo(() => {
    const map = new Map<string, DownloadItem>();
    for (const d of downloads) {
      if (d.extJobId && !map.has(d.url)) map.set(d.url, d);
    }
    return map;
  }, [downloads]);

  const submitPaste = (mode: 'video' | 'audio') => {
    const url = pasteUrl.trim();
    if (!/^https?:\/\//i.test(url)) return;
    onDownloadPage(url, mode);
    setPasteUrl('');
  };

  const copy = (s: ExtStream) => {
    navigator.clipboard?.writeText(s.url).catch(() => {});
    setCopied(s.id);
    setTimeout(() => setCopied(null), 1500);
  };

  const statusChip = (s: ExtStream) => {
    const d = downloadByUrl.get(s.url);
    if (!d) return null;
    if (d.status === 'complete') {
      return <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">Saved</span>;
    }
    if (d.status === 'error') {
      return <span className="text-[11px] font-medium text-red-600 dark:text-red-400" title={d.errorMessage}>Failed</span>;
    }
    if (d.status === 'stopped') return null;
    const pct = d.sizeBytes > 0 ? Math.round((d.downloadedBytes / d.sizeBytes) * 100) : null;
    return (
      <span className="text-[11px] font-medium text-sky-600 dark:text-sky-400 tabular-nums">
        {d.status === 'mixing' ? 'Finishing…' : pct != null ? `Downloading ${pct}%` : 'Downloading…'}
      </span>
    );
  };

  const tabRow = (t: ExtTab) => (
    <button
      key={t.tabId}
      onClick={() => setSelectedTabId(t.tabId)}
      className={`w-full text-left px-3 py-2 flex items-center gap-2.5 border-l-2 ${
        t.tabId === selectedTabId
          ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-500'
          : 'border-transparent hover:bg-slate-100 dark:hover:bg-neutral-800'
      }`}
    >
      <TabIcon tab={t} />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium truncate">{t.title}</div>
        <div className="text-[11px] text-slate-500 dark:text-neutral-400 truncate flex items-center gap-1">
          {t.audible && <Volume2 className="w-3 h-3 shrink-0" />}
          {hostOf(t.url)}
        </div>
      </div>
      {t.streams.length > 0 && (
        <span className="text-[11px] font-semibold tabular-nums px-1.5 rounded bg-sky-600 text-white">{t.streams.length}</span>
      )}
    </button>
  );

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-100 dark:bg-neutral-950">
      {/* Top bar */}
      <div className="px-4 py-2.5 border-b border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold">Video Grabber</div>
          <div className="text-[11px] text-slate-500 dark:text-neutral-400">
            {tabs == null
              ? 'Connecting to the browser extension…'
              : `${totalStreams} video${totalStreams === 1 ? '' : 's'} found in ${withVideos.length} of your ${tabs.length} open tab${tabs.length === 1 ? '' : 's'} • updates live`}
          </div>
        </div>
        <form
          className="flex-1 min-w-[280px] flex items-center gap-1.5 justify-end"
          onSubmit={(e) => {
            e.preventDefault();
            submitPaste('video');
          }}
        >
          <div className="flex-1 max-w-xl flex items-center rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-950 px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-sky-500">
            <Search className="w-3.5 h-3.5 text-slate-400 mr-2 shrink-0" />
            <input
              value={pasteUrl}
              onChange={(e) => setPasteUrl(e.target.value)}
              placeholder="Or paste any video page address (YouTube, Vimeo, X, Reddit…)"
              className="w-full bg-transparent text-xs focus:outline-none"
            />
          </div>
          <button type="submit" className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">
            Video
          </button>
          <button
            type="button"
            onClick={() => submitPaste('audio')}
            className="px-3 py-1.5 rounded-md bg-slate-200 hover:bg-slate-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-xs font-semibold"
          >
            Audio
          </button>
        </form>
      </div>

      <div className="flex-1 flex overflow-hidden">
        {/* Tabs */}
        <aside className="w-72 shrink-0 border-r border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-y-auto">
          <div className="px-3 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-neutral-400">
            Tabs with videos
          </div>
          {withVideos.length === 0 && (
            <div className="px-3 py-2 text-xs text-slate-500 dark:text-neutral-400">
              None yet. Start playing a video in any tab and it appears here.
            </div>
          )}
          {withVideos.map(tabRow)}
          {withoutVideos.length > 0 && (
            <>
              <button
                onClick={() => setShowAllTabs((v) => !v)}
                className="w-full text-left px-3 pt-4 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-neutral-400 hover:text-slate-700 dark:hover:text-neutral-200"
              >
                {showAllTabs ? '▾' : '▸'} Other tabs ({withoutVideos.length})
              </button>
              {showAllTabs && withoutVideos.map(tabRow)}
            </>
          )}
        </aside>

        {/* Selected tab */}
        <main className="flex-1 overflow-y-auto">
          {waitingForExtension ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-8 text-slate-500 dark:text-neutral-400">
              <Globe className="w-10 h-10 mb-3 opacity-60" />
              <div className="text-sm font-medium text-slate-700 dark:text-neutral-200">Connect your browser</div>
              <div className="text-xs mt-1 max-w-md leading-relaxed">
                To see the videos in your tabs, add the StreamPulse extension to Chrome or Edge: open
                <b> edge://extensions</b> or <b>chrome://extensions</b>, turn on <b>Developer mode</b>, click
                <b> Load unpacked</b> and choose the extension folder. You can still paste any address above.
              </div>
              {onOpenExtensionFolder && (
                <button
                  onClick={onOpenExtensionFolder}
                  className="mt-3 px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                >
                  Show the extension folder
                </button>
              )}
            </div>
          ) : !selected ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-8 text-slate-500 dark:text-neutral-400">
              <Film className="w-10 h-10 mb-3 opacity-60" />
              <div className="text-sm font-medium text-slate-700 dark:text-neutral-200">No videos found in your tabs yet</div>
              <div className="text-xs mt-1 max-w-sm">
                Open a page with a video and press play. It shows up here within a second, ready to download. You can
                also paste a page address above.
              </div>
            </div>
          ) : (
            <div className="p-4 max-w-4xl">
              <div className="flex items-start gap-3 mb-4">
                <TabIcon tab={selected} className="w-6 h-6 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-base font-semibold truncate">{selected.title}</div>
                  <div className="text-xs text-slate-500 dark:text-neutral-400 truncate">{selected.url}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => onFocusTab(selected.tabId)}
                    className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-slate-200 hover:bg-slate-300 dark:bg-neutral-800 dark:hover:bg-neutral-700 flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Go to tab
                  </button>
                  <button
                    onClick={() => onRescanTab(selected.tabId)}
                    className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-slate-200 hover:bg-slate-300 dark:bg-neutral-800 dark:hover:bg-neutral-700 flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Scan again
                  </button>
                  {selected.streams.length > 1 && (
                    <button
                      onClick={() => selected.streams.forEach((s) => onDownload(s, selected, 'video'))}
                      className="px-2.5 py-1.5 rounded-md text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" /> Download all
                    </button>
                  )}
                </div>
              </div>

              {selected.streams.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 dark:border-neutral-700 p-5 text-xs text-slate-500 dark:text-neutral-400">
                  No video found on this page yet. Press play on it, then click <b>Scan again</b>.
                </div>
              ) : (
                <div className="rounded-lg border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 divide-y divide-slate-200 dark:divide-neutral-800">
                  {selected.streams.map((s) => (
                    <div key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                      <StreamIcon format={s.format} />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate" title={s.url}>
                          {s.label || s.title || 'Video'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-neutral-400 flex items-center gap-2">
                          <span>{formatLabel(s)}</span>
                          <span>•</span>
                          <span>found {timeAgo(s.discoveredAt)}</span>
                          {statusChip(s)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {AUDIO_FORMATS.has(s.format) ? (
                          <button
                            onClick={() => onDownload(s, selected, 'video')}
                            className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                          >
                            Download
                          </button>
                        ) : (
                          <>
                            <button
                              onClick={() => onDownload(s, selected, 'video')}
                              className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                            >
                              Video
                            </button>
                            <button
                              onClick={() => onDownload(s, selected, 'audio')}
                              className="px-3 py-1.5 rounded-md bg-slate-200 hover:bg-slate-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-xs font-semibold"
                            >
                              Audio
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => copy(s)}
                          title="Copy the media address"
                          className="p-1.5 rounded-md text-slate-500 hover:bg-slate-200 dark:hover:bg-neutral-800"
                        >
                          {copied === s.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!isYouTube(selected.url) && (
                <div className="mt-4 rounded-lg border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-3 py-2.5 flex items-center gap-3">
                  <div className="flex-1 text-xs">
                    <div className="font-medium">Not listed, or not working?</div>
                    <div className="text-slate-500 dark:text-neutral-400">
                      Let the StreamPulse helper read this page. It knows 1000+ video sites.
                    </div>
                  </div>
                  <button
                    onClick={() => onDownloadPage(selected.url, 'video', selected)}
                    className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                  >
                    Video
                  </button>
                  <button
                    onClick={() => onDownloadPage(selected.url, 'audio', selected)}
                    className="px-3 py-1.5 rounded-md bg-slate-200 hover:bg-slate-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-xs font-semibold"
                  >
                    Audio
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
