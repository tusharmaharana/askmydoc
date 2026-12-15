// @vitest-environment jsdom
import type { AskResponse } from '@askmydoc/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../app/app-shell';
import AskPage from '../app/ask/page';
import DocxView from '../app/viewer/docx-view';
import { detail, json, me, stubApi, version } from './fake-api';

vi.mock('next/navigation', () => ({ usePathname: () => '/ask' }));

const docx = vi.hoisted(() => ({ renderAsync: vi.fn(), connectedAtRender: [] as boolean[] }));
vi.mock('docx-preview', () => ({ renderAsync: docx.renderAsync }));

const QUOTE = 'Full-time employees get 25 days';
const BLOB = new Blob(['docx bytes']);

function renders(html: string) {
  docx.renderAsync.mockImplementation(async (_blob: Blob, container: HTMLElement) => {
    docx.connectedAtRender.push(container.isConnected);
    container.innerHTML = html;
  });
}

beforeEach(() => {
  docx.renderAsync.mockReset();
  docx.connectedAtRender = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function shown(quote?: string) {
  const view = render(<DocxView blob={BLOB} quote={quote} />);
  await waitFor(() => expect(view.container.querySelector('p')).toBeTruthy());
  return view.container;
}

describe('DocxView', () => {
  it('marks the quote after removing scripts and event handlers', async () => {
    renders(`<p>${QUOTE}</p><script>x</script><a onclick="x">l</a>`);
    const root = await shown(QUOTE);
    expect(root.querySelector('mark[data-quote]')?.textContent).toBe(QUOTE);
    expect(root.querySelector('script')).toBeNull();
    expect(root.querySelector('[onclick]')).toBeNull();
  });

  it('shows the file from the top with no mark when there is no quote', async () => {
    renders(`<p>${QUOTE}</p>`);
    const root = await shown();
    expect(root.querySelector('mark')).toBeNull();
    expect(root.textContent).toContain(QUOTE);
  });

  it('renders off-screen with comments and embedded HTML chunks off', async () => {
    renders(`<p>${QUOTE}</p>`);
    await shown(QUOTE);
    expect(docx.connectedAtRender).toEqual([false]);
    const [blob, , styleContainer, options] = docx.renderAsync.mock.calls[0] ?? [];
    expect(blob).toBe(BLOB);
    expect(styleContainer).toBeUndefined();
    expect(options).toMatchObject({
      ignoreLastRenderedPageBreak: true,
      renderComments: false,
      renderAltChunks: false,
    });
  });

  it('removes embedded frames, plugins, stylesheet links and javascript URLs', async () => {
    renders(
      '<p>Text</p><iframe srcdoc="x"></iframe><object data="x"></object><embed src="x">' +
        '<link rel="stylesheet" href="https://evil.test/a.css">' +
        '<img id="js" src="javascript:alert(1)">',
    );
    const root = await shown();
    for (const tag of ['iframe', 'object', 'embed', 'link']) {
      expect(root.querySelector(tag)).toBeNull();
    }
    expect(root.querySelector('#js')?.hasAttribute('src')).toBe(false);
  });

  it('keeps embedded images but loads nothing from elsewhere', async () => {
    renders(
      '<p>Text</p><img id="blob" src="blob:http://localhost/1"><img id="data" src="data:image/png;base64,AA">' +
        '<img id="remote" src="https://evil.test/pixel.png" srcset="https://evil.test/2.png 2x">' +
        '<svg><image id="svg" href="http://evil.test/i.png"></image><rect id="fill" fill="url(https://evil.test/p.svg#p)"></rect></svg>',
    );
    const root = await shown();
    expect(root.querySelector('#blob')?.getAttribute('src')).toBe('blob:http://localhost/1');
    expect(root.querySelector('#data')?.getAttribute('src')).toBe('data:image/png;base64,AA');
    expect(root.querySelector('#remote')?.hasAttribute('src')).toBe(false);
    expect(root.querySelector('#remote')?.hasAttribute('srcset')).toBe(false);
    expect(root.querySelector('#svg')?.hasAttribute('href')).toBe(false);
    expect(root.querySelector('#fill')?.hasAttribute('fill')).toBe(false);
  });

  it('turns links into text that opens nothing', async () => {
    renders('<p><a href="https://evil.test" target="_blank">Read more</a></p>');
    const root = await shown();
    const link = root.querySelector('a');
    expect(link?.textContent).toBe('Read more');
    expect(link?.hasAttribute('href')).toBe(false);
    expect(link?.hasAttribute('target')).toBe(false);
  });

  it('drops remote URLs from styles and keeps the rest of the styling', async () => {
    renders(
      '<style>.docx p { color: red; background-image: url(https://evil.test/bg.png) }' +
        '@import url(https://evil.test/x.css);' +
        '.docx { --bullet: url(data:image/png;base64,AA) }</style>' +
        '<p id="p" style="color: blue; background-image: url(&quot;https://evil.test/b.png&quot;)">Text</p>',
    );
    const root = await shown();
    const css = root.querySelector('style')?.textContent ?? '';
    expect(css).toContain('color: red');
    expect(css).toContain('data:image/png;base64,AA');
    expect(css).not.toContain('evil.test');
    const style = root.querySelector('#p')?.getAttribute('style') ?? '';
    expect(style).toContain('color: blue');
    expect(style).not.toContain('evil.test');
  });

  it('says the file could not be loaded when rendering fails', async () => {
    docx.renderAsync.mockRejectedValue(new Error('not a docx'));
    render(<DocxView blob={BLOB} quote={QUOTE} />);
    expect(await screen.findByText('Could not load this file.')).toBeTruthy();
  });
});

describe('Viewer with a DOCX file', () => {
  const DOC_ID = '22222222-2222-4222-8222-000000000001';
  const VID = '33333333-3333-4333-8333-000000000001';
  const DOC_PATH = `/api/documents/${DOC_ID}`;
  const reply: AskResponse = {
    answer: 'Twenty-five days.',
    refused: false,
    citations: [
      {
        documentId: DOC_ID,
        documentTitle: 'Leave policy',
        versionId: VID,
        versionNo: 1,
        page: 3,
        quote: QUOTE,
      },
    ],
  };

  it('opens a citation with the quote marked and no page numbers', async () => {
    renders(`<p>${QUOTE} of leave.</p>`);
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    stubApi({
      'GET /api/auth/me': () => json(me),
      'GET /api/health': () => json({ db: 'up', models: 'up', provider: 'qwen-local' }),
      'GET /api/documents': () => json([]),
      'POST /api/ask': () => json(reply),
      [`GET ${DOC_PATH}`]: () =>
        json(
          detail('Leave policy', [version({ id: VID, filename: 'leave.docx', mime })], {
            id: DOC_ID,
          }),
        ),
      [`GET ${DOC_PATH}/versions/${VID}/file`]: () => new Response('docx bytes'),
    });
    render(
      <AppShell>
        <AskPage />
      </AppShell>,
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'Ask a question' }), 'Leave?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await userEvent.click(await screen.findByRole('button', { name: /^Source 1/ }));
    const panel = await screen.findByRole('complementary', { name: 'Viewer' });
    await waitFor(() => expect(panel.querySelector('mark[data-quote]')?.textContent).toBe(QUOTE));
    expect(within(panel).getByText('leave.docx')).toBeTruthy();
    expect(within(panel).queryByText(/page \d+ of/)).toBeNull();
  });
});
