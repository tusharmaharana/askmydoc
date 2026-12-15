'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { errorText, updateDocument } from '../api';
import { INPUT } from '../ui/input';
import { useToast } from '../ui/toast';

/**
 * Inline title input: Enter saves a non-blank title; Esc or clicking elsewhere cancels. `onDone`
 * runs either way.
 */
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
  // Read by onBlur: the input disables (and blurs) as a save starts, before state re-renders.
  const savingNow = useRef(false);
  const toast = useToast();

  async function save() {
    const next = draft.trim();
    if (!next || savingNow.current) return;
    savingNow.current = true;
    setSaving(true);
    try {
      await updateDocument(documentId, { title: next });
      await onSaved();
      toast.success(`Renamed to ${next}.`);
      onDone();
    } catch (err) {
      toast.error(errorText(err));
      savingNow.current = false;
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
      // Clicking anywhere else cancels, so an unwanted rename never needs Esc.
      onBlur={() => !savingNow.current && onDone()}
      className={`${INPUT} font-medium`}
    />
  );
}
