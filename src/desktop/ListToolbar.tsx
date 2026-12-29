import { useEffect, useRef } from 'react';
import type { Job } from './api';
import { Icon } from './icons';
import { SORT_OPTIONS, bulkTargets, type BulkAction, type SortKey } from './listTools';

export function ListToolbar({
  query,
  onQuery,
  sort,
  onSort,
  noun,
  tag,
  tags,
  onTag,
}: {
  query: string;
  onQuery: (query: string) => void;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  noun: 'downloads' | 'torrents';
  tag: string;
  tags: string[];
  onTag: (tag: string) => void;
}) {
  return (
    <div className="list-toolbar">
      <div className="searchfield" role="search">
        <Icon name="search" />
        <input
          type="search"
          aria-label={`Search ${noun}`}
          placeholder={`Search ${noun} by name, site or folder…`}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
        {query && (
          <button type="button" className="icon-btn searchclear" aria-label="Clear search" title="Clear search" onClick={() => onQuery('')}>
            <Icon name="close" />
          </button>
        )}
      </div>
      <label className="sortctl">
        <span>Sort</span>
        <select aria-label={`Sort ${noun}`} value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
          {SORT_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {tags.length > 0 && (
        <label className="sortctl">
          <span>Tag</span>
          <select aria-label={`Filter ${noun} by tag`} value={tag} onChange={(e) => onTag(e.target.value)}>
            <option value="">All tags</option>
            {tags.map((value) => (
              <option key={value.toLowerCase()} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export function TriStateCheckbox({
  checked,
  indeterminate = false,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="selbox"
      aria-label={label}
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}

const ACTIONS: { id: BulkAction; label: string }[] = [
  { id: 'pause', label: 'Pause' },
  { id: 'resume', label: 'Resume' },
  { id: 'start', label: 'Start now' },
  { id: 'cancel', label: 'Cancel' },
  { id: 'remove', label: 'Remove' },
];

export function BulkBar({
  selected,
  onAction,
  onClear,
}: {
  selected: Job[];
  onAction: (action: BulkAction) => void;
  onClear: () => void;
}) {
  return (
    <div className="bulkbar" role="region" aria-label="Bulk actions">
      <b className="num">{selected.length} selected</b>
      <div className="bulkactions">
        {ACTIONS.map(({ id, label }) => {
          const count = bulkTargets(id, selected).length;
          if (!count) return null;
          return (
            <button key={id} className={`btn sm ${id === 'cancel' || id === 'remove' ? 'danger' : ''}`} onClick={() => onAction(id)}>
              {label} ({count})
            </button>
          );
        })}
      </div>
      <button className="btn text" onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}
