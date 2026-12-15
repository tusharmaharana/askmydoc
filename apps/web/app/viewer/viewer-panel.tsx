'use client';

import type { DocumentDetail, VersionSummary } from '@askmydoc/shared';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ApiRequestError, fetchVersionFile, getDocument } from '../api';
import { formatWhen } from '../format';
import { useViewer, type ViewerTarget } from './viewer-context';

/**
 * What every file-type renderer receives. Paged formats report their page count with
 * `onPageCount` and the page on screen with `onPageChange`, for the panel's header.
 */
export type RendererProps = {
  blob: Blob;
  page?: number;
  quote?: string;
  onPageCount?(n: number): void;
  onPageChange?(page: number): void;
};

const TextView = lazy(() => import('./text-view'));
const PdfView = lazy(() => import('./pdf-view'));
const DocxView = lazy(() => import('./docx-view'));

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function Renderer({ mime, ...props }: RendererProps & { mime: string }) {
  if (mime === 'text/plain' || mime === 'text/markdown') {
    return <TextView {...props} markdown={mime === 'text/markdown'} />;
  }
  if (mime === 'application/pdf') return <PdfView {...props} />;
  if (mime === DOCX_MIME) return <DocxView {...props} />;
  return <Note>Preview not available yet</Note>;
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'deleted' }
  | { kind: 'failed' }
  | { kind: 'found'; document: DocumentDetail; version: VersionSummary; file: Blob | null };

const isNotFound = (err: unknown) => err instanceof ApiRequestError && err.code === 'not_found';

function Note({ children }: { children: string }) {
  return <p className="text-muted">{children}</p>;
}

// Keyed by target in the panel, so each open starts from a clean state and a fresh DOM.
function ViewerBody({ target, onClose }: { target: ViewerTarget; onClose(): void }) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [pageShown, setPageShown] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    const settle = (next: Loaded) => current && setLoaded(next);
    (async () => {
      let document: DocumentDetail;
      try {
        document = await getDocument(target.documentId);
      } catch (err) {
        return settle(isNotFound(err) ? { kind: 'deleted' } : { kind: 'failed' });
      }
      const version = document.versions.find((v) => v.id === target.versionId);
      // Checked before the file request so a deleted file is never fetched.
      if (!version) return settle({ kind: 'deleted' });
      try {
        const file = await fetchVersionFile(target.documentId, target.versionId);
        settle({ kind: 'found', document, version, file });
      } catch (err) {
        settle(
          isNotFound(err) ? { kind: 'found', document, version, file: null } : { kind: 'failed' },
        );
      }
    })();
    return () => {
      current = false;
    };
  }, [target.documentId, target.versionId]);

  return (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-rule px-6 py-4">
        <div className="min-w-0">
          {loaded.kind === 'found' && (
            <>
              <h2 className="truncate font-serif text-xl font-semibold">{loaded.document.title}</h2>
              <p className="mt-1 text-sm text-muted">
                <span>{loaded.version.filename}</span>
                {' · '}
                <span>{`uploaded ${formatWhen(loaded.version.createdAt)}`}</span>
                {pageCount !== null && pageShown !== null && (
                  <>
                    {' · '}
                    <span>{`page ${pageShown} of ${pageCount}`}</span>
                  </>
                )}
              </p>
            </>
          )}
        </div>
        <button
          type="button"
          aria-label="Close viewer"
          className="rounded-md px-2 py-1 text-muted hover:text-ink"
          onClick={onClose}
        >
          ✕
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
        {loaded.kind === 'loading' && <Note>Loading…</Note>}
        {loaded.kind === 'deleted' && <Note>This file has been deleted.</Note>}
        {loaded.kind === 'failed' && <Note>Could not load this file.</Note>}
        {loaded.kind === 'found' && !loaded.file && <Note>Preview not available yet</Note>}
        {loaded.kind === 'found' && loaded.file && (
          <Suspense fallback={<Note>Loading…</Note>}>
            <Renderer
              mime={loaded.version.mime}
              blob={loaded.file}
              page={target.page}
              quote={target.quote}
              onPageCount={setPageCount}
              onPageChange={setPageShown}
            />
          </Suspense>
        )}
      </div>
    </>
  );
}

export function ViewerPanel() {
  const { target, close } = useViewer();
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const opened = target !== null;

  useEffect(() => {
    if (!opened) return;
    if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    panel.current?.focus();
  }, [opened, target]);

  if (!target) return null;

  function closeAndReturnFocus() {
    close();
    trigger.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeAndReturnFocus();
  }

  return (
    <aside
      ref={panel}
      aria-label="Viewer"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-20 flex flex-col bg-sheet lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:min-w-0 lg:flex-1 lg:border-l lg:border-rule"
    >
      <ViewerBody key={JSON.stringify(target)} target={target} onClose={closeAndReturnFocus} />
    </aside>
  );
}
