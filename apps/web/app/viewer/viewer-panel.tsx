'use client';

import type { DocumentDetail, VersionSummary } from '@askmydoc/shared';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ApiRequestError, fetchVersionFile, getDocument } from '../api';
import { formatWhen } from '../format';
import { HEADER_BAR } from '../ui/page-layout';
import { useViewer, type ViewerTarget } from './viewer-context';
import { BUTTON } from '../ui/button';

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
  return <Note>Preview not available for this file type.</Note>;
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'deleted' }
  | { kind: 'failed' }
  | { kind: 'found'; document: DocumentDetail; version: VersionSummary; file: Blob };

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
        // The version can be deleted between the two requests.
        settle(isNotFound(err) ? { kind: 'deleted' } : { kind: 'failed' });
      }
    })();
    return () => {
      current = false;
    };
  }, [target.documentId, target.versionId]);

  return (
    <>
      <header className={`${HEADER_BAR} border-b border-rule px-6`}>
        {/* Same two rows as the page header, so the subtitle lines meet across the divider. */}
        <div className="min-w-0 flex-1">
          <div className="flex h-9 items-center justify-between gap-4">
            <h2 className="truncate font-serif text-title font-semibold">
              {loaded.kind === 'found' ? loaded.document.title : ''}
            </h2>
            <button
              type="button"
              aria-label="Close viewer"
              className={BUTTON.icon}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
          {loaded.kind === 'found' && (
            <p className="mt-1 truncate text-small text-muted">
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
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
        {loaded.kind === 'loading' && <Note>Loading…</Note>}
        {loaded.kind === 'deleted' && <Note>This file has been deleted.</Note>}
        {loaded.kind === 'failed' && <Note>Could not load this file.</Note>}
        {loaded.kind === 'found' && (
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
