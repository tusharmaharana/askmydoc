import { MAX_UPLOAD_BYTES, SUPPORTED_MIME, resolveMime } from '@askmydoc/shared';

// Extensions are listed because browsers often give .md files no mime type at all.
export const UPLOAD_ACCEPT = '.pdf,.docx,.txt,.md,' + SUPPORTED_MIME.join(',');

export function checkUpload(file: File): 'payload_too_large' | 'unsupported_type' | null {
  if (file.size > MAX_UPLOAD_BYTES) return 'payload_too_large';
  if (!resolveMime(file.type, file.name)) return 'unsupported_type';
  return null;
}
