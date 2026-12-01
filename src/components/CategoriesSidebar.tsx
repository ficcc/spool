import React, { useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Film,
  Folder,
  FolderPlus,
  ListOrdered,
  Music,
  Package,
  Video,
  X,
} from 'lucide-react';
import type { CategoryItem, DownloadItem, TreeFilter } from '../types';

interface CategoriesSidebarProps {
  categories: CategoryItem[];
  downloads: DownloadItem[];
  filter: TreeFilter;
  onSelectFilter: (f: TreeFilter) => void;
  onAddCategory: () => void;
  onCloseSidebar: () => void;
}

function getCategoryIcon(id: string) {
  switch (id) {
    case 'compressed':
      return <Archive className="w-3.5 h-3.5 text-amber-500 dark:text-amber-300" />;
    case 'documents':
      return <FileText className="w-3.5 h-3.5 text-sky-500 dark:text-sky-300" />;
    case 'music':
      return <Music className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-300" />;
    case 'programs':
      return <Package className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-300" />;
    case 'video':
      return <Video className="w-3.5 h-3.5 text-cyan-500 dark:text-cyan-300" />;
    default:
      return <Folder className="w-3.5 h-3.5 text-amber-400" />;
  }
}

export const CategoriesSidebar: React.FC<CategoriesSidebarProps> = ({
  categories,
  downloads,
  filter,
  onSelectFilter,
  onAddCategory,
  onCloseSidebar,
}) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    all: true,
    unfinished: false,
    finished: false,
    queues: false,
  });

  const toggle = (key: string) =>
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));

  const isUnfinished = (d: DownloadItem) => d.status !== 'complete';
  const isFinished = (d: DownloadItem) => d.status === 'complete';

  const countFor = (scope: 'all' | 'unfinished' | 'finished', categoryId?: string) =>
    downloads.filter((d) => {
      if (scope === 'unfinished' && !isUnfinished(d)) return false;
      if (scope === 'finished' && !isFinished(d)) return false;
      if (categoryId && d.categoryId !== categoryId) return false;
      return true;
    }).length;

  const isSelected = (candidate: TreeFilter) => {
    if (filter.scope !== candidate.scope) return false;
    if ('categoryId' in filter && 'categoryId' in candidate) {
      return filter.categoryId === candidate.categoryId;
    }
    if (filter.scope === 'queue' && candidate.scope === 'queue') {
      return filter.queueId === candidate.queueId;
    }
    return true;
  };

  const rowClass = (active: boolean) =>
    `w-full flex items-center justify-between gap-2 px-1.5 py-0.5 rounded-xs text-xs cursor-pointer transition-colors ${
      active
        ? 'bg-sky-600/80 dark:bg-neutral-700 text-white font-medium'
        : 'text-slate-700 dark:text-neutral-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
    }`;

  const renderGroup = (
    key: 'all' | 'unfinished' | 'finished',
    label: string,
    icon: React.ReactNode
  ) => (
    <div>
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => toggle(key)}
          className="p-0.5 text-slate-500 dark:text-neutral-400 hover:text-slate-800 dark:hover:text-white"
          aria-label={`Toggle ${label}`}
        >
          {expanded[key] ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => onSelectFilter({ scope: key })}
          className={rowClass(isSelected({ scope: key }))}
        >
          <span className="flex items-center gap-1.5 truncate">
            {icon}
            <span className="truncate">{label}</span>
          </span>
          <span className="text-[10px] opacity-65 tabular-nums">{countFor(key)}</span>
        </button>
      </div>
      {expanded[key] && (
        <div className="ml-4 pl-2 border-l border-dotted border-slate-300 dark:border-neutral-600 space-y-0.5 mt-0.5">
          {categories.map((cat) => (
            <button
              key={`${key}-${cat.id}`}
              type="button"
              onClick={() => onSelectFilter({ scope: key, categoryId: cat.id })}
              className={rowClass(isSelected({ scope: key, categoryId: cat.id }))}
            >
              <span className="flex items-center gap-1.5 truncate">
                {getCategoryIcon(cat.id)}
                <span className="truncate">{cat.name}</span>
              </span>
              <span className="text-[10px] opacity-65 tabular-nums">{countFor(key, cat.id)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <aside className="w-52 shrink-0 border-r border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#1e1e1e] flex flex-col select-none">
      <div className="px-2.5 py-1 border-b border-slate-200 dark:border-neutral-700 bg-slate-200/70 dark:bg-[#2c2c2c] flex items-center justify-between">
        <span className="text-xs font-normal text-slate-700 dark:text-neutral-200">
          Categories
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onAddCategory}
            title="Add category"
            className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500 dark:text-neutral-300"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCloseSidebar}
            title="Hide categories"
            className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500 dark:text-neutral-300"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {renderGroup('all', 'All Downloads', <Folder className="w-3.5 h-3.5 text-amber-400 fill-amber-400/80" />)}
        {renderGroup('unfinished', 'Unfinished', <Clock className="w-3.5 h-3.5 text-emerald-500" />)}
        {renderGroup('finished', 'Finished', <CheckCircle2 className="w-3.5 h-3.5 text-sky-400" />)}

        <div>
          <button
            type="button"
            onClick={() => onSelectFilter({ scope: 'captures' })}
            className={rowClass(isSelected({ scope: 'captures' }))}
          >
            <span className="flex items-center gap-1.5 truncate pl-4">
              <Film className="w-3.5 h-3.5 text-sky-400" />
              <span className="truncate">Video Captures</span>
            </span>
            <span className="text-[10px] opacity-65 tabular-nums">
              {downloads.filter((d) => Boolean(d.sourcePageUrl) && d.categoryId === 'video').length}
            </span>
          </button>
        </div>

        <div>
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => toggle('queues')}
              className="p-0.5 text-slate-500 dark:text-neutral-400 hover:text-slate-800 dark:hover:text-white"
              aria-label="Toggle Queues"
            >
              {expanded.queues ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => toggle('queues')}
              className="w-full flex items-center gap-1.5 px-1.5 py-0.5 text-xs text-slate-700 dark:text-neutral-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800 rounded-xs"
            >
              <ListOrdered className="w-3.5 h-3.5 text-amber-400" />
              <span>Queues</span>
            </button>
          </div>
          {expanded.queues && (
            <div className="ml-4 pl-2 border-l border-dotted border-slate-300 dark:border-neutral-600 space-y-0.5 mt-0.5">
              <button
                type="button"
                onClick={() => onSelectFilter({ scope: 'queue', queueId: 'main' })}
                className={rowClass(isSelected({ scope: 'queue', queueId: 'main' }))}
              >
                <span className="truncate">Main Download Queue</span>
                <span className="text-[10px] opacity-65 tabular-nums">
                  {downloads.filter((d) => d.queueId === 'main').length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onSelectFilter({ scope: 'queue', queueId: 'sync' })}
                className={rowClass(isSelected({ scope: 'queue', queueId: 'sync' }))}
              >
                <span className="truncate">Synchronization Queue</span>
                <span className="text-[10px] opacity-65 tabular-nums">
                  {downloads.filter((d) => d.queueId === 'sync').length}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
