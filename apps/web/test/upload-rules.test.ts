import { MAX_UPLOAD_BYTES, SUPPORTED_MIME } from '@askmydoc/shared';
import { describe, expect, it } from 'vitest';
import { UPLOAD_ACCEPT, checkUpload } from '../app/upload-rules';

function file(name: string, type: string, size = 10): File {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('checkUpload', () => {
  it('rejects a file one byte over the limit', () => {
    expect(checkUpload(file('big.pdf', 'application/pdf', MAX_UPLOAD_BYTES + 1))).toBe(
      'payload_too_large',
    );
  });

  it('accepts a file exactly at the limit', () => {
    expect(checkUpload(file('big.pdf', 'application/pdf', MAX_UPLOAD_BYTES))).toBeNull();
  });

  it.each(['', 'application/octet-stream'])(
    'accepts Markdown whose browser type is %j, deciding by extension',
    (type) => {
      expect(checkUpload(file('notes.md', type))).toBeNull();
    },
  );

  it('accepts PDF, Word and text files', () => {
    expect(checkUpload(file('a.pdf', 'application/pdf'))).toBeNull();
    expect(checkUpload(file('a.docx', SUPPORTED_MIME[1]))).toBeNull();
    expect(checkUpload(file('a.txt', 'text/plain'))).toBeNull();
  });

  it('rejects an image', () => {
    expect(checkUpload(file('a.png', 'image/png'))).toBe('unsupported_type');
  });
});

describe('UPLOAD_ACCEPT', () => {
  it('names every supported mime and every extension', () => {
    const parts = UPLOAD_ACCEPT.split(',');
    for (const mime of SUPPORTED_MIME) expect(parts).toContain(mime);
    for (const ext of ['.pdf', '.docx', '.txt', '.md']) expect(parts).toContain(ext);
  });
});
