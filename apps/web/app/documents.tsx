'use client';

import type { DocumentSummary } from '@askmydoc/shared';
import { useState, type FormEvent } from 'react';
import { errorText, uploadDocument } from './api';
import { useDocuments } from './use-documents';

function statusText(status: DocumentSummary['latestStatus']): string {
  if (status === 'pending' || status === 'processing') return `${status}…`;
  return status ?? 'no versions';
}

export function Documents() {
  const { documents, failed, refresh } = useDocuments();
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUpload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      await uploadDocument(file);
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="mt-6 border-b border-slate-200 pb-6">
      <form className="flex items-center gap-3" onSubmit={(e) => void handleUpload(e)}>
        <label htmlFor="upload">Upload a .txt file</label>
        <input
          id="upload"
          type="file"
          accept=".txt,text/plain"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <button className="rounded border px-2 py-1" disabled={!file || uploading}>
          Upload
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-rose-600">
          {error}
        </p>
      )}
      <h2 className="mt-6 font-medium">Your documents</h2>
      {failed && <p className="mt-2 text-rose-600">Could not load your documents.</p>}
      {documents?.length === 0 && <p className="mt-2 text-slate-500">No documents yet.</p>}
      <ul className="mt-2">
        {documents?.map((d) => (
          <li key={d.id} className="flex justify-between py-1">
            <span>{d.title}</span>
            <span className="text-slate-500">{statusText(d.latestStatus)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
