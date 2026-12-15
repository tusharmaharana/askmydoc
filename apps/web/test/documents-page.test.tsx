// @vitest-environment jsdom
import type { DocumentSummary } from '@askmydoc/shared';
import { cleanup, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ToastProvider } from '../app/ui/toast';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import DocumentsPage from '../app/documents/page';
import { TABLE, TABLE_HEAD } from '../app/ui/table';
import { formatWhen } from '../app/format';
import { UPLOAD_ACCEPT } from '../app/upload-rules';
import { polyfillDialog } from './dialog';
import { detail, doc, json, stubApi, version } from './fake-api';

// Action results are reported as toasts, which need their provider.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ToastProvider });

// The page is rendered without the signed-in shell, so the viewer is a stub each test can aim.
const viewer = vi.hoisted(() => ({
  target: null as { documentId: string; versionId: string } | null,
  open: vi.fn(),
  close: vi.fn(),
}));
vi.mock('../app/viewer/viewer-context', () => ({ useViewer: () => viewer }));

beforeAll(polyfillDialog);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  viewer.target = null;
  viewer.close.mockClear();
});

const PDF = 'application/pdf';

function row(title: string, overrides: Partial<DocumentSummary> = {}, mime = PDF): DocumentSummary {
  return {
    ...doc(title, 'ready'),
    activeVersion: version({ filename: title, mime }),
    updatedAt: '2026-11-02T09:30:00.000Z',
    ...overrides,
  };
}

function file(name: string, type: string): File {
  return new File(['x'], name, { type });
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file input');
  return input;
}

function rowOf(title: string): HTMLElement {
  return screen.getByRole('link', { name: title }).closest('tr') as HTMLElement;
}

async function openMenu(title: string) {
  await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
}

describe('Documents page', () => {
  it('shows each document with its name, file type, last update and status', async () => {
    const leave = row('Leave policy');
    stubApi({
      'GET /api/documents': () =>
        json([
          leave,
          row('Handbook', { latestStatus: 'processing' }, 'text/markdown'),
          row('Notes', { latestStatus: 'failed' }, 'text/plain'),
          row(
            'Contract',
            {},
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ),
          row('First upload', { activeVersion: null, latestStatus: 'pending' }),
        ]),
    });
    render(<DocumentsPage />);

    await screen.findByRole('link', { name: 'Leave policy' });
    expect(screen.getAllByRole('rowgroup')[0]?.className).toContain(TABLE_HEAD);
    expect(screen.getByRole('table').className).not.toMatch(/\bmt-/);
    expect(screen.getByRole('table').className).toContain(TABLE);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Name',
      'File',
      'Last updated',
      'Status',
      'Actions',
    ]);
    expect(screen.getByRole('link', { name: 'Leave policy' }).getAttribute('href')).toBe(
      `/documents/${leave.id}`,
    );
    const cells = (title: string) =>
      within(rowOf(title))
        .getAllByRole('cell')
        .map((c) => c.textContent);
    expect(cells('Leave policy').slice(1, 3)).toEqual([
      'PDF',
      formatWhen('2026-11-02T09:30:00.000Z'),
    ]);
    expect(cells('Handbook')[1]).toBe('Markdown · processing…');
    expect(cells('Notes')[1]).toBe('Text · failed');
    expect(cells('Contract')[1]).toBe('Word');
    expect(cells('First upload')[1]).toBe('processing…');
    expect(
      screen.getByText('Only enabled documents are used to answer your questions.'),
    ).toBeTruthy();
  });

  it('shows an enabled row with Disable and Delete, a disabled one greyed with Enable', async () => {
    stubApi({
      'GET /api/documents': () =>
        json([row('Leave policy'), row('Old memo', { state: 'disabled' })]),
    });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    expect(within(rowOf('Leave policy')).getByText('Enabled')).toBeTruthy();
    // A flex <td> stops being a table cell and breaks the row's alignment.
    // Status and the menu are separate cells, and no cell is a flex box (that breaks the row).
    const [, , , statusCell, menuCell] = within(rowOf('Leave policy')).getAllByRole('cell');
    expect(within(statusCell!).queryByRole('button')).toBeNull();
    expect(
      within(menuCell!).getByRole('button', { name: 'Actions for Leave policy' }),
    ).toBeTruthy();
    expect(statusCell?.className).not.toMatch(/\bflex\b/);
    // The whole menu cell is the button: it fills the cell and the hover covers the cell.
    const trigger = within(menuCell!).getByRole('button', { name: 'Actions for Leave policy' });
    expect(menuCell?.className).toMatch(/\bp-0\b/);
    expect(trigger.className).toMatch(/\bh-full\b/);
    expect(trigger.className).toMatch(/\bw-full\b/);
    expect(trigger.className).not.toMatch(/\brounded/);
    expect(trigger.className).toMatch(/\bhover:bg-/);
    // The options open inside the same marked element, so hovering them is "on the menu" too.
    expect(trigger.closest('[data-action-menu]')).not.toBeNull();
    await userEvent.click(trigger);
    expect(screen.getByRole('menu').closest('[data-action-menu]')).toBe(
      trigger.closest('[data-action-menu]'),
    );
    await userEvent.keyboard('{Escape}');
    expect(rowOf('Leave policy').className).not.toContain('text-muted');
    await openMenu('Leave policy');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Rename', 'Disable', 'Delete']);
    expect(items[2]?.className).toContain('text-danger');
    await userEvent.keyboard('{Escape}');

    expect(within(rowOf('Old memo')).getByText('Disabled')).toBeTruthy();
    expect(rowOf('Old memo').className).toContain('text-muted');
    await openMenu('Old memo');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Rename',
      'Enable',
      'Delete',
    ]);
  });

  it('renames a document inline from its menu: Enter saves, then the list refreshes', async () => {
    const leave = row('Leave policy');
    let title = 'Leave policy';
    let patchBody: unknown;
    const api = stubApi({
      'GET /api/documents': () => json([{ ...leave, title }]),
      [`PATCH /api/documents/${leave.id}`]: (init) => {
        patchBody = JSON.parse(String(init?.body));
        title = 'Leave rules';
        return json(detail(title, undefined, { id: leave.id }));
      },
    });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
    expect(input.value).toBe('Leave policy');
    expect(document.activeElement).toBe(input);
    await userEvent.clear(input);
    await userEvent.type(input, '  Leave rules {Enter}');

    expect(await screen.findByRole('link', { name: 'Leave rules' })).toBeTruthy();
    expect(patchBody).toEqual({ title: 'Leave rules' });
    expect(api.calls(`PATCH /api/documents/${leave.id}`)).toBe(1);
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions for Leave rules' }),
    );
  });

  it('cancels a rename when clicking outside the input', async () => {
    const leave = row('Leave policy');
    const api = stubApi({ 'GET /api/documents': () => json([leave]) });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });
    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' draft');
    await userEvent.click(document.body);
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Leave policy' })).toBeTruthy();
    expect(api.calls(`PATCH /api/documents/${leave.id}`)).toBe(0);
  });

  it('cancels a rename with Esc and never sends a blank title', async () => {
    const leave = row('Leave policy');
    const api = stubApi({ 'GET /api/documents': () => json([leave]) });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' draft{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Leave policy' })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions for Leave policy' }),
    );

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Title' });
    await userEvent.clear(input);
    await userEvent.type(input, '   {Enter}');
    expect(api.calls(`PATCH /api/documents/${leave.id}`)).toBe(0);
  });

  it('puts the upload button at the end of the header and lets the table fill the page', async () => {
    stubApi({ 'GET /api/documents': () => json([row('Leave policy')]) });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });
    const header = screen.getByRole('heading', { name: 'Documents' }).closest('header')!;
    const titleRow = screen.getByRole('heading', { name: 'Documents' }).parentElement!;
    expect(titleRow.lastElementChild?.textContent).toBe('Upload');
    expect(within(titleRow).getByRole('button', { name: 'Upload' })).toBeTruthy();
    expect(header.className).not.toMatch(/max-w-/);
    expect(within(header).getByText('PDF, Word, text or Markdown · up to 20 MB')).toBeTruthy();
    expect(screen.getByRole('table').closest('[class*="max-w-"]')).toBeNull();
  });

  it('opens a document from anywhere on its row, but not from its menu, with no underline', async () => {
    stubApi({ 'GET /api/documents': () => json([row('Leave policy')]) });
    render(<DocumentsPage />);
    const link = await screen.findByRole('link', { name: 'Leave policy' });
    const follow = vi.spyOn(link, 'click').mockImplementation(() => undefined);
    expect(link.className).not.toContain('underline');
    expect(rowOf('Leave policy').className).toContain('cursor-pointer');
    await userEvent.click(within(rowOf('Leave policy')).getByText('Enabled'));
    expect(follow).toHaveBeenCalledTimes(1);
    await openMenu('Leave policy');
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it('disables a document, then refreshes the list', async () => {
    const leave = row('Leave policy');
    let state: DocumentSummary['state'] = 'active';
    let patchBody: unknown;
    const api = stubApi({
      'GET /api/documents': () => json([{ ...leave, state }]),
      [`PATCH /api/documents/${leave.id}`]: (init) => {
        patchBody = JSON.parse(String(init?.body));
        state = 'disabled';
        return json(detail('Leave policy', undefined, { id: leave.id, state }));
      },
    });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Disable' }));
    expect(patchBody).toEqual({ state: 'disabled' });
    await waitFor(() => expect(within(rowOf('Leave policy')).getByText('Disabled')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toBe('Disabled Leave policy.');
    expect(api.calls('GET /api/documents')).toBe(2);
  });

  it('asks before deleting, then deletes the document once', async () => {
    const leave = row('Leave policy');
    let deleted = false;
    const api = stubApi({
      'GET /api/documents': () => json(deleted ? [] : [leave]),
      [`DELETE /api/documents/${leave.id}`]: () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(
      "Delete Leave policy and all its files? This can't be undone.",
    );
    expect(within(dialog).getByText('Leave policy').tagName).toBe('EM');

    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Leave policy' })).toBeNull());
    expect(api.calls(`DELETE /api/documents/${leave.id}`)).toBe(1);
  });

  it('closes the viewer when the deleted document is the one open in it', async () => {
    const leave = row('Leave policy');
    const memo = row('Memo');
    let deleted: string[] = [];
    const remove = (id: string) => () => {
      deleted = [...deleted, id];
      return new Response(null, { status: 204 });
    };
    stubApi({
      'GET /api/documents': () => json([leave, memo].filter((d) => !deleted.includes(d.id))),
      [`DELETE /api/documents/${leave.id}`]: remove(leave.id),
      [`DELETE /api/documents/${memo.id}`]: remove(memo.id),
    });
    viewer.target = { documentId: leave.id, versionId: 'v-open' };
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Memo');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Memo' })).toBeNull());
    expect(viewer.close).not.toHaveBeenCalled();

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Leave policy' })).toBeNull());
    expect(viewer.close).toHaveBeenCalledOnce();
  });

  it('sends nothing when the delete is cancelled', async () => {
    const leave = row('Leave policy');
    const api = stubApi({ 'GET /api/documents': () => json([leave]) });
    render(<DocumentsPage />);
    await screen.findByRole('link', { name: 'Leave policy' });

    await openMenu('Leave policy');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls(`DELETE /api/documents/${leave.id}`)).toBe(0);
    expect(screen.getByRole('link', { name: 'Leave policy' })).toBeTruthy();
  });

  it('invites a first upload when there are no documents', async () => {
    stubApi({ 'GET /api/documents': () => json([]) });
    render(<DocumentsPage />);
    expect(await screen.findByText(/upload your first document/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('accepts every supported type and uploads a Markdown file as a new document', async () => {
    let uploaded: FormDataEntryValue | null = null;
    const api = stubApi({
      'GET /api/documents': () => json(uploaded ? [row('notes.md')] : []),
      'POST /api/documents': (init) => {
        uploaded = (init?.body as FormData).get('file');
        return json(detail('notes.md'));
      },
    });
    render(<DocumentsPage />);
    await screen.findByRole('button', { name: 'Upload' });
    expect(fileInput().accept).toBe(UPLOAD_ACCEPT);

    await userEvent.upload(fileInput(), file('notes.md', ''));
    await screen.findByRole('link', { name: 'notes.md' });
    expect(api.calls('POST /api/documents')).toBe(1);
    expect((uploaded as unknown as File).name).toBe('notes.md');
    expect(fileInput().value).toBe('');
  });
});
