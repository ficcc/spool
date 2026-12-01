import React, { useEffect, useRef, useState } from 'react';
import { Moon, Puzzle, Sun } from 'lucide-react';
import type { SortField } from '../types';

interface MenuBarProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  activeView: 'manager' | 'browser';
  onSwitchView: (view: 'manager' | 'browser') => void;
  extensionStreamCount: number;
  browserIntegration: boolean;
  onOpenExtensionPopup: () => void;
  onOpenExtensionModal: () => void;
  onAddUrl: () => void;
  onBatchClipboard: () => void;
  onToggleDropTarget: () => void;
  showDropTarget: boolean;
  onExportList: () => void;
  onImportLinks: () => void;
  hasSelection: boolean;
  onResumeSelected: () => void;
  onStopSelected: () => void;
  onRemoveSelected: () => void;
  onOpenProperties: () => void;
  onPauseAll: () => void;
  onStopAll: () => void;
  onDeleteCompleted: () => void;
  onToggleSearch: () => void;
  onOpenScheduler: () => void;
  onOpenOptions: () => void;
  showCategories: boolean;
  onToggleCategories: () => void;
  sortField: SortField;
  onSortField: (field: SortField) => void;
  onOpenTips: () => void;
  onOpenAbout: () => void;
}

export const MenuBar: React.FC<MenuBarProps> = ({
  darkMode,
  onToggleDarkMode,
  activeView,
  onSwitchView,
  extensionStreamCount,
  browserIntegration,
  onOpenExtensionPopup,
  onOpenExtensionModal,
  onAddUrl,
  onBatchClipboard,
  onToggleDropTarget,
  showDropTarget,
  onExportList,
  onImportLinks,
  hasSelection,
  onResumeSelected,
  onStopSelected,
  onRemoveSelected,
  onOpenProperties,
  onPauseAll,
  onStopAll,
  onDeleteCompleted,
  onToggleSearch,
  onOpenScheduler,
  onOpenOptions,
  showCategories,
  onToggleCategories,
  sortField,
  onSortField,
  onOpenTips,
  onOpenAbout,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);

  const menuItemClass =
    'w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-6 hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:pointer-events-none';

  const run = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <div
      ref={barRef}
      className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 border-b border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-[#1f1f1f] select-none text-xs"
    >
      <div className="flex items-center gap-0.5">
        {/* App brand badge */}
        <div className="flex items-center gap-1.5 pr-2.5 mr-1 border-r border-slate-300 dark:border-slate-700">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-gradient-to-br from-sky-500 to-blue-700 text-white font-bold text-[11px] shadow-xs">
            SP
          </span>
          <span className="font-semibold text-slate-800 dark:text-slate-100 hidden sm:inline">
            StreamPulse
          </span>
        </div>

        {/* Tasks */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'tasks' ? null : 'tasks')}
            className={`px-2.5 py-1 rounded ${
              openMenu === 'tasks'
                ? 'bg-sky-600 text-white'
                : 'hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            Tasks
          </button>
          {openMenu === 'tasks' && (
            <div className="absolute left-0 top-full mt-0.5 w-60 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 z-50">
              <button type="button" className={menuItemClass} onClick={() => run(onAddUrl)}>
                <span>Add new download</span>
                <span className="opacity-60">Ctrl+N</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onBatchClipboard)}>
                <span>Add batch download from clipboard</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onToggleDropTarget)}>
                <span>{showDropTarget ? '✓ Show drop target' : 'Show drop target'}</span>
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
              <button type="button" className={menuItemClass} onClick={() => run(onExportList)}>
                <span>Export download list (.txt)</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onImportLinks)}>
                <span>Import links to queue...</span>
              </button>
            </div>
          )}
        </div>

        {/* File */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
            className={`px-2.5 py-1 rounded ${
              openMenu === 'file'
                ? 'bg-sky-600 text-white'
                : 'hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            File
          </button>
          {openMenu === 'file' && (
            <div className="absolute left-0 top-full mt-0.5 w-52 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 z-50">
              <button
                type="button"
                disabled={!hasSelection}
                className={menuItemClass}
                onClick={() => run(onResumeSelected)}
              >
                <span>Download Now / Resume</span>
              </button>
              <button
                type="button"
                disabled={!hasSelection}
                className={menuItemClass}
                onClick={() => run(onStopSelected)}
              >
                <span>Stop Download</span>
              </button>
              <button
                type="button"
                disabled={!hasSelection}
                className={menuItemClass}
                onClick={() => run(onRemoveSelected)}
              >
                <span>Remove</span>
                <span className="opacity-60">Del</span>
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
              <button
                type="button"
                disabled={!hasSelection}
                className={menuItemClass}
                onClick={() => run(onOpenProperties)}
              >
                <span>Properties</span>
              </button>
            </div>
          )}
        </div>

        {/* Downloads */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'downloads' ? null : 'downloads')}
            className={`px-2.5 py-1 rounded ${
              openMenu === 'downloads'
                ? 'bg-sky-600 text-white'
                : 'hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            Downloads
          </button>
          {openMenu === 'downloads' && (
            <div className="absolute left-0 top-full mt-0.5 w-56 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 z-50">
              <button type="button" className={menuItemClass} onClick={() => run(onPauseAll)}>
                <span>Pause All</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onStopAll)}>
                <span>Stop All</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onDeleteCompleted)}>
                <span>Delete All Completed</span>
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
              <button type="button" className={menuItemClass} onClick={() => run(onToggleSearch)}>
                <span>Find</span>
                <span className="opacity-60">Ctrl+F</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onOpenScheduler)}>
                <span>Scheduler</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onOpenOptions)}>
                <span>Options</span>
              </button>
            </div>
          )}
        </div>

        {/* View */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
            className={`px-2.5 py-1 rounded ${
              openMenu === 'view'
                ? 'bg-sky-600 text-white'
                : 'hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            View
          </button>
          {openMenu === 'view' && (
            <div className="absolute left-0 top-full mt-0.5 w-60 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 z-50">
              <button type="button" className={menuItemClass} onClick={() => run(onToggleCategories)}>
                <span>{showCategories ? 'Hide categories' : 'Show categories'}</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onToggleDarkMode)}>
                <span>{darkMode ? '✓ Dark Mode' : 'Dark Mode'}</span>
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Arrange files
              </div>
              {(
                [
                  ['order', 'By Order Of Addition'],
                  ['fileName', 'By File Name'],
                  ['sizeBytes', 'By Size'],
                  ['status', 'By Status'],
                  ['timeLeftSec', 'By Time Left'],
                  ['transferRateBps', 'By Transfer Rate'],
                  ['description', 'By Description'],
                  ['sourcePageUrl', 'By Parent Web Page'],
                ] as [SortField, string][]
              ).map(([field, label]) => (
                <button
                  key={field}
                  type="button"
                  className={menuItemClass}
                  onClick={() => run(() => onSortField(field))}
                >
                  <span>{sortField === field ? `✓ ${label}` : label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Help */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'help' ? null : 'help')}
            className={`px-2.5 py-1 rounded ${
              openMenu === 'help'
                ? 'bg-sky-600 text-white'
                : 'hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            Help
          </button>
          {openMenu === 'help' && (
            <div className="absolute left-0 top-full mt-0.5 w-56 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 z-50">
              <button type="button" className={menuItemClass} onClick={() => run(onOpenExtensionModal)}>
                <span>Browser Extension Setup Guide</span>
              </button>
              <button type="button" className={menuItemClass} onClick={() => run(onOpenTips)}>
                <span>Tip of the Day...</span>
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
              <button type="button" className={menuItemClass} onClick={() => run(onOpenAbout)}>
                <span>About StreamPulse</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Right side: Mode switcher + Extension popup trigger + Theme */}
      <div className="flex items-center gap-1.5">
        <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-800">
          <button
            type="button"
            onClick={() => onSwitchView('manager')}
            className={`px-2.5 py-0.5 font-medium transition-colors ${
              activeView === 'manager'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            Download Manager
          </button>
          <button
            type="button"
            onClick={() => onSwitchView('browser')}
            className={`px-2.5 py-0.5 font-medium transition-colors ${
              activeView === 'browser'
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            Browser &amp; Video Popup
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenExtensionPopup}
          title="Open Browser Extension Video Grabber Popup"
          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/70 font-medium"
        >
          <Puzzle className="w-3.5 h-3.5" />
          <span>Extension Popup</span>
          <span
            className={`inline-flex items-center justify-center px-1.5 rounded-full text-[10px] font-bold ${
              browserIntegration
                ? 'bg-sky-600 text-white'
                : 'bg-slate-400 text-white'
            }`}
          >
            {extensionStreamCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleDarkMode}
          title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
        >
          {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};
