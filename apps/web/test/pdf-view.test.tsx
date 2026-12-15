// @vitest-environment jsdom
import type { AskResponse } from '@askmydoc/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../app/app-shell';
import AskPage from '../app/ask/page';
import PdfView from '../app/viewer/pdf-view';
import { detail, json, me, stubApi, version } from './fake-api';

type Item = { str: string; hasEOL: boolean };

// Each line is one text item ending in a line break, as pdf.js reports wrapped text.
const PAGES: Item[][] = [
  ['Chain care basics.', 'Keep the bike clean.'],
  ['Clean and lubricate', 'the chain every 300 km.'],
  ['Tyre pressure matters.', 'Pump the tyres to', '4 bar before a ride.'],
].map((lines) => lines.map((str, i) => ({ str, hasEOL: i < lines.length - 1 })));

vi.mock('next/navigation', () => ({ usePathname: () => '/ask' }));

const pdfjs = vi.hoisted(() => ({ getDocument: vi.fn(), options: [] as unknown[] }));

vi.mock('pdfjs-dist', () => {
  // Mirrors pdf.js's text layer: one span per item and a <br> (no text) after each line.
  class TextLayer {
    constructor(
      private readonly params: { textContentSource: { items: Item[] }; container: HTMLElement },
    ) {}
    async render() {
      for (const item of this.params.textContentSource.items) {
        const span = document.createElement('span');
        span.textContent = item.str;
        this.params.container.append(span);
        if (item.hasEOL) this.params.container.append(document.createElement('br'));
      }
    }
    cancel() {}
  }
  return { GlobalWorkerOptions: {}, TextLayer, getDocument: pdfjs.getDocument };
});

// `beforeText` lets a test hold back or fail one page's text, e.g. during the fallback search.
function fakePdf(pages = PAGES, beforeText: (n: number) => Promise<void> = async () => {}) {
  const viewport = { width: 600, height: 800, scale: 1 };
  pdfjs.getDocument.mockImplementation((options: unknown) => {
    pdfjs.options.push(options);
    return {
      destroy: vi.fn(),
      promise: Promise.resolve({
        numPages: pages.length,
        destroy: vi.fn(),
        getPage: async (n: number) => ({
          getViewport: () => viewport,
          getTextContent: async () => {
            await beforeText(n);
            return { items: pages[n - 1] };
          },
          render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
          cleanup: vi.fn(),
        }),
      }),
    };
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  pdfjs.getDocument.mockReset();
  pdfjs.options.length = 0;
});

const blob = () => new Blob(['%PDF-1.7'], { type: 'application/pdf' });
const NOTE = "Couldn't mark the exact passage on this page";

// pdf.js pages are drawn as they scroll into view; jsdom has no IntersectionObserver, so the
// viewer draws them all, which lets each test read any page.
function pageLayer(container: HTMLElement, n: number) {
  return container.querySelector(`[data-page="${n}"] .textLayer`);
}

async function shownPages(container: HTMLElement, count = PAGES.length) {
  await vi.waitFor(() => {
    for (let n = 1; n <= count; n += 1) expect(pageLayer(container, n)?.textContent).toBeTruthy();
  });
}

function markedPage(container: HTMLElement) {
  return container
    .querySelector('mark[data-quote]')
    ?.closest('[data-page]')
    ?.getAttribute('data-page');
}

const scrolled: Element[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

describe('PdfView', () => {
  it('shows every page in one scrolling column, with no page buttons', async () => {
    fakePdf();
    const { container } = render(<PdfView blob={blob()} />);
    await shownPages(container);
    expect(container.querySelectorAll('[data-page]')).toHaveLength(3);
    expect(pageLayer(container, 3)?.textContent).toContain('Tyre pressure matters.');
    expect(screen.queryByRole('button', { name: /page/i })).toBeNull();
  });

  it('scrolls to the cited page and marks the quote there', async () => {
    fakePdf();
    const onPageChange = vi.fn();
    const { container } = render(
      <PdfView
        blob={blob()}
        page={2}
        quote="Clean and lubricate the chain every 300 km."
        onPageChange={onPageChange}
      />,
    );
    await vi.waitFor(() => expect(markedPage(container)).toBe('2'));
    const marked = [...container.querySelectorAll('mark[data-quote]')].map((m) => m.textContent);
    expect(marked.join('')).toBe('Clean and lubricate\nthe chain every 300 km.');
    expect(scrolled).toContain(container.querySelector('mark[data-quote]'));
    expect(onPageChange).toHaveBeenLastCalledWith(2);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('marks the first other page that has the quote and scrolls to it', async () => {
    fakePdf();
    const onPageChange = vi.fn();
    const { container } = render(
      <PdfView
        blob={blob()}
        page={2}
        quote="Pump the tyres to 4 bar"
        onPageChange={onPageChange}
      />,
    );
    await vi.waitFor(() => expect(markedPage(container)).toBe('3'));
    expect(scrolled).toContain(container.querySelector('mark[data-quote]'));
    expect(onPageChange).toHaveBeenLastCalledWith(3);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('keeps the cited page in view with a note when the quote is nowhere', async () => {
    fakePdf();
    const { container } = render(
      <PdfView blob={blob()} page={2} quote="Replace the brake pads." />,
    );
    expect(await screen.findByText(NOTE)).toBeTruthy();
    expect(container.querySelector('mark')).toBeNull();
    expect(scrolled).toContain(container.querySelector('[data-page="2"]'));
  });

  it('marks the first match in page order when the quote is on pages 1 and 3', async () => {
    const pages = [
      [{ str: 'Check the tyres weekly.', hasEOL: false }],
      [{ str: 'Nothing about tyres here.', hasEOL: false }],
      [{ str: 'Again: check the tyres weekly.', hasEOL: false }],
    ];
    fakePdf(pages);
    const { container } = render(<PdfView blob={blob()} page={2} quote="check the tyres weekly" />);
    await vi.waitFor(() => expect(markedPage(container)).toBe('1'));
    expect(container.querySelectorAll('mark[data-quote]').length).toBeGreaterThan(0);
    expect(pageLayer(container, 3)?.querySelector('mark')).toBeNull();
  });

  it('shows the note when searching other pages fails', async () => {
    fakePdf(PAGES, async (n) => {
      if (n === 1) throw new Error('Bad XRef entry');
    });
    render(<PdfView blob={blob()} page={2} quote="Replace the brake pads." />);
    expect(await screen.findByText(NOTE)).toBeTruthy();
    expect(screen.queryByText('Could not load this file.')).toBeNull();
  });

  it('starts at page 1 with no mark when there is no quote', async () => {
    fakePdf();
    const onPageCount = vi.fn();
    const onPageChange = vi.fn();
    const { container } = render(
      <PdfView blob={blob()} onPageCount={onPageCount} onPageChange={onPageChange} />,
    );
    await shownPages(container);
    expect(container.querySelector('mark')).toBeNull();
    expect(onPageCount).toHaveBeenCalledWith(3);
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('clamps a cited page beyond the end to the last page', async () => {
    fakePdf();
    const onPageChange = vi.fn();
    const { container } = render(<PdfView blob={blob()} page={9} onPageChange={onPageChange} />);
    await shownPages(container);
    expect(onPageChange).toHaveBeenLastCalledWith(3);
    expect(scrolled).toContain(container.querySelector('[data-page="3"]'));
  });

  it('loads with XFA off and renders no links', async () => {
    fakePdf();
    const { container } = render(<PdfView blob={blob()} />);
    await shownPages(container);
    expect(pdfjs.options[0]).toMatchObject({ enableXfa: false });
    expect(container.querySelector('a')).toBeNull();
  });

  it('says so when the file cannot be read as a PDF', async () => {
    pdfjs.getDocument.mockReturnValue({
      destroy: vi.fn(),
      promise: Promise.reject(new Error('Invalid PDF structure.')),
    });
    render(<PdfView blob={blob()} />);
    expect(await screen.findByText('Could not load this file.')).toBeTruthy();
  });
});

describe('Viewer with a PDF', () => {
  const DOC_ID = '22222222-2222-4222-8222-000000000001';
  const VID = '33333333-3333-4333-8333-000000000001';
  const DOC_PATH = `/api/documents/${DOC_ID}`;
  const reply: AskResponse = {
    answer: 'Lubricate the chain every 300 km.',
    refused: false,
    citations: [
      {
        documentId: DOC_ID,
        documentTitle: 'Bike care',
        versionId: VID,
        versionNo: 1,
        page: 2,
        quote: 'Clean and lubricate the chain every 300 km.',
      },
    ],
  };

  it('shows page N of M in the header', async () => {
    fakePdf();
    stubApi({
      'GET /api/auth/me': () => json(me),
      'GET /api/health': () => json({ db: 'up', models: 'up', provider: 'qwen-local' }),
      'GET /api/documents': () => json([]),
      'POST /api/ask': () => json(reply),
      [`GET ${DOC_PATH}`]: () =>
        json(
          detail(
            'Bike care',
            [version({ id: VID, filename: 'bike.pdf', mime: 'application/pdf' })],
            {
              id: DOC_ID,
            },
          ),
        ),
      [`GET ${DOC_PATH}/versions/${VID}/file`]: () =>
        new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }),
    });
    render(
      <AppShell>
        <AskPage />
      </AppShell>,
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'Ask a question' }), 'Chain?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await userEvent.click(await screen.findByRole('button', { name: /^Source 1/ }));
    const panel = within(await screen.findByRole('complementary', { name: 'Viewer' }));
    expect(await panel.findByText('page 2 of 3')).toBeTruthy();
    expect(panel.queryByRole('button', { name: /page/i })).toBeNull();
  });
});
