'use client';

import { useState, type KeyboardEvent } from 'react';
import { errorText, updateDocument } from '../api';

/** Inline title input: Enter saves a non-blank title, Esc cancels; `onDone` runs either way. */
export function RenameField({
  documentId,
  title,
  onSaved,
  onDone,
}: {
  documentId: string;
  title: string;
  onSaved(): Promise<void>;
  onDone(): void;
}) {
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const next = draft.trim();
    if (!next || saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateDocument(documentId, { title: next });
      await onSaved();
      onDone();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onDone();
    }
  }

  return (
    <div>
      <input
        aria-label="Title"
        autoFocus
        value={draft}
        disabled={saving}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-md border border-rule bg-sheet px-2 font-serif font-medium"
      />
      {error && (
        <p role="alert" className="mt-1 text-small text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
