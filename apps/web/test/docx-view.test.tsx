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

// The document is shown inside a shadow root on the viewer's host element.
async function shown(quote?: string) {
  const view = render(<DocxView blob={BLOB} quote={quote} />);
  await waitFor(() => expect(host(view.container)?.shadowRoot?.querySelector('p')).toBeTruthy());
  return host(view.container)?.shadowRoot as ShadowRoot;
}

const host = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-docx-host]');

describe('DocxView', () => {
  it('marks the quote after removing scripts and event handlers', async () => {
    renders(`<p>${QUOTE}</p><script>x</script><a onclick="x">l</a>`);
    const root = await shown(QUOTE);
    expect(root.querySelector('mark[data-quote]')?.textContent).toBe(QUOTE);
    expect(root.querySelector('script')).toBeNull();
    expect(root.querySelector('[onclick]')).toBeNull();
  });

  it('notes when the quote could not be marked', async () => {
    renders(`<p>${QUOTE}</p>`);
    await shown('Part-time staff get 10 days');
    expect(await screen.findByText("Couldn't mark the exact passage on this page")).toBeTruthy();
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

  it("keeps the file's styles inside the viewer", async () => {
    renders(
      '<style>:root { --docx-accent-color: #123456 }' +
        'p { color: #000 }body { display: none }.overlay { position: fixed; inset: 0 }</style>' +
        '<p class="overlay">Text</p>',
    );
    const shadow = await shown();
    expect(document.querySelectorAll('style')).toHaveLength(0);
    const pageRules = Array.from(document.styleSheets).flatMap((s) =>
      Array.from(s.cssRules, (r) => r.cssText),
    );
    expect(pageRules.join('\n')).not.toContain('display: none');
    const css = Array.from(shadow.querySelectorAll('style'), (s) => s.textContent).join('\n');
    expect(css).toContain('display: none');
    expect(css).toContain(':host');
    expect(css).not.toContain(':root');
  });

  it("contains the host from outside its shadow root, whatever the file's CSS says", async () => {
    renders(
      '<style>:host { position: fixed; inset: 0; z-index: 99; contain: none !important;' +
        ' --tw-contain-layout: ; --tw-contain-paint: ; }</style><p>Text</p>',
    );
    const shadow = await shown();
    const viewerHost = shadow.host as HTMLElement;
    const wrapper = viewerHost.parentElement;
    expect(wrapper?.hasAttribute('data-docx-frame')).toBe(true);
    expect(wrapper?.getRootNode()).toBe(document);
    expect(wrapper?.style.contain).toBe('layout paint');
    expect(wrapper?.style.position).toBe('relative');
    expect(wrapper?.style.overflow).toBe('hidden');
    expect(shadow.querySelector('style')?.textContent).toContain('contain: none');
  });

  it('styles the marked quote with the palette marker, written in literally', async () => {
    // jsdom doesn't load globals.css, so the palette token is set here.
    document.documentElement.style.setProperty('--color-marker', '#efe45a');
    renders(`<p>${QUOTE}</p>`);
    const shadow = await shown(QUOTE);
    const css = Array.from(shadow.querySelectorAll('style'), (s) => s.textContent).join('\n');
    expect(css).toMatch(/mark\[data-quote\][^}]*#efe45a/i);
    expect(css).not.toContain('var(--color-marker)');
    document.documentElement.style.removeProperty('--color-marker');
  });

  it('marks the quote in the text, not in a stylesheet that repeats it', async () => {
    renders(`<style>p { font-family: "${QUOTE}" }</style><p>${QUOTE}</p>`);
    const shadow = await shown(QUOTE);
    const mark = shadow.querySelector('mark[data-quote]');
    expect(mark?.parentElement?.tagName).toBe('P');
    expect(shadow.querySelector('style mark')).toBeNull();
  });

  it('drops CSS-escaped URLs from SVG paint attributes', async () => {
    renders(
      '<p>Text</p><svg><rect id="escaped" fill="u\\72l(https://evil.test/f#p)" ' +
        'stroke="\\75rl(https://evil.test/s#p)"></rect>' +
        '<rect id="plain" fill="#ff0000" stroke="red" stroke-width="2"></rect></svg>',
    );
    const shadow = await shown();
    expect(shadow.querySelector('#escaped')?.hasAttribute('fill')).toBe(false);
    expect(shadow.querySelector('#escaped')?.hasAttribute('stroke')).toBe(false);
    expect(shadow.querySelector('#plain')?.getAttribute('fill')).toBe('#ff0000');
    expect(shadow.querySelector('#plain')?.getAttribute('stroke')).toBe('red');
    expect(shadow.querySelector('#plain')?.getAttribute('stroke-width')).toBe('2');
  });

  it('drops remote background attributes and makes image-map areas inert', async () => {
    renders(
      '<p>Text</p><table id="t" background="https://evil.test/bg.png"><tr><td>x</td></tr></table>' +
        '<map name="m"><area id="area" href="https://evil.test" target="_blank"></map>',
    );
    const shadow = await shown();
    expect(shadow.querySelector('#t')?.hasAttribute('background')).toBe(false);
    expect(shadow.querySelector('#area')?.hasAttribute('href')).toBe(false);
    expect(shadow.querySelector('#area')?.hasAttribute('target')).toBe(false);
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
    await waitFor(() =>
      expect(host(panel)?.shadowRoot?.querySelector('mark[data-quote]')?.textContent).toBe(QUOTE),
    );
    expect(within(panel).getByText('leave.docx')).toBeTruthy();
    expect(within(panel).queryByText(/page \d+ of/)).toBeNull();
  });
});
