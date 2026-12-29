import { useRef, useState } from 'react';
import { api, displayName, errorText, type Job } from './api';
import { keepDialogFocus } from './dialogFocus';

export function LabelChips({ job }: { job: Job }) {
  const category = (job.category || '').trim();
  const tags = job.tags || [];
  if (!category && tags.length === 0) return null;
  return (
    <div className="labelchips" aria-label="Labels">
      {category && <span className="labelchip category">{category}</span>}
      {tags.map((tag) => (
        <span key={tag} className="labelchip">
          {tag}
        </span>
      ))}
    </div>
  );
}

export function LabelsDialog({
  job,
  categories,
  close,
}: {
  job: Job;
  categories: string[];
  close: () => void;
}) {
  const [category, setCategory] = useState(job.category || '');
  const [tags, setTags] = useState<string[]>(job.tags || []);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tagInput = useRef<HTMLInputElement>(null);
  const listId = `label-categories-${job.id}`;

  function addTags() {
    const parts = draft.split(',').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...tags];
    for (const part of parts) {
      if (part.length > 32) {
        setError('A tag can be at most 32 characters.');
        return;
      }
      if (!next.some((tag) => tag.toLowerCase() === part.toLowerCase())) next.push(part);
    }
    if (next.length > 20) {
      setError('A download can have at most 20 tags.');
      return;
    }
    setTags(next);
    setDraft('');
    setError('');
  }

  function save() {
    if (busy) return;
    if (category.trim().length > 40) {
      setError('A category can be at most 40 characters.');
      return;
    }
    const nextTags = [...tags];
    for (const part of draft.split(',').map((p) => p.trim()).filter(Boolean)) {
      if (part.length > 32) {
        setError('A tag can be at most 32 characters.');
        return;
      }
      if (!nextTags.some((tag) => tag.toLowerCase() === part.toLowerCase())) nextTags.push(part);
    }
    if (nextTags.length > 20) {
      setError('A download can have at most 20 tags.');
      return;
    }
    setBusy(true);
    setError('');
    void api.setJobLabels(job.id, category, nextTags).then(close, (e) => {
      setBusy(false);
      setError(errorText(e, 'The labels could not be saved.'));
    });
  }

  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="labels-h">
      <div className="dialog" onKeyDown={keepDialogFocus}>
        <h2 id="labels-h">Labels</h2>
        <p className="labeljob">{displayName(job)}</p>
        <div className="field">
          <label htmlFor={listId}>Category</label>
          <div className="input">
            <input
              id={listId}
              list={`${listId}-options`}
              aria-label="Category"
              placeholder="No category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              spellCheck={false}
            />
          </div>
          <datalist id={`${listId}-options`}>
            {categories.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label htmlFor={`${listId}-tags`}>Tags</label>
          <div className="labeltags">
            {tags.map((tag) => (
              <span key={tag} className="labelchip">
                {tag}
                <button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  onClick={() => setTags((prev) => prev.filter((value) => value !== tag))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="labeladd">
            <div className="input">
              <input
                id={`${listId}-tags`}
                ref={tagInput}
                aria-label="Add a tag"
                placeholder="Add a tag and press Enter"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    addTags();
                  }
                }}
                spellCheck={false}
              />
            </div>
            <button type="button" className="btn sm" disabled={!draft.trim()} onClick={addTags}>
              Add
            </button>
          </div>
        </div>
        {error && (
          <div className="errbox" role="alert">
            {error}
          </div>
        )}
        <div className="buttons">
          <button className="btn" autoFocus disabled={busy} onClick={close}>
            Cancel
          </button>
          <span className="spacer" />
          <button className="btn primary" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save labels'}
          </button>
        </div>
      </div>
    </div>
  );
}
