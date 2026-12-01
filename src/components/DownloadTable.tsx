import React, { useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Clock,
  File,
  FileText,
  Music,
  Package,
  Video,
} from 'lucide-react';
import type { DownloadItem, SortField } from '../types';
import { formatBytes, formatDuration, formatSpeed } from '../utils/formatters';

interface DownloadTableProps {
  items: DownloadItem[];
  selectedIds: string[];
  onSelectIds: (ids: string[]) => void;
  onDoubleClickItem: (item: DownloadItem) => void;
  onResumeItem: (id: string) => void;
  onStopItem: (id: string) => void;
  onDeleteItem: (id: string) => void;
  onOpenProperties: (item: DownloadItem) => void;
  onSaveItem: (item: DownloadItem) => void;
  sortField: SortField;
  sortAsc: boolean;
  onSort: (field: SortField) => void;
}

function fileIcon(categoryId: string) {
  switch (categoryId) {
    case 'video':
      return <Video className="w-4 h-4 text-cyan-500 shrink-0" />;
    case 'music':
      return <Music className="w-4 h-4 text-emerald-500 shrink-0" />;
    case 'compressed':
      return <Archive className="w-4 h-4 text-amber-500 shrink-0" />;
    case 'documents':
      return <FileText className="w-4 h-4 text-sky-500 shrink-0" />;
    case 'programs':
      return <Package className="w-4 h-4 text-indigo-400 shrink-0" />;
    default:
      return <File className="w-4 h-4 text-slate-400 shrink-0" />;
  }
}

export const DownloadTable: React.FC<DownloadTableProps> = ({
  items,
  selectedIds,
  onSelectIds,
  onDoubleClickItem,
  onResumeItem,
  onStopItem,
  onDeleteItem,
  onOpenProperties,
  onSaveItem,
  sortField,
  sortAsc,
  onSort,
}) => {
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; item: DownloadItem } | null>(null);

  const handleRowClick = (e: React.MouseEvent, id: string) => {
    setCtxMenu(null);
    if (e.ctrlKey || e.metaKey) {
      onSelectIds(
        selectedIds.includes(id)
          ? selectedIds.filter((x) => x !== id)
          : [...selectedIds, id]
      );
    } else {
      onSelectIds([id]);
    }
  };

  const renderStatus = (item: DownloadItem) => {
    const pct =
      item.sizeBytes > 0
        ? Math.min(100, (item.downloadedBytes / item.sizeBytes) * 100)
        : 0;

    if (item.status === 'complete') {
      return <span className="text-emerald-600 dark:text-emerald-400 font-medium">Complete</span>;
    }
    if (item.status === 'mixing') {
      return <span className="text-violet-600 dark:text-violet-400 font-medium">Mixing audio &amp; video...</span>;
    }
    if (item.status === 'connecting') {
      return <span className="text-sky-600 dark:text-sky-400">Connecting...</span>;
    }
    if (item.status === 'error') {
      return (
        <span className="text-rose-500 dark:text-rose-400" title={item.errorMessage}>
          {item.extJobId ? 'Failed' : 'Browser Fallback / CORS'}
        </span>
      );
    }
    if (item.status === 'queued') {
      return <span className="text-cyan-600 dark:text-cyan-400">Queued</span>;
    }
    if (item.status === 'downloading') {
      return (
        <div className="flex items-center gap-2 min-w-[110px]">
          <div className="flex-1 h-2 bg-slate-200 dark:bg-neutral-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-sky-500 transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="tabular-nums text-[11px] font-medium text-sky-600 dark:text-sky-300">
            {pct.toFixed(1)}%
          </span>
        </div>
      );
    }
    return (
      <span className="text-amber-600 dark:text-amber-400">
        {item.status === 'paused' ? 'Paused' : 'Stopped'} ({pct.toFixed(1)}%)
      </span>
    );
  };

  const headerCell = (field: SortField, label: string, widthClass = '') => (
    <th
      onClick={() => onSort(field)}
      className={`px-2.5 py-1.5 text-left font-normal text-xs whitespace-nowrap border-b border-r border-slate-200 dark:border-neutral-700 bg-slate-100 dark:bg-[#1f1f1f] text-slate-700 dark:text-neutral-200 cursor-pointer hover:bg-slate-200/70 dark:hover:bg-neutral-800 select-none ${widthClass}`}
    >
      <div className="flex items-center justify-between gap-1">
        <span>{label}</span>
        {sortField === field &&
          (sortAsc ? <ArrowUp className="w-3 h-3 opacity-70" /> : <ArrowDown className="w-3 h-3 opacity-70" />)}
      </div>
    </th>
  );

  return (
    <div
      className="flex-1 overflow-auto bg-white dark:bg-[#2b2b2b] relative"
      onClick={() => setCtxMenu(null)}
    >
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 z-10">
          <tr>
            {headerCell('fileName', 'File Name', 'min-w-[260px]')}
            <th className="w-8 px-2 py-1.5 text-center font-normal border-b border-r border-slate-200 dark:border-neutral-700 bg-slate-100 dark:bg-[#1f1f1f] text-slate-700 dark:text-neutral-200">
              Q
            </th>
            {headerCell('sizeBytes', 'Size', 'w-24')}
            {headerCell('status', 'Status', 'min-w-[140px]')}
            {headerCell('timeLeftSec', 'Time left', 'w-28')}
            {headerCell('transferRateBps', 'Transfer rate', 'w-28')}
            {headerCell('description', 'Description', 'min-w-[200px]')}
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={7} className="py-16 text-center text-slate-400 dark:text-neutral-400">
                No downloads in this category. Click <strong>Add URL</strong> or open{' '}
                <strong>Video Grabber</strong> to capture media from any site.
              </td>
            </tr>
          ) : (
            items.map((item) => {
              const selected = selectedIds.includes(item.id);
              return (
                <tr
                  key={item.id}
                  onClick={(e) => handleRowClick(e, item.id)}
                  onDoubleClick={() => onDoubleClickItem(item)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selectedIds.includes(item.id)) onSelectIds([item.id]);
                    setCtxMenu({ x: e.clientX, y: e.clientY, item });
                  }}
                  className={`border-b border-slate-100 dark:border-[#363636] cursor-default select-none ${
                    selected
                      ? 'bg-sky-100 dark:bg-[#3a4a5e] text-slate-900 dark:text-white'
                      : 'hover:bg-slate-50 dark:hover:bg-[#323232]'
                  }`}
                >
                  <td className="px-2.5 py-1.5 border-r border-slate-100 dark:border-[#363636]">
                    <div className="flex items-center gap-2">
                      {fileIcon(item.categoryId)}
                      <span className="font-medium truncate max-w-[340px]" title={item.fileName}>
                        {item.fileName}
                      </span>
                    </div>
                  </td>
                  <td className="px-2 py-1.5 text-center border-r border-slate-100 dark:border-[#363636]">
                    {item.queueId ? (
                      <span
                        title={`In ${item.queueId === 'main' ? 'Main' : 'Sync'} Queue`}
                        className="inline-flex items-center justify-center text-cyan-500"
                      >
                        <Clock className="w-3.5 h-3.5" />
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-100 dark:border-[#363636] tabular-nums whitespace-nowrap">
                    {item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : '(unknown)'}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-100 dark:border-[#363636] whitespace-nowrap">
                    {renderStatus(item)}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-100 dark:border-[#363636] tabular-nums whitespace-nowrap">
                    {item.status === 'downloading' ? formatDuration(item.timeLeftSec) : ''}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-100 dark:border-[#363636] tabular-nums whitespace-nowrap">
                    {item.status === 'downloading' ? formatSpeed(item.transferRateBps) : ''}
                  </td>
                  <td className="px-2.5 py-1.5 truncate max-w-[260px] text-slate-500 dark:text-neutral-400">
                    {item.description || item.sourcePageUrl || item.url}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {ctxMenu && (
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed z-50 w-52 rounded border border-slate-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl py-1 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.item.status === 'complete' ? (
            <button
              type="button"
              onClick={() => {
                onSaveItem(ctxMenu.item);
                setCtxMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-sky-600 hover:text-white font-medium"
            >
              Open / Save File
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  onResumeItem(ctxMenu.item.id);
                  setCtxMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-sky-600 hover:text-white font-medium"
              >
                Resume Download
              </button>
              <button
                type="button"
                onClick={() => {
                  onStopItem(ctxMenu.item.id);
                  setCtxMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-sky-600 hover:text-white"
              >
                Stop Download
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              onDoubleClickItem(ctxMenu.item);
              setCtxMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-sky-600 hover:text-white"
          >
            Show Progress Window
          </button>
          <div className="my-1 border-t border-slate-200 dark:border-neutral-700" />
          <button
            type="button"
            onClick={() => {
              onOpenProperties(ctxMenu.item);
              setCtxMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-sky-600 hover:text-white"
          >
            Properties
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteItem(ctxMenu.item.id);
              setCtxMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-600 hover:text-white"
          >
            Remove
          </button>
        </div>
      )}
    </div>
  );
};
