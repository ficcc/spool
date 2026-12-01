import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Film,
  Globe,
  Layers,
  Play,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { SITE_PRESETS } from '../data/initialData';
import { analyzeUrlForStreams } from '../engine/streamAnalyzer';
import type { CapturedStream, DownloadItem } from '../types';
import { formatBytes } from '../utils/formatters';

interface BrowserSimulatorViewProps {
  floatingPanelMode: 'full' | 'mini';
  onChangePanelMode: (mode: 'full' | 'mini') => void;
  browserIntegration: boolean;
  onToggleIntegration: () => void;
  capturedStreams: CapturedStream[];
  onUpdateStreams: (streams: CapturedStream[]) => void;
  onCaptureDownload: (stream: CapturedStream) => void;
  onDownloadAllStreams: (streams: CapturedStream[]) => void;
  activeDownloads: DownloadItem[];
  onOpenExtensionModal: () => void;
  extensionPopupOpen: boolean;
  onSetExtensionPopupOpen: (open: boolean) => void;
}

export const BrowserSimulatorView: React.FC<BrowserSimulatorViewProps> = ({
  floatingPanelMode,
  onChangePanelMode,
  browserIntegration,
  onToggleIntegration,
  capturedStreams,
  onUpdateStreams,
  onCaptureDownload,
  onDownloadAllStreams,
  activeDownloads,
  onOpenExtensionModal,
  extensionPopupOpen,
  onSetExtensionPopupOpen,
}) => {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(SITE_PRESETS[0].id);
  const [urlInput, setUrlInput] = useState<string>(SITE_PRESETS[0].url);
  const [pageTitle, setPageTitle] = useState<string>(SITE_PRESETS[0].title);
  const [pageChannel, setPageChannel] = useState<string>(SITE_PRESETS[0].channel);
  const [probeNote, setProbeNote] = useState<string>(
    'Extension content script hooked HTML5 player + network requests. Hover or click the floating "Download this video" panel.'
  );
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [playerDropdownOpen, setPlayerDropdownOpen] = useState(false);
  const [panelDismissed, setPanelDismissed] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isPlayingDemo, setIsPlayingDemo] = useState(true);

  const activePreset = SITE_PRESETS.find((p) => p.id === selectedPresetId) || SITE_PRESETS[0];
  const primaryStream = capturedStreams[0];
  const isDirectPlayableVideo =
    primaryStream?.isRealUrl &&
    /\.(mp4|webm|ogg)(\?|$)/i.test(primaryStream.url);

  const loadPreset = (presetId: string) => {
    const preset = SITE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setUrlInput(preset.url);
    setPageTitle(preset.title);
    setPageChannel(preset.channel);
    setProbeError(null);
    setPanelDismissed(false);
    setPlayerDropdownOpen(false);
    setProbeNote(
      `Loaded "${preset.name}" — detected ${preset.streams.length} downloadable media streams.`
    );
    onUpdateStreams(preset.streams);
  };

  const handleAnalyzeUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setProbing(true);
    setProbeError(null);
    setPanelDismissed(false);
    setPlayerDropdownOpen(false);
    try {
      const result = await analyzeUrlForStreams(urlInput);
      onUpdateStreams(result.streams);
      setProbeNote(result.note);
      try {
        const u = new URL(/^https?:\/\//i.test(urlInput) ? urlInput : `https://${urlInput}`);
        setPageTitle(result.streams[0]?.filename || u.hostname);
        setPageChannel(u.hostname);
      } catch {
        // Ignore
      }
    } catch (err) {
      setProbeError((err as Error).message);
    } finally {
      setProbing(false);
    }
  };

  const copyUrl = (stream: CapturedStream) => {
    navigator.clipboard?.writeText(stream.url).catch(() => {});
    setCopiedId(stream.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-100 dark:bg-slate-950">
      {/* Mini Browser Chrome Bar */}
      <div className="px-3 py-2 border-b border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-700 dark:text-sky-400">
          <Globe className="w-4 h-4" />
          <span className="hidden md:inline">Browser Video Grabber</span>
        </div>

        <form onSubmit={handleAnalyzeUrl} className="flex-1 min-w-[260px] flex items-center gap-1.5">
          <div className="flex-1 flex items-center rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 focus-within:ring-2 focus-within:ring-sky-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 mr-2 shrink-0" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Paste any video page URL or direct .mp4 / .m3u8 / .webm stream URL..."
              className="w-full bg-transparent text-xs focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={probing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? 'Sniffing...' : 'Detect Videos'}</span>
          </button>
        </form>

        {/* Browser Extension Action Button inside the browser bar */}
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSetExtensionPopupOpen(!extensionPopupOpen)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-semibold transition-colors ${
              extensionPopupOpen
                ? 'bg-blue-700 text-white border-blue-700'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
            title="Click extension icon to open video download popup"
          >
            <Puzzle className="w-3.5 h-3.5 text-sky-500" />
            <span>Extension</span>
            <span className="px-1.5 py-0.2 rounded-full bg-sky-600 text-white text-[10px]">
              {capturedStreams.length}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenExtensionModal}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Install Real Extension (.zip)</span>
          </button>

          {/* Simulated Browser Toolbar Extension Popup */}
          {extensionPopupOpen && (
            <div className="absolute right-0 top-full mt-2 w-[370px] max-w-[92vw] rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-900 text-slate-100 shadow-2xl z-40 overflow-hidden text-xs">
              <div className="px-3 py-2.5 bg-gradient-to-r from-blue-800 to-slate-900 border-b border-slate-700 flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-6 h-6 rounded bg-sky-500 flex items-center justify-center font-bold text-white shrink-0">
                    SP
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-white truncate">StreamPulse Extension Popup</div>
                    <div className="text-[10px] text-sky-300 truncate">{pageChannel}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSetExtensionPopupOpen(false)}
                  className="p-1 rounded hover:bg-white/10 text-slate-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="px-3 py-2 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={browserIntegration}
                    onChange={onToggleIntegration}
                  />
                  <span>Engine Active</span>
                </label>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Player Popup:</span>
                  <select
                    value={floatingPanelMode}
                    onChange={(e) => onChangePanelMode(e.target.value as 'full' | 'mini')}
                    className="bg-slate-950 border border-slate-600 rounded px-1.5 py-0.5 text-[11px]"
                  >
                    <option value="full">Full mode</option>
                    <option value="mini">Mini mode</option>
                  </select>
                </div>
              </div>

              <div className="p-2.5 max-h-64 overflow-y-auto space-y-1.5">
                <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
                  <span>Detected Media ({capturedStreams.length})</span>
                  {capturedStreams.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDownloadAllStreams(capturedStreams)}
                      className="text-sky-400 hover:underline font-medium"
                    >
                      Download all
                    </button>
                  )}
                </div>

                {capturedStreams.map((stream) => (
                  <div
                    key={stream.id}
                    className="p-2 rounded bg-slate-800 border border-slate-700 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-white truncate" title={stream.label}>
                        {stream.label}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {stream.format}
                        {stream.resolution ? ` • ${stream.resolution}` : ''}
                        {stream.sizeBytes > 0 ? ` • ${formatBytes(stream.sizeBytes)}` : ' • Stream'}
                        {stream.requiresMux ? ' • Auto-Mix' : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => copyUrl(stream)}
                        title="Copy stream URL"
                        className="p-1.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-200"
                      >
                        {copiedId === stream.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onCaptureDownload(stream);
                          onSetExtensionPopupOpen(false);
                        }}
                        className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                      >
                        Download
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {activeDownloads.length > 0 && (
                <div className="px-3 py-2 border-t border-slate-700 bg-slate-950/80 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Active Engine Transfers ({activeDownloads.length})
                  </div>
                  {activeDownloads.slice(0, 2).map((dl) => {
                    const p = dl.sizeBytes > 0 ? Math.min(100, (dl.downloadedBytes / dl.sizeBytes) * 100) : 0;
                    return (
                      <div key={dl.id} className="text-[11px]">
                        <div className="flex justify-between">
                          <span className="truncate max-w-[230px]">{dl.fileName}</span>
                          <span className="text-sky-400 tabular-nums">{p.toFixed(0)}%</span>
                        </div>
                        <div className="h-1 bg-slate-800 rounded overflow-hidden mt-0.5">
                          <div className="h-full bg-sky-500" style={{ width: `${p}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Site Presets Strip */}
      <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-500 dark:text-slate-400 font-medium flex items-center gap-1">
          <Sparkles className="w-3.5 h-3.5 text-amber-500" />
          Test Site Modes:
        </span>
        {SITE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => loadPreset(preset.id)}
            className={`px-2.5 py-1 rounded-full border text-[11px] font-medium transition-colors ${
              selectedPresetId === preset.id
                ? 'bg-sky-600 text-white border-sky-600'
                : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 hover:border-sky-400'
            }`}
          >
            {preset.name}
          </button>
        ))}

        <div className="ml-auto flex items-center gap-2 text-[11px]">
          <span className="text-slate-500">Popup Mode:</span>
          <button
            type="button"
            onClick={() => {
              onChangePanelMode(floatingPanelMode === 'full' ? 'mini' : 'full');
              setPanelDismissed(false);
            }}
            className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium"
          >
            {floatingPanelMode === 'full' ? 'Full Mode' : 'Mini Mode'}
          </button>
          {panelDismissed && (
            <button
              type="button"
              onClick={() => setPanelDismissed(false)}
              className="px-2 py-0.5 rounded bg-sky-600 text-white font-medium"
            >
              Restore Player Popup
            </button>
          )}
        </div>
      </div>

      {/* Simulated Web Page + Video Player with Floating Extension Video Popup */}
      <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4">
        {/* Left: Video Player Viewport */}
        <div className="space-y-3">
          {probeError && (
            <div className="px-3 py-2 rounded border border-rose-300 bg-rose-50 dark:bg-rose-950/50 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
              {probeError}
            </div>
          )}

          <div className="relative rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-slate-950 shadow-lg aspect-video flex flex-col justify-between">
            {/* Actual HTML5 Video when a real direct playable URL is loaded, else rich animated player canvas */}
            {isDirectPlayableVideo ? (
              <video
                src={primaryStream.url}
                controls
                className="w-full h-full object-contain bg-black"
              />
            ) : (
              <div
                className="absolute inset-0 flex flex-col justify-between p-5 text-white"
                style={{
                  background: `radial-gradient(circle at 25% 25%, ${activePreset.accentColor}55, #020617 72%)`,
                }}
              >
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="px-2 py-0.5 rounded bg-white/10 border border-white/15 font-medium">
                    {pageChannel}
                  </span>
                  <span>•</span>
                  <span>HTML5 MediaSource Player</span>
                </div>

                <div className="flex flex-col items-center justify-center text-center my-auto px-4">
                  <button
                    type="button"
                    onClick={() => setIsPlayingDemo((p) => !p)}
                    className="w-16 h-16 rounded-full bg-white/15 hover:bg-white/25 border border-white/30 flex items-center justify-center backdrop-blur-xs transition-transform hover:scale-105 mb-3"
                  >
                    <Play className={`w-7 h-7 fill-white ${isPlayingDemo ? 'animate-pulse' : ''}`} />
                  </button>
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight max-w-lg">
                    {pageTitle}
                  </h2>
                  <p className="text-xs text-slate-300 mt-1">
                    {isPlayingDemo
                      ? 'Streaming media chunks detected by StreamPulse Extension hook'
                      : 'Playback paused — captured streams remain ready to download'}
                  </p>
                </div>

                {/* Fake player scrub bar */}
                <div className="space-y-1.5">
                  <div className="h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
                    <div className="h-full w-2/5 bg-sky-400 rounded-full" />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <div className="flex items-center gap-3">
                      <span>{isPlayingDemo ? 'Playing' : 'Paused'}</span>
                      <span>03:18 / {activePreset.duration}</span>
                      <Volume2 className="w-3.5 h-3.5" />
                    </div>
                    <span>{primaryStream?.resolution || '1920x1080'} • {primaryStream?.format || 'MP4'}</span>
                  </div>
                </div>
              </div>
            )}

            {/* THE ICONIC FLOATING "DOWNLOAD THIS VIDEO" EXTENSION POPUP OVERLAY */}
            {browserIntegration && !panelDismissed && capturedStreams.length > 0 && (
              <div className="absolute top-3 right-3 z-20 flex flex-col items-end">
                <div className="inline-flex items-center rounded-md border border-white/30 bg-gradient-to-b from-blue-600 to-blue-800 text-white shadow-xl overflow-hidden text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => primaryStream && onCaptureDownload(primaryStream)}
                    className="px-2.5 py-1.5 hover:bg-white/15 flex items-center gap-1.5"
                    title="Download primary detected video stream"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {floatingPanelMode === 'full' && <span>Download this video</span>}
                  </button>
                  <div className="w-px h-5 bg-white/25" />
                  <button
                    type="button"
                    onClick={() => setPlayerDropdownOpen((v) => !v)}
                    className="px-2 py-1.5 hover:bg-white/15 flex items-center gap-1"
                    title="Choose video quality or format"
                  >
                    <span>{capturedStreams.length}</span>
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  <div className="w-px h-5 bg-white/25" />
                  <button
                    type="button"
                    onClick={() => {
                      setPanelDismissed(true);
                      setPlayerDropdownOpen(false);
                    }}
                    className="px-2 py-1.5 hover:bg-white/15"
                    title="Close panel"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {playerDropdownOpen && (
                  <div className="mt-1.5 w-80 max-w-[85vw] rounded-lg border border-slate-700 bg-slate-900/95 backdrop-blur-md text-slate-100 shadow-2xl p-1.5 space-y-1">
                    <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center justify-between">
                      <span>Detected Video &amp; Audio Streams</span>
                      <button
                        type="button"
                        onClick={() => {
                          onDownloadAllStreams(capturedStreams);
                          setPlayerDropdownOpen(false);
                        }}
                        className="text-sky-400 hover:underline normal-case"
                      >
                        Download all
                      </button>
                    </div>
                    {capturedStreams.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          onCaptureDownload(s);
                          setPlayerDropdownOpen(false);
                        }}
                        className="w-full text-left px-2.5 py-2 rounded hover:bg-sky-600/30 border border-transparent hover:border-sky-500/40 flex items-center justify-between gap-2 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-xs truncate">{s.label}</div>
                          <div className="text-[10px] text-slate-400">
                            {s.format}
                            {s.resolution ? ` • ${s.resolution}` : ''}
                            {s.requiresMux ? ' • Video+Audio Mix' : ''}
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-sky-300 shrink-0 tabular-nums">
                          {s.sizeBytes > 0 ? formatBytes(s.sizeBytes) : 'Stream'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2">
            <Layers className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-100">Sniffer Status: </span>
              {probeNote}
            </div>
          </div>
        </div>

        {/* Right: Sniffed Stream Inspector & Real Extension Bridge */}
        <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-col overflow-hidden">
          <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-800/70">
            <div className="font-semibold text-xs flex items-center gap-1.5">
              <Film className="w-4 h-4 text-violet-500" />
              <span>Captured Streams ({capturedStreams.length})</span>
            </div>
            {capturedStreams.length > 1 && (
              <button
                type="button"
                onClick={() => onDownloadAllStreams(capturedStreams)}
                className="text-xs text-sky-600 dark:text-sky-400 font-semibold hover:underline"
              >
                Queue All
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {capturedStreams.map((stream) => (
              <div
                key={stream.id}
                className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-xs truncate" title={stream.label}>
                      {stream.label}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {stream.format}
                      {stream.resolution ? ` • ${stream.resolution}` : ''}
                      {stream.sizeBytes > 0 ? ` • ${formatBytes(stream.sizeBytes)}` : ''}
                    </div>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300 text-[10px] font-bold shrink-0">
                    {stream.isRealUrl ? 'LIVE URL' : 'DETECTED'}
                  </span>
                </div>

                <div className="text-[10px] text-slate-400 truncate font-mono" title={stream.url}>
                  {stream.url}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onCaptureDownload(stream)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download with Engine</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => copyUrl(stream)}
                    className="p-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
                    title="Copy URL"
                  >
                    {copiedId === stream.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-sky-50/70 dark:bg-sky-950/30 text-[11px] space-y-1.5">
            <div className="font-semibold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
              <Puzzle className="w-3.5 h-3.5" />
              <span>Want this popup on every external site?</span>
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Browser tabs cannot inspect cross-origin websites due to CORS, so download our included Manifest V3 extension and load it in Chrome/Edge to inject this floating video popup everywhere.
            </p>
            <button
              type="button"
              onClick={onOpenExtensionModal}
              className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 font-semibold hover:underline"
            >
              <span>Download Extension Package &amp; Guide</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
