'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { ApiRequestError, errorText } from '../api';
import { UPLOAD_ACCEPT, checkUpload } from '../upload-rules';
import { BUTTON } from '../ui/button';
import { useToast } from '../ui/toast';

export function UploadButton({
  label,
  onUpload,
}: {
  label: string;
  onUpload(file: File): Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const toast = useToast();

  async function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Cleared on every attempt so the same file can't be resent by accident (#74),
    // while picking it again on purpose still fires a change.
    input.value = '';
    if (!file || uploading) return;
    const problem = checkUpload(file);
    if (problem) {
      toast.error(errorText(new ApiRequestError(problem, 0)));
      return;
    }
    setUploading(true);
    try {
      await onUpload(file);
      toast.success(`Uploaded ${file.name}. It's being processed.`);
    } catch (err) {
      toast.error(errorText(err));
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
        className={BUTTON.primary}
      >
        {uploading ? 'Uploading…' : label}
      </button>
    </div>
  );
}
