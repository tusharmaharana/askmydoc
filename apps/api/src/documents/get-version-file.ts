import { getVersion } from '@askmydoc/db';
import type { AppDeps } from '../app';
import { notFound, uuidParam } from './params';
import { documentRoute } from './route-errors';

export function getVersionFileRoute(deps: AppDeps) {
  return documentRoute(async (req, res) => {
    const version = await getVersion(req.userId, uuidParam(req, 'vid'));
    if (!version || version.documentId !== uuidParam(req, 'id')) throw notFound();
    const bytes = await readStoredFile(deps, version.storagePath);
    // setHeader, not res.set: Express would append a charset the stored file may not be in.
    res.setHeader('Content-Type', version.mime);
    res.set({
      'Content-Length': String(bytes.length),
      'Content-Disposition': inlineDisposition(version.filename),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.status(200).end(bytes);
  });
}

// A version row whose file is gone (deleted concurrently, or lost) is as absent as a missing row.
async function readStoredFile(deps: AppDeps, storagePath: string): Promise<Buffer> {
  try {
    return await deps.fileStore.get(storagePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound();
    throw error;
  }
}

// The filename is user input, so the quoted fallback keeps only printable ASCII minus `"` and
// `\` (no header injection, no broken quoting); `filename*` (RFC 5987) carries the real name.
function inlineDisposition(filename: string): string {
  const fallback = filename.replace(/["\\\r\n]/g, '').replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
