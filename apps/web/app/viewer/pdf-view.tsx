'use client';

import { GlobalWorkerOptions, TextLayer, getDocument } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { useEffect, useRef, useState } from 'react';
import { findQuote, markQuote } from './mark-quote';
import type { RendererProps } from './viewer-panel';

// A classic worker, not `type: 'module'`: Turbopack's worker bootstrap loads its chunks with
// importScripts, which module workers do not have.
if (typeof Worker !== 'undefined' && !GlobalWorkerOptions.workerPort) {
  GlobalWorkerOptions.workerPort = new Worker(new URL('./pdf-worker.ts', import.meta.url));
}

// The file is untrusted: no XFA forms, and no annotation layer is rendered, so nothing in the
// file can run or navigate. pdf.js 6 has no eval path left to switch off.
const UNTRUSTED = { enableXfa: false } as const;

const BUTTON =
  'rounded-md border border-rule px-3 py-1 text-sm hover:bg-paper disabled:opacity-40 disabled:hover:bg-transparent';

function pageText(content: TextContent): string {
  return content.items
    .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
    .join('');
}

async function firstPageWith(pdf: PDFDocumentProxy, quote: string, skip: number) {
  for (let n = 1; n <= pdf.numPages; n += 1) {
    if (n === skip) continue;
    const content = await (await pdf.getPage(n)).getTextContent();
    if (findQuote(pageText(content), quote)) return n;
  }
  return null;
}

export default function PdfView({ blob, page, quote, onPageCount, onPageChange }: RendererProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [cited, setCited] = useState(1);
  const [current, setCurrent] = useState(1);
  const [unmarked, setUnmarked] = useState(false);
  const searched = useRef(false);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    let task: PDFDocumentLoadingTask | null = null;
    blob
      .arrayBuffer()
      .then(async (buffer) => {
        if (!live) return;
        task = getDocument({ data: new Uint8Array(buffer), ...UNTRUSTED });
        const doc = await task.promise;
        if (!live) return;
        const start = Math.min(Math.max(Math.trunc(page ?? 1), 1), doc.numPages);
        setCited(start);
        setCurrent(start);
        setPdf(doc);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      void task?.destroy();
    };
  }, [blob, page]);

  useEffect(() => {
    if (pdf) onPageCount?.(pdf.numPages);
  }, [pdf, onPageCount]);

  useEffect(() => {
    if (pdf) onPageChange?.(current);
  }, [pdf, current, onPageChange]);

  useEffect(() => {
    if (!pdf) return;
    let live = true;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    (async () => {
      const pdfPage = await pdf.getPage(current);
      const content = await pdfPage.getTextContent();
      const el = canvas.current;
      const container = layer.current;
      if (!live || !el || !container) return;
      const natural = pdfPage.getViewport({ scale: 1 });
      const width = frame.current?.clientWidth;
      const viewport = pdfPage.getViewport({ scale: width ? width / natural.width : 1 });
      const ratio = window.devicePixelRatio || 1;
      el.width = Math.floor(viewport.width * ratio);
      el.height = Math.floor(viewport.height * ratio);
      el.style.width = `${viewport.width}px`;
      el.style.height = `${viewport.height}px`;
      container.replaceChildren();
      container.style.setProperty('--total-scale-factor', String(viewport.scale));
      renderTask = pdfPage.render({
        canvas: el,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      textLayer = new TextLayer({ textContentSource: content, container, viewport });
      await Promise.all([renderTask.promise, textLayer.render()]);
      if (!live || !quote) return;
      // pdf.js ends each line with an empty <br>; a newline keeps "end of line" and "start of
      // next" apart in the text the quote is matched against, as it is in the file's text.
      container.querySelectorAll('br').forEach((br) => br.after('\n'));
      const mark = markQuote(container, quote);
      if (mark) return mark.scrollIntoView?.({ block: 'center' });
      // Only the cited page triggers the search, so turning pages never jumps away on its own.
      if (searched.current || current !== cited) return;
      searched.current = true;
      // The page is already on screen, so a failed search only means the passage stays unmarked.
      const other = await firstPageWith(pdf, quote, current).catch(() => null);
      // A miss is recorded even if the reader has turned the page meanwhile, so the note is
      // there when they come back; a hit only jumps while the cited page is still shown.
      if (other === null) setUnmarked(true);
      else if (live) setCurrent(other);
    })().catch(() => live && setFailed(true));
    return () => {
      live = false;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdf, current, cited, quote]);

  if (failed) return <p className="text-muted">Could not load this file.</p>;
  return (
    <div className="space-y-3">
      {pdf && (
        <div className="flex gap-2">
          <button
            type="button"
            className={BUTTON}
            disabled={current <= 1}
            onClick={() => setCurrent(current - 1)}
          >
            Previous page
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={current >= pdf.numPages}
            onClick={() => setCurrent(current + 1)}
          >
            Next page
          </button>
        </div>
      )}
      {!pdf && <p className="text-muted">Loading…</p>}
      {unmarked && current === cited && (
        <p className="text-muted">Couldn&apos;t mark the exact passage on this page</p>
      )}
      <div ref={frame}>
        <div className="relative inline-block border border-rule">
          <canvas ref={canvas} className="block" />
          <div ref={layer} className="textLayer" />
        </div>
      </div>
    </div>
  );
}
