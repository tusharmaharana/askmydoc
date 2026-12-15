'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { ApiRequestError, errorText } from '../api';
import { UPLOAD_ACCEPT, checkUpload } from '../upload-rules';

export function UploadButton({
  label,
  onUpload,
}: {
  label: string;
  onUpload(file: File): Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Cleared on every attempt so the same file can't be resent by accident (#74),
    // while picking it again on purpose still fires a change.
    input.value = '';
    if (!file || uploading) return;
    setError(null);
    const problem = checkUpload(file);
    if (problem) {
      setError(errorText(new ApiRequestError(problem, 0)));
      return;
    }
    setUploading(true);
    try {
      await onUpload(file);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={UPLOAD_ACCEPT}
        onChange={(event) => void handleChange(event)}
      />
      <button
        type="button"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        className="rounded-md bg-ink px-3 py-1.5 text-sm text-sheet hover:bg-ink/85 disabled:opacity-60 disabled:hover:bg-ink"
      >
        {uploading ? 'Uploading…' : label}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
