'use client';

import { GlobalWorkerOptions, TextLayer, getDocument } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { useCallback, useEffect, useRef, useState } from 'react';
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

type Size = { width: number; height: number };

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

/**
 * One page, drawn the first time it comes near the screen (or at once when `eager`), so a long
 * file doesn't render every page up front. Until then it holds its place at the page's size.
 */
function PdfPage({
  pdf,
  n,
  size,
  eager,
  onDrawn,
}: {
  pdf: PDFDocumentProxy;
  n: number;
  size: Size;
  eager: boolean;
  onDrawn(n: number, layer: HTMLElement): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    const el = box.current;
    if (near || !el) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      { rootMargin: '100% 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near && !eager) return;
    let live = true;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    (async () => {
      const pdfPage = await pdf.getPage(n);
      const content = await pdfPage.getTextContent();
      const el = canvas.current;
      const container = layer.current;
      if (!live || !el || !container) return;
      const natural = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: size.width / natural.width });
      const ratio = window.devicePixelRatio || 1;
      el.width = Math.floor(viewport.width * ratio);
      el.height = Math.floor(viewport.height * ratio);
      container.replaceChildren();
      container.style.setProperty('--total-scale-factor', String(viewport.scale));
      renderTask = pdfPage.render({
        canvas: el,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      textLayer = new TextLayer({ textContentSource: content, container, viewport });
      await Promise.all([renderTask.promise, textLayer.render()]);
      if (!live) return;
      // pdf.js ends each line with an empty <br>; a newline keeps "end of line" and "start of
      // next" apart in the text the quote is matched against, as it is in the file's text.
      container.querySelectorAll('br').forEach((br) => br.after('\n'));
      onDrawn(n, container);
    })().catch(() => {});
    return () => {
      live = false;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdf, n, size.width, near, eager, onDrawn]);

  return (
    <div
      ref={box}
      data-page={n}
      className="relative border border-rule bg-sheet"
      style={{ width: size.width, height: size.height }}
    >
      <canvas ref={canvas} className="block h-full w-full" />
      <div ref={layer} className="textLayer" />
    </div>
  );
}

export default function PdfView({ blob, page, quote, onPageCount, onPageChange }: RendererProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [failed, setFailed] = useState(false);
  const [cited, setCited] = useState(1);
  // The page the quote is marked on: the cited page, or the first page that has the quote.
  const [markOn, setMarkOn] = useState(1);
  const [current, setCurrent] = useState(1);
  const [unmarked, setUnmarked] = useState(false);
  const searched = useRef(false);
  const column = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    let task: PDFDocumentLoadingTask | null = null;
    blob
      .arrayBuffer()
      .then(async (buffer) => {
        if (!live) return;
        task = getDocument({ data: new Uint8Array(buffer), ...UNTRUSTED });
        const doc = await task.promise;
        // Every page's size up front, so the column has its full height before pages are drawn.
        const width = column.current?.clientWidth || 600;
        const pages = await Promise.all(
          Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)),
        );
        if (!live) return;
        const start = Math.min(Math.max(Math.trunc(page ?? 1), 1), doc.numPages);
        setSizes(
          pages.map((p) => {
            const natural = p.getViewport({ scale: 1 });
            return { width, height: (natural.height * width) / natural.width };
          }),
        );
        setCited(start);
        setMarkOn(start);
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

  // Opens at the cited page; marking the quote then scrolls to the mark itself.
  useEffect(() => {
    if (!pdf) return;
    column.current?.querySelector(`[data-page="${cited}"]`)?.scrollIntoView?.({ block: 'start' });
  }, [pdf, cited]);

  // The page most in view drives "page N of M" in the viewer header.
  useEffect(() => {
    const root = column.current;
    if (!pdf || !root || typeof IntersectionObserver === 'undefined') return;
    const shown = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          shown.set(Number((e.target as HTMLElement).dataset.page), e.intersectionRatio);
        }
        const [best] = [...shown.entries()].sort((a, b) => b[1] - a[1]);
        if (best && best[1] > 0) setCurrent(best[0]);
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    root.querySelectorAll('[data-page]').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [pdf, sizes]);

  const onDrawn = useCallback(
    (n: number, layer: HTMLElement) => {
      if (!pdf || !quote || n !== markOn) return;
      const mark = markQuote(layer, quote);
      if (mark) {
        mark.scrollIntoView?.({ block: 'center' });
        setCurrent(n);
        return;
      }
      if (searched.current || n !== cited) return;
      searched.current = true;
      // The cited page is already in view, so a failed search only leaves the passage unmarked.
      void firstPageWith(pdf, quote, n)
        .catch(() => null)
        .then((other) => (other === null ? setUnmarked(true) : setMarkOn(other)));
    },
    [pdf, quote, markOn, cited],
  );

  if (failed) return <p className="text-muted">Could not load this file.</p>;
  return (
    <div className="space-y-3">
      {!pdf && <p className="text-muted">Loading…</p>}
      {unmarked && <p className="text-muted">Couldn&apos;t mark the exact passage on this page</p>}
      <div ref={column} className="space-y-4">
        {pdf &&
          sizes.map((size, i) => (
            <PdfPage
              key={i + 1}
              pdf={pdf}
              n={i + 1}
              size={size}
              eager={i + 1 === markOn}
              onDrawn={onDrawn}
            />
          ))}
      </div>
    </div>
  );
}
