import React from 'react';
import { Search, X } from 'lucide-react';

interface SearchBarProps {
  query: string;
  onChangeQuery: (val: string) => void;
  matchCase: boolean;
  onToggleMatchCase: () => void;
  inName: boolean;
  onToggleInName: () => void;
  inDesc: boolean;
  onToggleInDesc: () => void;
  inSite: boolean;
  onToggleInSite: () => void;
  onClose: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  query,
  onChangeQuery,
  matchCase,
  onToggleMatchCase,
  inName,
  onToggleInName,
  inDesc,
  onToggleInDesc,
  inSite,
  onToggleInSite,
  onClose,
}) => {
  return (
    <div className="px-3 py-1.5 border-b border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/90 flex flex-wrap items-center gap-3 text-xs">
      <div className="flex items-center gap-1.5">
        <Search className="w-3.5 h-3.5 text-slate-500" />
        <span className="font-medium text-slate-600 dark:text-slate-300">Find:</span>
        <input
          type="text"
          value={query}
          onChange={(e) => onChangeQuery(e.target.value)}
          placeholder="File name, description, site..."
          autoFocus
          className="px-2 py-0.5 w-56 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-sky-500"
        />
      </div>

      <label className="flex items-center gap-1 cursor-pointer">
        <input type="checkbox" checked={inName} onChange={onToggleInName} />
        <span>File name</span>
      </label>
      <label className="flex items-center gap-1 cursor-pointer">
        <input type="checkbox" checked={inDesc} onChange={onToggleInDesc} />
        <span>Description</span>
      </label>
      <label className="flex items-center gap-1 cursor-pointer">
        <input type="checkbox" checked={inSite} onChange={onToggleInSite} />
        <span>Site / Link</span>
      </label>
      <label className="flex items-center gap-1 cursor-pointer">
        <input type="checkbox" checked={matchCase} onChange={onToggleMatchCase} />
        <span>Match case</span>
      </label>

      <button
        type="button"
        onClick={onClose}
        title="Close SearchBar"
        className="ml-auto p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
