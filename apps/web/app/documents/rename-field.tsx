'use client';

import { useState, type KeyboardEvent } from 'react';
import { errorText, updateDocument } from '../api';
import { useToast } from '../ui/toast';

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
  const toast = useToast();

  async function save() {
    const next = draft.trim();
    if (!next || saving) return;
    setSaving(true);
    try {
      await updateDocument(documentId, { title: next });
      await onSaved();
      toast.success(`Renamed to ${next}.`);
      onDone();
    } catch (err) {
      toast.error(errorText(err));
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
    <input
        aria-label="Title"
        autoFocus
        value={draft}
        disabled={saving}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-md border border-rule bg-sheet px-2 font-serif font-medium"
      />
  );
}
