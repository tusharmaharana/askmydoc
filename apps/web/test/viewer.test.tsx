// @vitest-environment jsdom
import type { AskResponse } from '@askmydoc/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../app/app-shell';
import AskPage from '../app/ask/page';
import DocumentPage from '../app/documents/[id]/page';
import DocumentsPage from '../app/documents/page';
import { formatWhen } from '../app/format';
import { HEADER_BAR } from '../app/ui/page-layout';
import { polyfillDialog } from './dialog';
import { apiError, detail, json, me, stubApi, version } from './fake-api';

vi.mock('next/navigation', () => ({ usePathname: () => '/ask' }));

beforeAll(polyfillDialog);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOC_ID = '22222222-2222-4222-8222-000000000001';
const VID = '33333333-3333-4333-8333-000000000001';
const DOC_PATH = `/api/documents/${DOC_ID}`;
const FILE_PATH = `${DOC_PATH}/versions/${VID}/file`;
const QUOTE = 'Clean and lubricate the chain every 300 km.';
const UPLOADED = '2026-11-03T09:30:00.000Z';

const reply: AskResponse = {
  answer: 'Lubricate the chain every 300 km.',
  refused: false,
  citations: [
    {
      documentId: DOC_ID,
      documentTitle: 'Bike care',
      versionId: VID,
      versionNo: 1,
      page: 1,
      quote: QUOTE,
    },
  ],
};

function bikeCare(filename = 'bike.txt', mime = 'text/plain') {
  return detail('Bike care', [version({ id: VID, filename, mime, createdAt: UPLOADED })], {
    id: DOC_ID,
  });
}

function file(body: string, type = 'text/plain'): Response {
  return new Response(body, { headers: { 'content-type': type } });
}

const TEXT = 'Chain care.\nClean and lubricate\nthe chain every 300 km.\nCheck the tyres.';

function signedIn(routes: Parameters<typeof stubApi>[0]) {
  return stubApi({
    'GET /api/auth/me': () => json(me),
    'GET /api/health': () => json({ db: 'up', models: 'up', provider: 'qwen-local' }),
    'GET /api/documents': () => json([]),
    'POST /api/ask': () => json(reply),
    'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    [`GET ${DOC_PATH}`]: () => json(bikeCare()),
    [`GET ${FILE_PATH}`]: () => file(TEXT),
    ...routes,
  });
}

async function citeFromAsk() {
  const view = render(
    <AppShell>
      <AskPage />
    </AppShell>,
  );
  await userEvent.type(await screen.findByRole('textbox', { name: 'Ask a question' }), 'Chain?');
  await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
  await userEvent.click(await screen.findByRole('button', { name: /^Source 1/ }));
  return view;
}

const viewer = () => screen.findByRole('complementary', { name: 'Viewer' });

describe('Viewer', () => {
  it('opens from a citation with the title, filename and upload time, quote marked', async () => {
    signedIn({});
    await citeFromAsk();
    const panel = within(await viewer());
    expect(panel.getByRole('heading', { name: 'Bike care' })).toBeTruthy();
    expect(panel.getByText('bike.txt')).toBeTruthy();
    expect(panel.getByText(`uploaded ${formatWhen(UPLOADED)}`)).toBeTruthy();
    await panel.findByText(/Chain care\./);
    const mark = (await viewer()).querySelector('mark[data-quote]');
    expect(mark?.textContent).toBe('Clean and lubricate\nthe chain every 300 km.');
  });

  it('renders Markdown without raw HTML', async () => {
    const md =
      '# Chain\n\n<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n' +
      `[a link](https://example.com) ${QUOTE}\n`;
    signedIn({
      [`GET ${DOC_PATH}`]: () => json(bikeCare('bike.md', 'text/markdown')),
      [`GET ${FILE_PATH}`]: () => file(md, 'text/markdown'),
    });
    await citeFromAsk();
    const panel = await viewer();
    await within(panel).findByRole('heading', { name: 'Chain' });
    expect(panel.querySelector('script')).toBeNull();
    expect(panel.querySelector('img')).toBeNull();
    expect(panel.querySelector('a')).toBeNull();
    expect(panel.textContent).toContain('<script>alert(1)</script>');
    expect(panel.textContent).toContain('a link');
    expect(panel.querySelector('mark[data-quote]')?.textContent).toBe(QUOTE);
    expect(within(panel).queryByText(/Couldn't mark/)).toBeNull();
  });

  it('notes when the quote could not be marked in a text file', async () => {
    signedIn({ [`GET ${FILE_PATH}`]: () => file('Chain care.\nCheck the tyres.') });
    await citeFromAsk();
    const panel = await viewer();
    await within(panel).findByText(/Chain care\./);
    expect(
      await within(panel).findByText("Couldn't mark the exact passage on this page"),
    ).toBeTruthy();
  });

  it('says a deleted file has been deleted without requesting it', async () => {
    const api = signedIn({ [`GET ${DOC_PATH}`]: () => apiError(404, 'not_found') });
    await citeFromAsk();
    expect(await within(await viewer()).findByText('This file has been deleted.')).toBeTruthy();
    expect(api.calls(`GET ${FILE_PATH}`)).toBe(0);
  });

  it('says a version missing from the document has been deleted', async () => {
    const api = signedIn({
      [`GET ${DOC_PATH}`]: () =>
        json(detail('Bike care', [version({ id: '33333333-3333-4333-8333-000000000009' })])),
    });
    await citeFromAsk();
    expect(await within(await viewer()).findByText('This file has been deleted.')).toBeTruthy();
    expect(api.calls(`GET ${FILE_PATH}`)).toBe(0);
  });

  it('says the file has been deleted when the file route answers 404', async () => {
    signedIn({ [`GET ${FILE_PATH}`]: () => apiError(404, 'not_found') });
    await citeFromAsk();
    expect(await within(await viewer()).findByText('This file has been deleted.')).toBeTruthy();
  });

  it('gives its header the height of the page header, so their lines meet', async () => {
    signedIn({});
    await citeFromAsk();
    const close = within(await viewer()).getByRole('button', { name: 'Close viewer' });
    expect(close.closest('header')?.className).toContain(HEADER_BAR);
  });

  it('closes with the ✕ button and with Esc', async () => {
    signedIn({});
    await citeFromAsk();
    await userEvent.click(within(await viewer()).getByRole('button', { name: 'Close viewer' }));
    expect(screen.queryByRole('complementary', { name: 'Viewer' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /^Source 1/ }));
    await within(await viewer()).findByText(/Chain care\./);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Viewer' })).toBeNull();
  });

  it('stays open after navigating to Documents', async () => {
    signedIn({});
    const view = await citeFromAsk();
    await within(await viewer()).findByText(/Chain care\./);
    view.rerender(
      <AppShell>
        <DocumentsPage />
      </AppShell>,
    );
    await screen.findByRole('heading', { name: 'Documents' });
    expect(within(await viewer()).getByText(/Chain care\./)).toBeTruthy();
  });

  it('opens a file row from the top with no mark', async () => {
    signedIn({});
    await act(async () => {
      render(
        <AppShell>
          <Suspense>
            <DocumentPage params={Promise.resolve({ id: DOC_ID })} />
          </Suspense>
        </AppShell>,
      );
    });
    await userEvent.click(await screen.findByRole('button', { name: 'bike.txt' }));
    const panel = await viewer();
    await within(panel).findByText(/Chain care\./);
    expect(panel.querySelector('mark')).toBeNull();
    expect(within(panel).queryByText(/Couldn't mark/)).toBeNull();
  });

  it('closes on sign-out', async () => {
    signedIn({});
    await citeFromAsk();
    await viewer();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: /sign in/i });
    expect(screen.queryByRole('complementary', { name: 'Viewer' })).toBeNull();
  });
});
