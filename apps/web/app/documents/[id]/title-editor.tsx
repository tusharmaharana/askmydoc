'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { errorText, updateDocument } from '../../api';

export function TitleEditor({
  documentId,
  title,
  onSaved,
}: {
  documentId: string;
  title: string;
  onSaved(): Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const editing = draft !== null;
  const wasEditing = useRef(false);

  // The Rename button unmounts while editing, so focus returns to it once it is back.
  useEffect(() => {
    if (wasEditing.current && !editing) renameRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  async function save() {
    const next = draft?.trim();
    if (!next || saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateDocument(documentId, { title: next });
      await onSaved();
      setDraft(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setError(null);
      setDraft(null);
    }
  }

  return (
    <div>
      {!editing ? (
        <div className="flex items-baseline gap-3">
          <h1 className="font-serif text-2xl font-semibold">{title}</h1>
          <button
            ref={renameRef}
            type="button"
            onClick={() => setDraft(title)}
            className="rounded-md px-2 py-0.5 text-sm text-muted hover:bg-sheet"
          >
            Rename
          </button>
        </div>
      ) : (
        <input
          aria-label="Title"
          autoFocus
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          className="w-full max-w-md rounded-md border border-rule bg-sheet px-2 py-1 font-serif text-2xl font-semibold"
        />
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
