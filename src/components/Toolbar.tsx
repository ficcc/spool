import React from 'react';
import {
  AlarmClock,
  ArrowDownCircle,
  Globe,
  Hand,
  ListEnd,
  ListRestart,
  Plus,
  Puzzle,
  Settings,
  Square,
  Trash2,
} from 'lucide-react';

interface ToolbarProps {
  hasSelection: boolean;
  canResumeSelection: boolean;
  canStopSelection: boolean;
  hasActiveDownloads: boolean;
  hasCompletedDownloads: boolean;
  activeView: 'manager' | 'browser';
  queueRunning: boolean;
  onAddUrl: () => void;
  onResume: () => void;
  onStop: () => void;
  onStopAll: () => void;
  onDelete: () => void;
  onDeleteCompleted: () => void;
  onOptions: () => void;
  onScheduler: () => void;
  onStartQueue: () => void;
  onStopQueue: () => void;
  onToggleVideoGrabber: () => void;
  onOpenExtensionModal: () => void;
}

interface ToolBtnProps {
  label: string;
  tooltip: string;
  icon: React.ReactNode;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}

const ToolBtn: React.FC<ToolBtnProps> = ({
  label,
  tooltip,
  icon,
  disabled,
  active,
  onClick,
}) => (
  <button
    type="button"
    title={tooltip}
    disabled={disabled}
    onClick={onClick}
    className={`group flex flex-col items-center justify-center min-w-[66px] px-2 py-1.5 rounded border text-[11px] leading-tight transition-all select-none ${
      active
        ? 'border-sky-400/70 bg-sky-500/15 text-sky-700 dark:text-sky-200'
        : 'border-transparent hover:border-slate-300 dark:hover:border-neutral-600 hover:bg-white/70 dark:hover:bg-white/10 text-slate-700 dark:text-neutral-200'
    } disabled:opacity-35 disabled:pointer-events-none`}
  >
    <div className="mb-1 transition-transform group-hover:scale-105 flex items-center justify-center h-7 w-7">
      {icon}
    </div>
    <span className="font-normal whitespace-nowrap">{label}</span>
  </button>
);

export const Toolbar: React.FC<ToolbarProps> = ({
  hasSelection,
  canResumeSelection,
  canStopSelection,
  hasActiveDownloads,
  hasCompletedDownloads,
  activeView,
  queueRunning,
  onAddUrl,
  onResume,
  onStop,
  onStopAll,
  onDelete,
  onDeleteCompleted,
  onOptions,
  onScheduler,
  onStartQueue,
  onStopQueue,
  onToggleVideoGrabber,
  onOpenExtensionModal,
}) => {
  return (
    <div className="sp-toolbar-surface border-b border-slate-300 dark:border-neutral-700 px-2 py-1 flex items-center gap-0.5 overflow-x-auto">
      <ToolBtn
        label="Add URL"
        tooltip="Add new download address manually (Ctrl+N)"
        onClick={onAddUrl}
        icon={<Plus className="w-6 h-6 text-teal-500 dark:text-teal-400 stroke-[2.2]" />}
      />
      <ToolBtn
        label="Resume"
        tooltip="Start/Resume downloading selected file(s)"
        disabled={!hasSelection || !canResumeSelection}
        onClick={onResume}
        icon={<ArrowDownCircle className="w-6 h-6 text-sky-500 dark:text-neutral-300 stroke-[1.6]" />}
      />
      <ToolBtn
        label="Stop"
        tooltip="Stop downloading selected file(s)"
        disabled={!hasSelection || !canStopSelection}
        onClick={onStop}
        icon={
          <div className="w-6 h-6 rounded-full border-[1.7px] border-amber-500 dark:border-neutral-300 flex items-center justify-center">
            <Square className="w-2.5 h-2.5 text-amber-500 dark:text-neutral-300 fill-current" />
          </div>
        }
      />
      <ToolBtn
        label="Stop All"
        tooltip="Stop all active downloads"
        disabled={!hasActiveDownloads}
        onClick={onStopAll}
        icon={<Hand className="w-6 h-6 text-rose-500 dark:text-neutral-300 stroke-[1.6]" />}
      />
      <ToolBtn
        label="Delete"
        tooltip="Remove selected file(s) from the list"
        disabled={!hasSelection}
        onClick={onDelete}
        icon={<Trash2 className="w-6 h-6 text-slate-600 dark:text-neutral-300 stroke-[1.6]" />}
      />
      <ToolBtn
        label="Delete C..."
        tooltip="Remove all completed files from the list"
        disabled={!hasCompletedDownloads}
        onClick={onDeleteCompleted}
        icon={<Trash2 className="w-6 h-6 text-fuchsia-500 dark:text-fuchsia-400 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Options"
        tooltip="Browser integration, file types, connection limits, and dialogs"
        onClick={onOptions}
        icon={<Settings className="w-6 h-6 text-indigo-500 dark:text-indigo-400 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Scheduler"
        tooltip="Scheduler and download queues"
        onClick={onScheduler}
        icon={<AlarmClock className="w-6 h-6 text-rose-400 dark:text-rose-300 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Start Qu..."
        tooltip="Start Main Download Queue"
        active={queueRunning}
        onClick={onStartQueue}
        icon={<ListRestart className="w-6 h-6 text-cyan-500 dark:text-cyan-400 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Stop Qu..."
        tooltip="Stop running queue"
        disabled={!queueRunning}
        onClick={onStopQueue}
        icon={<ListEnd className="w-6 h-6 text-pink-500 dark:text-pink-400 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Video Grabber"
        tooltip="Open Browser Video Grabber & Floating Popup Simulator"
        active={activeView === 'browser'}
        onClick={onToggleVideoGrabber}
        icon={<Globe className="w-6 h-6 text-violet-500 dark:text-violet-400 stroke-[1.7]" />}
      />
      <ToolBtn
        label="Extension"
        tooltip="Download & install the StreamPulse Manifest V3 Browser Extension"
        onClick={onOpenExtensionModal}
        icon={<Puzzle className="w-6 h-6 text-sky-500 dark:text-sky-400 stroke-[1.7]" />}
      />
    </div>
  );
};
