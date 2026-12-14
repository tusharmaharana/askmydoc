import { MAX_UPLOAD_BYTES, resolveMime, type CanonicalMime } from '@askmydoc/shared';
import type { Request, Response } from 'express';
import multer from 'multer';
import { HttpError } from '../middleware/error-handler';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  // Without it busboy decodes a non-ASCII filename as latin1.
  defParamCharset: 'utf8',
}).single('file');

const ACCEPTED_MIMES: readonly CanonicalMime[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
];

export interface ReceivedUpload {
  file: Express.Multer.File;
  mime: CanonicalMime;
}

function uploadError(error: unknown): HttpError {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
    return new HttpError(413, 'payload_too_large', 'Files must be 20 MB or smaller');
  }
  // Busboy throws plain Errors for bodies it can't parse (no boundary, truncated part).
  return new HttpError(400, 'validation', 'Send one file in the "file" field');
}

/**
 * Parses the multipart body of an upload route and checks its one `file` field.
 * Rejects with an `HttpError`: 413 too large, 400 missing or unreadable, 415 unsupported type.
 */
export function receiveUpload(req: Request, res: Response): Promise<ReceivedUpload> {
  return new Promise((resolve, reject) => {
    upload(req, res, (error: unknown) => {
      if (error) return reject(uploadError(error));
      const { file } = req;
      if (!file) {
        return reject(new HttpError(400, 'validation', 'Send one file in the "file" field'));
      }
      const mime = resolveMime(file.mimetype, file.originalname);
      if (!mime || !ACCEPTED_MIMES.includes(mime)) {
        return reject(
          new HttpError(
            415,
            'unsupported_type',
            'Only PDF, DOCX, TXT and Markdown files can be uploaded.',
          ),
        );
      }
      resolve({ file, mime });
    });
  });
}
