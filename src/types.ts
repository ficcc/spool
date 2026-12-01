export type DownloadStatus =
  | 'connecting'
  | 'downloading'
  | 'mixing'
  | 'paused'
  | 'stopped'
  | 'queued'
  | 'complete'
  | 'error';

export interface SegmentState {
  index: number;
  startByte: number;
  endByte: number;
  downloadedBytes: number;
  status: 'connecting' | 'receiving' | 'paused' | 'completed' | 'error';
  speedBps: number;
}

export interface DownloadItem {
  id: string;
  fileName: string;
  url: string;
  sourcePageUrl?: string;
  categoryId: string;
  status: DownloadStatus;
  sizeBytes: number;
  downloadedBytes: number;
  transferRateBps: number;
  timeLeftSec: number | null;
  resumeCapable: boolean;
  queueId: 'main' | 'sync' | null;
  description: string;
  dateAdded: string;
  lastTryDate: string;
  savePath: string;
  segments: SegmentState[];
  maxConnections: number;
  speedLimitKbps: number | null;
  onCompleteAction: 'none' | 'dialog' | 'sound';
  isSimulation: boolean;
  format?: string;
  resolution?: string;
  hasAudioMix?: boolean;
  errorMessage?: string;
  blobUrl?: string;
  /** Set when this row is a real download run by the browser extension. */
  extJobId?: string;
  extMode?: 'video' | 'audio';
}

export interface CategoryItem {
  id: string;
  name: string;
  extensions: string[];
  saveFolder: string;
  rememberLastPath: boolean;
}

export interface CapturedStream {
  id: string;
  label: string;
  filename: string;
  url: string;
  format: string;
  resolution?: string;
  duration?: string;
  sizeBytes: number;
  hasAudio: boolean;
  requiresMux?: boolean;
  sourceSite: string;
  pageUrl: string;
  isRealUrl?: boolean;
}

export interface SitePreset {
  id: string;
  name: string;
  url: string;
  title: string;
  channel: string;
  duration: string;
  accentColor: string;
  previewVideoUrl?: string;
  streams: CapturedStream[];
}

export interface AppSettings {
  darkMode: boolean;
  browserIntegration: boolean;
  floatingPanelMode: 'full' | 'mini';
  showPanelForProtected: boolean;
  dontCaptureAutoFromPlayers: boolean;
  minVideoSizeKb: number;
  minAudioSizeKb: number;
  panelExceptions: string;
  autoCaptureExtensions: string[];
  maxConnections: number;
  connectionPreset: 'low' | 'medium' | 'high';
  defaultSpeedLimitKbps: number | null;
  showStartDialog: boolean;
  showCompleteDialog: boolean;
  playSounds: boolean;
  showCategories: boolean;
  showDropTarget: boolean;
  queueConcurrentLimit: number;
  scheduleEnabled: boolean;
  scheduleStartTime: string;
  scheduleStopTime: string;
  proxyMode: 'none' | 'system' | 'manual';
  proxyHost: string;
  proxyPort: string;
}

export type TreeFilter =
  | { scope: 'all'; categoryId?: string }
  | { scope: 'unfinished'; categoryId?: string }
  | { scope: 'finished'; categoryId?: string }
  | { scope: 'captures' }
  | { scope: 'queue'; queueId: 'main' | 'sync' };

export type SortField =
  | 'order'
  | 'fileName'
  | 'status'
  | 'sizeBytes'
  | 'timeLeftSec'
  | 'transferRateBps'
  | 'description'
  | 'sourcePageUrl';
