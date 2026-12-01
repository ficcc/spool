import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserSimulatorView } from './components/BrowserSimulatorView';
import { LiveGrabberView } from './components/LiveGrabberView';
import { CategoriesSidebar } from './components/CategoriesSidebar';
import {
  AboutDialog,
  AddCategoryDialog,
  AddUrlDialog,
  DownloadCompleteDialog,
  ExtensionInstallModal,
  FilePropertiesDialog,
  OptionsDialog,
  SchedulerDialog,
  StartDownloadDialog,
  TipOfDayDialog,
} from './components/Dialogs';
import { DownloadProgressModal } from './components/DownloadProgressModal';
import { DownloadTable } from './components/DownloadTable';
import { DropTargetWidget } from './components/DropTargetWidget';
import { MenuBar } from './components/MenuBar';
import { SearchBar } from './components/SearchBar';
import { Toolbar } from './components/Toolbar';
import {
  createSegments,
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  INITIAL_DOWNLOADS,
  SITE_PRESETS,
} from './data/initialData';
import { downloadEngine } from './engine/downloadEngine';
import {
  cancelExtensionJob,
  focusExtensionTab,
  isDesktop,
  onBrowserExtensionStatus,
  onToolsStatus,
  openExtensionFolder,
  updateTools,
  type ToolsStatus,
  guessFormat,
  onExtensionJobs,
  onExtensionTabs,
  rescanExtensionTab,
  removeExtensionJobs,
  showExtensionJob,
  startExtensionDownload,
  type ExtJob,
  type ExtStream,
  type ExtTab,
} from './engine/extensionBridge';
import type {
  AppSettings,
  CapturedStream,
  CategoryItem,
  DownloadItem,
  SortField,
  TreeFilter,
} from './types';
import {
  extractFileNameFromUrl,
  formatBytes,
  formatSpeed,
  inferCategoryFromFile,
  playNotificationChime,
} from './utils/formatters';

interface PendingConfirm {
  url: string;
  fileName: string;
  categoryId: string;
  sizeBytes: number;
  description: string;
  sourcePageUrl?: string;
  isSimulation: boolean;
  format?: string;
  resolution?: string;
  hasAudioMix?: boolean;
}

const STORAGE_KEY_SETTINGS = 'streampulse_settings_v2';

const EXT_STATUS: Record<ExtJob['status'], DownloadItem['status']> = {
  starting: 'connecting',
  downloading: 'downloading',
  saving: 'mixing',
  done: 'complete',
  error: 'error',
  cancelled: 'stopped',
};

/** Turns one of the extension's real downloads into a row of the download list. */
function extJobToItem(
  job: ExtJob,
  categories: CategoryItem[],
  speedOf: (job: ExtJob) => number
): DownloadItem {
  const fileName = job.files[0]?.split(/[\\/]/).pop() || `${job.title || 'download'}${job.format === 'OTHER' ? '' : job.mode === 'audio' ? '.mp3' : '.mp4'}`;
  const status = EXT_STATUS[job.status] || 'downloading';
  const running = status === 'downloading' || status === 'connecting' || status === 'mixing';
  const size = Math.max(job.size, job.downloaded);
  const speed = running ? speedOf(job) : 0;
  const description =
    job.status === 'error'
      ? job.error
      : job.status === 'done'
        ? job.note || (isDesktop ? 'Saved in Downloads\\StreamPulse' : job.engine === 'helper' ? 'Saved by the StreamPulse helper' : 'Saved by the StreamPulse extension')
        : job.detail || job.phase;
  return {
    id: `ext_${job.id}`,
    extJobId: job.id,
    extMode: job.mode,
    fileName,
    url: job.url,
    sourcePageUrl: job.pageUrl || undefined,
    categoryId: job.mode === 'audio' ? 'music' : inferCategoryFromFile(fileName, categories) || 'video',
    status,
    sizeBytes: size,
    downloadedBytes: job.status === 'done' ? size : job.downloaded,
    transferRateBps: speed,
    timeLeftSec: speed > 0 && job.size > job.downloaded ? (job.size - job.downloaded) / speed : null,
    resumeCapable: false,
    queueId: null,
    description,
    dateAdded: new Date(job.startedAt).toLocaleString(),
    lastTryDate: new Date(job.startedAt).toLocaleString(),
    savePath: job.paths[0] || `Downloads\\StreamPulse\\${fileName}`,
    segments: [
      {
        index: 1,
        startByte: 0,
        endByte: Math.max(size - 1, 0),
        downloadedBytes: job.status === 'done' ? size : job.downloaded,
        status: running ? 'receiving' : status === 'complete' ? 'completed' : status === 'error' ? 'error' : 'paused',
        speedBps: speed,
      },
    ],
    maxConnections: 1,
    speedLimitKbps: null,
    onCompleteAction: 'sound',
    isSimulation: false,
    format: job.format,
    errorMessage: job.status === 'error' ? job.error : undefined,
  };
}

export function App() {
  const [extConnected, setExtConnected] = useState(false);
  const extConnectedRef = useRef(false);
  // Real tabs and the videos the extension found in them (null until the extension answers).
  const [extTabs, setExtTabs] = useState<ExtTab[] | null>(null);
  useEffect(() => onExtensionTabs(setExtTabs), []);
  const [browserExtOnline, setBrowserExtOnline] = useState(false);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [updatingTools, setUpdatingTools] = useState(false);
  useEffect(() => onBrowserExtensionStatus(setBrowserExtOnline), []);
  useEffect(() => onToolsStatus(setTools), []);
  useEffect(() => {
    if (!isDesktop) return;
    // Inside the Windows app the real engine is always connected: no demo rows.
    extConnectedRef.current = true;
    (window as unknown as { __streamPulseExtConnected?: boolean }).__streamPulseExtConnected = true;
    setExtConnected(true);
    setDownloads((prev) => prev.filter((d) => !d.isSimulation));
    setSelectedIds([]);
  }, []);
  const extStreamCount = (extTabs || []).reduce((n, t) => n + t.streams.length, 0);
  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (saved) return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
    } catch {
      // Ignore storage errors
    }
    return DEFAULT_SETTINGS;
  });

  const [categories, setCategories] = useState<CategoryItem[]>(DEFAULT_CATEGORIES);
  const [downloads, setDownloads] = useState<DownloadItem[]>(INITIAL_DOWNLOADS);
  const [selectedIds, setSelectedIds] = useState<string[]>([INITIAL_DOWNLOADS[0].id]);
  const [treeFilter, setTreeFilter] = useState<TreeFilter>({ scope: 'all' });
  const [sortField, setSortField] = useState<SortField>('order');
  const [sortAsc, setSortAsc] = useState(true);

  const [activeView, setActiveView] = useState<'manager' | 'browser'>('manager');
  const [capturedStreams, setCapturedStreams] = useState<CapturedStream[]>(SITE_PRESETS[0].streams);
  const [extensionPopupOpen, setExtensionPopupOpen] = useState(false);

  // Search bar state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchCase, setSearchMatchCase] = useState(false);
  const [searchInName, setSearchInName] = useState(true);
  const [searchInDesc, setSearchInDesc] = useState(true);
  const [searchInSite, setSearchInSite] = useState(true);

  // Dialogs state
  const [addUrlState, setAddUrlState] = useState<{ open: boolean; batch: boolean; text: string }>({
    open: false,
    batch: false,
    text: '',
  });
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [progressItemId, setProgressItemId] = useState<string | null>(null);
  const [propertiesItemId, setPropertiesItemId] = useState<string | null>(null);
  const [completedItem, setCompletedItem] = useState<DownloadItem | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [schedulerOpen, setSchedulerOpen] = useState(false);
  const [extensionModalOpen, setExtensionModalOpen] = useState(false);
  const [addCategoryOpen, setAddCategoryOpen] = useState(false);
  const [tipsOpen, setTipsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [runningQueue, setRunningQueue] = useState<'main' | 'sync' | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.darkMode);
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    } catch {
      // Ignore storage errors
    }
  }, [settings]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.source === window && ev.data?.source === 'STREAMPULSE_EXT' && ev.data?.type === 'PONG') {
        (window as unknown as { __streamPulseExtConnected?: boolean }).__streamPulseExtConnected = true;
        if (!extConnectedRef.current) {
          // The real engine is here: drop the demo rows and show real downloads instead.
          extConnectedRef.current = true;
          setDownloads((prev) => prev.filter((d) => !d.isSimulation));
          setSelectedIds([]);
        }
        setExtConnected(true);
      }
    };
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'STREAMPULSE_APP', type: 'PING' }, '*');
    return () => {
      window.removeEventListener('message', onMsg);
      downloadEngine.stopAll();
    };
  }, []);

  // Mirror the extension's real downloads into the list (it sends the full list every second).
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const lastSample = useRef(new Map<string, { bytes: number; at: number; speed: number }>());
  useEffect(() => {
    const speedOf = (job: ExtJob) => {
      if (job.speed > 0) return job.speed;
      const now = performance.now();
      const prev = lastSample.current.get(job.id);
      let speed = prev?.speed || 0;
      if (prev && now - prev.at > 300) {
        const instant = ((job.downloaded - prev.bytes) * 1000) / (now - prev.at);
        speed = instant >= 0 ? (prev.speed ? prev.speed * 0.6 + instant * 0.4 : instant) : 0;
      }
      if (!prev || now - prev.at > 300) lastSample.current.set(job.id, { bytes: job.downloaded, at: now, speed });
      return speed;
    };
    const lastStatus = new Map<string, ExtJob['status']>();
    return onExtensionJobs((jobs) => {
      let finished = false;
      let failed = false;
      for (const j of jobs) {
        const was = lastStatus.get(j.id);
        if (was && was !== j.status && j.status === 'done') finished = true;
        if (was && was !== j.status && j.status === 'error') failed = true;
        lastStatus.set(j.id, j.status);
      }
      if (settingsRef.current.playSounds) {
        if (finished) playNotificationChime('complete');
        else if (failed) playNotificationChime('error');
      }
      const extItems = jobs.map((j) => extJobToItem(j, categoriesRef.current, speedOf));
      setDownloads((prev) => [...extItems, ...prev.filter((d) => !d.extJobId)]);
    });
  }, []);

  const updateItem = useCallback((id: string, updater: (prev: DownloadItem) => DownloadItem) => {
    setDownloads((prev) => prev.map((d) => (d.id === id ? updater(d) : d)));
  }, []);

  const launchDownload = useCallback(
    (item: DownloadItem) => {
      downloadEngine.start(item, {
        onUpdate: updateItem,
        onComplete: (doneItem) => {
          const cur = settingsRef.current;
          if (cur.playSounds && doneItem.onCompleteAction !== 'none') {
            playNotificationChime('complete');
          }
          if (cur.showCompleteDialog && doneItem.onCompleteAction === 'dialog') {
            setCompletedItem(doneItem);
          }
        },
        onError: () => {
          if (settingsRef.current.playSounds) {
            playNotificationChime('error');
          }
        },
      });
    },
    [updateItem]
  );

  // Automatic queue runner when a queue is started
  useEffect(() => {
    if (!runningQueue) return;
    const inQueue = downloads.filter((d) => d.queueId === runningQueue);
    const activeCount = inQueue.filter(
      (d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'mixing'
    ).length;
    const waiting = inQueue.filter(
      (d) => d.status === 'queued' || d.status === 'paused' || d.status === 'stopped'
    );
    if (activeCount < settings.queueConcurrentLimit && waiting.length > 0) {
      const slots = settings.queueConcurrentLimit - activeCount;
      waiting.slice(0, slots).forEach((item) => launchDownload(item));
    } else if (activeCount === 0 && waiting.length === 0) {
      setRunningQueue(null);
    }
  }, [downloads, runningQueue, settings.queueConcurrentLimit, launchDownload]);

  const enqueueOrStartNew = useCallback(
    (
      spec: PendingConfirm,
      opts: {
        fileName: string;
        categoryId: string;
        description: string;
        mode: 'now' | 'later';
        queueId: 'main' | 'sync' | null;
      },
      viaExtension = true
    ) => {
      // With the browser extension connected, real downloads run in its engine (and YouTube
      // or other web pages through its helper); the list mirrors them from there.
      if (viaExtension && extConnectedRef.current && !spec.isSimulation) {
        const format = guessFormat(spec.url);
        const title = format ? '' : opts.fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
        void startExtensionDownload(spec.url, { title, format, connections: settingsRef.current.maxConnections }).then((res) => {
          if (res.ok && res.jobId) {
            const rowId = `ext_${res.jobId}`;
            setSelectedIds([rowId]);
            if (opts.mode === 'now' && settingsRef.current.showStartDialog) setProgressItemId(rowId);
          } else {
            enqueueOrStartNewRef.current?.(spec, opts, false);
          }
        });
        return;
      }
      const cat = categories.find((c) => c.id === opts.categoryId);
      const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const nowStr = new Date().toLocaleString();
      const newItem: DownloadItem = {
        id,
        fileName: opts.fileName,
        url: spec.url,
        sourcePageUrl: spec.sourcePageUrl,
        categoryId: opts.categoryId,
        status: opts.mode === 'now' ? 'connecting' : 'queued',
        sizeBytes: spec.sizeBytes,
        downloadedBytes: 0,
        transferRateBps: 0,
        timeLeftSec: null,
        resumeCapable: true,
        queueId: opts.mode === 'later' ? opts.queueId || 'main' : null,
        description: opts.description,
        dateAdded: nowStr,
        lastTryDate: nowStr,
        savePath: `${cat?.saveFolder || 'Downloads'}/${opts.fileName}`,
        segments: createSegments(spec.sizeBytes || 40_000_000, settings.maxConnections, 0),
        maxConnections: settings.maxConnections,
        speedLimitKbps: settings.defaultSpeedLimitKbps,
        onCompleteAction: settings.showCompleteDialog ? 'dialog' : 'sound',
        isSimulation: spec.isSimulation,
        format: spec.format,
        resolution: spec.resolution,
        hasAudioMix: spec.hasAudioMix,
      };

      setDownloads((prev) => [newItem, ...prev]);
      setSelectedIds([id]);

      if (opts.mode === 'now') {
        launchDownload(newItem);
        setProgressItemId(id);
      }
    },
    [categories, launchDownload, settings.defaultSpeedLimitKbps, settings.maxConnections, settings.showCompleteDialog]
  );
  const enqueueOrStartNewRef = useRef<typeof enqueueOrStartNew | null>(null);
  enqueueOrStartNewRef.current = enqueueOrStartNew;

  const handleUrlsSubmitted = (urls: string[]) => {
    setAddUrlState({ open: false, batch: false, text: '' });
    if (urls.length === 1 && settings.showStartDialog) {
      const url = urls[0];
      const fileName = extractFileNameFromUrl(url);
      const categoryId = inferCategoryFromFile(fileName, categories);
      setPendingConfirm({
        url,
        fileName,
        categoryId,
        sizeBytes: 0,
        description: 'Added via URL',
        isSimulation: false,
      });
      return;
    }
    urls.forEach((url) => {
      const fileName = extractFileNameFromUrl(url);
      const categoryId = inferCategoryFromFile(fileName, categories);
      enqueueOrStartNew(
        {
          url,
          fileName,
          categoryId,
          sizeBytes: 0,
          description: urls.length > 1 ? 'Batch download' : 'Direct URL',
          isSimulation: false,
        },
        {
          fileName,
          categoryId,
          description: urls.length > 1 ? 'Batch download' : 'Direct URL',
          mode: 'now',
          queueId: null,
        }
      );
    });
  };

  const handleCaptureStream = (stream: CapturedStream) => {
    const categoryId = stream.format === 'M4A' || stream.format === 'MP3' ? 'music' : 'video';
    const spec: PendingConfirm = {
      url: stream.url,
      fileName: stream.filename,
      categoryId,
      sizeBytes: stream.sizeBytes,
      description: `Captured from ${stream.sourceSite} (${stream.format}${stream.resolution ? ` ${stream.resolution}` : ''})`,
      sourcePageUrl: stream.pageUrl,
      isSimulation: !stream.isRealUrl,
      format: stream.format,
      resolution: stream.resolution,
      hasAudioMix: stream.requiresMux,
    };

    if (settings.showStartDialog) {
      setPendingConfirm(spec);
    } else {
      enqueueOrStartNew(spec, {
        fileName: spec.fileName,
        categoryId: spec.categoryId,
        description: spec.description,
        mode: 'now',
        queueId: null,
      });
    }
  };

  const handleDownloadAllStreams = (streams: CapturedStream[]) => {
    streams.forEach((stream) => {
      const categoryId = stream.format === 'M4A' || stream.format === 'MP3' ? 'music' : 'video';
      enqueueOrStartNew(
        {
          url: stream.url,
          fileName: stream.filename,
          categoryId,
          sizeBytes: stream.sizeBytes,
          description: `Batch video grab (${stream.sourceSite})`,
          sourcePageUrl: stream.pageUrl,
          isSimulation: !stream.isRealUrl,
          format: stream.format,
          resolution: stream.resolution,
          hasAudioMix: stream.requiresMux,
        },
        {
          fileName: stream.filename,
          categoryId,
          description: `Batch video grab (${stream.sourceSite})`,
          mode: 'now',
          queueId: null,
        }
      );
    });
    setActiveView('manager');
  };

  // Downloads started from the live Video Grabber go straight to the extension.
  const downloadFromTab = (stream: ExtStream, tab: ExtTab, mode: 'video' | 'audio') => {
    void startExtensionDownload(stream.url, {
      title: stream.format === 'YOUTUBE' ? stream.title : stream.title || tab.title,
      format: stream.format,
      pageUrl: stream.pageUrl || tab.url,
      tabId: tab.tabId,
      connections: settings.maxConnections,
      mode,
    });
  };
  const downloadPage = (url: string, mode: 'video' | 'audio', tab?: ExtTab) => {
    void startExtensionDownload(url, {
      title: tab?.title || '',
      format: guessFormat(url),
      pageUrl: tab?.url || '',
      tabId: tab?.tabId ?? -1,
      connections: settings.maxConnections,
      mode,
    });
  };

  const pauseOrStopItem = useCallback(
    (id: string, targetStatus: 'paused' | 'stopped') => {
      if (id.startsWith('ext_')) {
        // The extension can't pause, only stop; Resume starts it again.
        cancelExtensionJob(id.slice(4));
        return;
      }
      downloadEngine.stop(id);
      updateItem(id, (prev) => ({
        ...prev,
        status: prev.status === 'complete' ? 'complete' : targetStatus,
        transferRateBps: 0,
        timeLeftSec: null,
        segments: prev.segments.map((s) =>
          s.status === 'completed' ? s : { ...s, status: 'paused', speedBps: 0 }
        ),
      }));
    },
    [updateItem]
  );

  const resumeItem = useCallback(
    (id: string) => {
      const target = downloads.find((d) => d.id === id);
      if (!target || target.status === 'complete') return;
      if (target.extJobId) {
        if (target.status !== 'stopped' && target.status !== 'error') return;
        const oldJob = target.extJobId;
        const format = target.format === 'HLS' || target.format === 'DASH' || target.format === 'YOUTUBE' || target.format === 'PAGE' || target.format === 'OTHER' ? target.format : undefined;
        void startExtensionDownload(target.url, { title: target.fileName.replace(/\.[a-z0-9]{2,5}$/i, ''), mode: target.extMode, format }).then((res) => {
          if (res.ok) removeExtensionJobs([oldJob]);
          if (res.jobId) setSelectedIds([`ext_${res.jobId}`]);
        });
        return;
      }
      launchDownload(target);
    },
    [downloads, launchDownload]
  );

  const deleteIds = useCallback((ids: string[]) => {
    removeExtensionJobs(ids.filter((id) => id.startsWith('ext_')).map((id) => id.slice(4)));
    ids.forEach((id) => downloadEngine.stop(id));
    setDownloads((prev) => prev.filter((d) => !ids.includes(d.id)));
    setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
  }, []);

  const saveCompletedFile = (item: DownloadItem) => {
    if (item.extJobId) {
      // The file is already on disk: open its folder with it selected.
      showExtensionJob(item.extJobId);
      return;
    }
    const url = item.blobUrl || URL.createObjectURL(new Blob([`StreamPulse Saved Media: ${item.fileName}\nSource: ${item.url}`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = item.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setAddUrlState({ open: true, batch: false, text: '' });
      } else if (e.key === 'Delete' && selectedIds.length > 0 && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        deleteIds(selectedIds);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIds, deleteIds]);

  const filteredDownloads = useMemo(() => {
    let list = downloads.filter((d) => {
      if (treeFilter.scope === 'unfinished' && d.status === 'complete') return false;
      if (treeFilter.scope === 'finished' && d.status !== 'complete') return false;
      if ('categoryId' in treeFilter && treeFilter.categoryId && d.categoryId !== treeFilter.categoryId) {
        return false;
      }
      if (treeFilter.scope === 'captures' && !(Boolean(d.sourcePageUrl) && d.categoryId === 'video')) {
        return false;
      }
      if (treeFilter.scope === 'queue' && d.queueId !== treeFilter.queueId) {
        return false;
      }
      if (searchOpen && searchQuery.trim()) {
        const q = searchMatchCase ? searchQuery.trim() : searchQuery.trim().toLowerCase();
        const norm = (s?: string) => (searchMatchCase ? s || '' : (s || '').toLowerCase());
        const hitName = searchInName && norm(d.fileName).includes(q);
        const hitDesc = searchInDesc && norm(d.description).includes(q);
        const hitSite = searchInSite && (norm(d.url).includes(q) || norm(d.sourcePageUrl).includes(q));
        if (!hitName && !hitDesc && !hitSite) return false;
      }
      return true;
    });

    if (sortField !== 'order') {
      list = [...list].sort((a, b) => {
        const av = a[sortField] ?? '';
        const bv = b[sortField] ?? '';
        let cmp = 0;
        if (typeof av === 'number' && typeof bv === 'number') {
          cmp = av - bv;
        } else {
          cmp = String(av).localeCompare(String(bv));
        }
        return sortAsc ? cmp : -cmp;
      });
    } else if (!sortAsc) {
      list = [...list].reverse();
    }

    return list;
  }, [
    downloads,
    treeFilter,
    searchOpen,
    searchQuery,
    searchMatchCase,
    searchInName,
    searchInDesc,
    searchInSite,
    sortField,
    sortAsc,
  ]);

  const selectedItems = downloads.filter((d) => selectedIds.includes(d.id));
  const activeDownloads = downloads.filter(
    (d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'mixing'
  );
  const totalSpeedBps = activeDownloads.reduce((acc, d) => acc + d.transferRateBps, 0);
  const totalRemainingBytes = downloads
    .filter((d) => d.status !== 'complete')
    .reduce((acc, d) => acc + Math.max(0, d.sizeBytes - d.downloadedBytes), 0);

  const progressItem = downloads.find((d) => d.id === progressItemId) || null;
  const propertiesItem = downloads.find((d) => d.id === propertiesItemId) || null;

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((a) => !a);
    } else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <MenuBar
        darkMode={settings.darkMode}
        onToggleDarkMode={() => setSettings((s) => ({ ...s, darkMode: !s.darkMode }))}
        activeView={activeView}
        onSwitchView={setActiveView}
        extensionStreamCount={extConnected ? extStreamCount : capturedStreams.length}
        browserIntegration={settings.browserIntegration}
        onOpenExtensionPopup={() => {
          setActiveView('browser');
          setExtensionPopupOpen(true);
        }}
        onOpenExtensionModal={() => setExtensionModalOpen(true)}
        onAddUrl={() => setAddUrlState({ open: true, batch: false, text: '' })}
        onBatchClipboard={async () => {
          let text = '';
          try {
            text = await navigator.clipboard.readText();
          } catch {
            text = '';
          }
          setAddUrlState({ open: true, batch: true, text });
        }}
        onToggleDropTarget={() =>
          setSettings((s) => ({ ...s, showDropTarget: !s.showDropTarget }))
        }
        showDropTarget={settings.showDropTarget}
        onExportList={() => {
          const content = downloads.map((d) => `${d.url}\t# ${d.fileName}`).join('\n');
          const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = 'streampulse-export.txt';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        }}
        onImportLinks={() => setAddUrlState({ open: true, batch: true, text: '' })}
        hasSelection={selectedItems.length > 0}
        onResumeSelected={() => selectedItems.forEach((d) => resumeItem(d.id))}
        onStopSelected={() => selectedItems.forEach((d) => pauseOrStopItem(d.id, 'stopped'))}
        onRemoveSelected={() => deleteIds(selectedIds)}
        onOpenProperties={() => selectedItems[0] && setPropertiesItemId(selectedItems[0].id)}
        onPauseAll={() => activeDownloads.forEach((d) => pauseOrStopItem(d.id, 'paused'))}
        onStopAll={() => {
          setRunningQueue(null);
          activeDownloads.forEach((d) => pauseOrStopItem(d.id, 'stopped'));
        }}
        onDeleteCompleted={() =>
          deleteIds(downloads.filter((d) => d.status === 'complete').map((d) => d.id))
        }
        onToggleSearch={() => {
          setActiveView('manager');
          setSearchOpen((v) => !v);
        }}
        onOpenScheduler={() => setSchedulerOpen(true)}
        onOpenOptions={() => setOptionsOpen(true)}
        showCategories={settings.showCategories}
        onToggleCategories={() =>
          setSettings((s) => ({ ...s, showCategories: !s.showCategories }))
        }
        sortField={sortField}
        onSortField={handleSort}
        onOpenTips={() => setTipsOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
      />

      <Toolbar
        hasSelection={selectedItems.length > 0}
        canResumeSelection={selectedItems.some((d) => d.status !== 'complete' && d.status !== 'downloading')}
        canStopSelection={selectedItems.some((d) => d.status === 'downloading' || d.status === 'connecting')}
        hasActiveDownloads={activeDownloads.length > 0}
        hasCompletedDownloads={downloads.some((d) => d.status === 'complete')}
        activeView={activeView}
        queueRunning={runningQueue !== null}
        onAddUrl={() => setAddUrlState({ open: true, batch: false, text: '' })}
        onResume={() => selectedItems.forEach((d) => resumeItem(d.id))}
        onStop={() => selectedItems.forEach((d) => pauseOrStopItem(d.id, 'stopped'))}
        onStopAll={() => {
          setRunningQueue(null);
          activeDownloads.forEach((d) => pauseOrStopItem(d.id, 'stopped'));
        }}
        onDelete={() => deleteIds(selectedIds)}
        onDeleteCompleted={() =>
          deleteIds(downloads.filter((d) => d.status === 'complete').map((d) => d.id))
        }
        onOptions={() => setOptionsOpen(true)}
        onScheduler={() => setSchedulerOpen(true)}
        onStartQueue={() => setRunningQueue('main')}
        onStopQueue={() => {
          setRunningQueue(null);
          downloads
            .filter((d) => d.queueId === 'main' && d.status === 'downloading')
            .forEach((d) => pauseOrStopItem(d.id, 'paused'));
        }}
        onToggleVideoGrabber={() =>
          setActiveView((v) => (v === 'manager' ? 'browser' : 'manager'))
        }
        onOpenExtensionModal={() => setExtensionModalOpen(true)}
      />

      {/* Main Content Area */}
      {activeView === 'browser' && extConnected ? (
        <LiveGrabberView
          tabs={extTabs}
          waitingForExtension={isDesktop && !browserExtOnline && extTabs == null}
          onOpenExtensionFolder={openExtensionFolder}
          downloads={downloads}
          onDownload={downloadFromTab}
          onDownloadPage={downloadPage}
          onFocusTab={focusExtensionTab}
          onRescanTab={rescanExtensionTab}
        />
      ) : activeView === 'browser' ? (
        <BrowserSimulatorView
          floatingPanelMode={settings.floatingPanelMode}
          onChangePanelMode={(mode) => setSettings((s) => ({ ...s, floatingPanelMode: mode }))}
          browserIntegration={settings.browserIntegration}
          onToggleIntegration={() =>
            setSettings((s) => ({ ...s, browserIntegration: !s.browserIntegration }))
          }
          capturedStreams={capturedStreams}
          onUpdateStreams={setCapturedStreams}
          onCaptureDownload={handleCaptureStream}
          onDownloadAllStreams={handleDownloadAllStreams}
          activeDownloads={activeDownloads}
          onOpenExtensionModal={() => setExtensionModalOpen(true)}
          extensionPopupOpen={extensionPopupOpen}
          onSetExtensionPopupOpen={setExtensionPopupOpen}
        />
      ) : (
        <div className="flex-1 flex overflow-hidden">
          {settings.showCategories && (
            <CategoriesSidebar
              categories={categories}
              downloads={downloads}
              filter={treeFilter}
              onSelectFilter={setTreeFilter}
              onAddCategory={() => setAddCategoryOpen(true)}
              onCloseSidebar={() => setSettings((s) => ({ ...s, showCategories: false }))}
            />
          )}

          <div className="flex-1 flex flex-col overflow-hidden">
            {searchOpen && (
              <SearchBar
                query={searchQuery}
                onChangeQuery={setSearchQuery}
                matchCase={searchMatchCase}
                onToggleMatchCase={() => setSearchMatchCase((v) => !v)}
                inName={searchInName}
                onToggleInName={() => setSearchInName((v) => !v)}
                inDesc={searchInDesc}
                onToggleInDesc={() => setSearchInDesc((v) => !v)}
                inSite={searchInSite}
                onToggleInSite={() => setSearchInSite((v) => !v)}
                onClose={() => {
                  setSearchOpen(false);
                  setSearchQuery('');
                }}
              />
            )}

            <DownloadTable
              items={filteredDownloads}
              selectedIds={selectedIds}
              onSelectIds={setSelectedIds}
              onDoubleClickItem={(item) => setProgressItemId(item.id)}
              onResumeItem={resumeItem}
              onStopItem={(id) => pauseOrStopItem(id, 'stopped')}
              onDeleteItem={(id) => deleteIds([id])}
              onOpenProperties={(item) => setPropertiesItemId(item.id)}
              onSaveItem={saveCompletedFile}
              sortField={sortField}
              sortAsc={sortAsc}
              onSort={handleSort}
            />
          </div>
        </div>
      )}

      {/* Classic Bottom Status Bar */}
      <footer className="px-3 py-1 border-t border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-[#1f1f1f] text-[11px] text-slate-600 dark:text-neutral-400 flex flex-wrap items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-3">
          <span>
            Items: <strong className="text-slate-800 dark:text-slate-200">{filteredDownloads.length}</strong>
          </span>
          <span>•</span>
          <span>
            Active: <strong className="text-sky-600 dark:text-sky-400">{activeDownloads.length}</strong>
          </span>
          <span>•</span>
          <span className="tabular-nums">
            Speed:{' '}
            <strong className="text-slate-800 dark:text-slate-200">
              {totalSpeedBps > 0 ? formatSpeed(totalSpeedBps) : '0 KB/sec'}
            </strong>
          </span>
          {totalRemainingBytes > 0 && (
            <>
              <span className="hidden sm:inline">•</span>
              <span className="hidden sm:inline tabular-nums">
                Remaining: {formatBytes(totalRemainingBytes)}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3">
          <span>Connections: {settings.maxConnections}x</span>
          {isDesktop && tools && (
            <>
              <span>•</span>
              <span title={tools.jsRuntime ? `YouTube helper runtime: ${tools.jsRuntime}` : undefined}>
                {tools.busy || !tools.ready ? tools.message : `yt-dlp ${tools.ytdlpVersion}`}
              </span>
              {tools.ready && !tools.busy && (
                <button
                  type="button"
                  disabled={updatingTools}
                  onClick={() => {
                    setUpdatingTools(true);
                    void updateTools().finally(() => setUpdatingTools(false));
                  }}
                  className="hover:underline text-sky-700 dark:text-sky-400 font-medium disabled:opacity-50"
                >
                  {updatingTools ? 'Updating…' : 'Update now'}
                </button>
              )}
            </>
          )}
          <span>•</span>
          <button
            type="button"
            onClick={() => (isDesktop && !browserExtOnline ? openExtensionFolder() : setExtensionModalOpen(true))}
            className="hover:underline text-sky-700 dark:text-sky-400 font-medium"
          >
            Browser Extension:{' '}
            {isDesktop
              ? browserExtOnline
                ? 'Connected'
                : 'Not connected (click to set up)'
              : extConnected
              ? 'Connected (Live)'
              : settings.browserIntegration
              ? 'Ready (Click to Install .zip)'
              : 'Disabled'}
          </button>
        </div>
      </footer>

      {/* Modals & Floating Widgets */}
      {settings.showDropTarget && (
        <DropTargetWidget
          onDropUrl={(u) => handleUrlsSubmitted([u])}
          onClose={() => setSettings((s) => ({ ...s, showDropTarget: false }))}
        />
      )}

      {addUrlState.open && (
        <AddUrlDialog
          initialBatchMode={addUrlState.batch}
          initialText={addUrlState.text}
          onClose={() => setAddUrlState({ open: false, batch: false, text: '' })}
          onSubmitUrls={handleUrlsSubmitted}
        />
      )}

      {pendingConfirm && (
        <StartDownloadDialog
          url={pendingConfirm.url}
          initialFileName={pendingConfirm.fileName}
          initialCategoryId={pendingConfirm.categoryId}
          initialSizeBytes={pendingConfirm.sizeBytes}
          initialDescription={pendingConfirm.description}
          categories={categories}
          onClose={() => setPendingConfirm(null)}
          onConfirm={(opts) => {
            enqueueOrStartNew(pendingConfirm, opts);
            setPendingConfirm(null);
          }}
        />
      )}

      {progressItem && (
        <DownloadProgressModal
          item={progressItem}
          onClose={() => setProgressItemId(null)}
          onPause={(id) => pauseOrStopItem(id, 'paused')}
          onResume={resumeItem}
          onCancel={(id) => deleteIds([id])}
          onUpdateSpeedLimit={(id, kbps) =>
            updateItem(id, (prev) => ({ ...prev, speedLimitKbps: kbps }))
          }
          onUpdateOnComplete={(id, action) =>
            updateItem(id, (prev) => ({ ...prev, onCompleteAction: action }))
          }
          onSaveFile={saveCompletedFile}
        />
      )}

      {propertiesItem && (
        <FilePropertiesDialog
          item={propertiesItem}
          onUpdate={(id, patch) => updateItem(id, (prev) => ({ ...prev, ...patch }))}
          onClose={() => setPropertiesItemId(null)}
        />
      )}

      {optionsOpen && (
        <OptionsDialog
          settings={settings}
          onSave={setSettings}
          onClose={() => setOptionsOpen(false)}
        />
      )}

      {schedulerOpen && (
        <SchedulerDialog
          downloads={downloads}
          settings={settings}
          onUpdateSettings={setSettings}
          onReorderQueue={(id, dir) => {
            setDownloads((prev) => {
              const idx = prev.findIndex((d) => d.id === id);
              if (idx < 0) return prev;
              const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
              if (swapIdx < 0 || swapIdx >= prev.length) return prev;
              const copy = [...prev];
              [copy[idx], copy[swapIdx]] = [copy[swapIdx], copy[idx]];
              return copy;
            });
          }}
          onRemoveFromQueue={(id) => updateItem(id, (prev) => ({ ...prev, queueId: null }))}
          onStartQueue={(qid) => setRunningQueue(qid)}
          onStopQueue={(qid) => {
            setRunningQueue(null);
            downloads
              .filter((d) => d.queueId === qid && d.status === 'downloading')
              .forEach((d) => pauseOrStopItem(d.id, 'paused'));
          }}
          onClose={() => setSchedulerOpen(false)}
        />
      )}

      {extensionModalOpen && (
        <ExtensionInstallModal onClose={() => setExtensionModalOpen(false)} />
      )}

      {addCategoryOpen && (
        <AddCategoryDialog
          onAdd={(cat) => setCategories((prev) => [...prev, cat])}
          onClose={() => setAddCategoryOpen(false)}
        />
      )}

      {tipsOpen && <TipOfDayDialog onClose={() => setTipsOpen(false)} />}
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
      {completedItem && (
        <DownloadCompleteDialog
          item={completedItem}
          onSave={saveCompletedFile}
          onClose={() => setCompletedItem(null)}
        />
      )}
    </div>
  );
}

export default App;
