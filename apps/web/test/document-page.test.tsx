// @vitest-environment jsdom
import type { DocumentDetail, VersionSummary } from '@askmydoc/shared';
import { act, cleanup, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ToastProvider } from '../app/ui/toast';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FilesTable } from '../app/documents/[id]/files-table';
import DocumentPage from '../app/documents/[id]/page';
import { TABLE_HEAD } from '../app/ui/clickable-row';
import { formatSize, formatWhen } from '../app/format';
import { polyfillDialog } from './dialog';
import { apiError, detail, json, stubApi, version } from './fake-api';

// Action results are reported as toasts, which need their provider.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ToastProvider });

// The page is rendered without the signed-in shell; viewer.test.tsx covers opening a file.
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

const ID = '22222222-2222-4222-8222-000000000042';
const PATH = `/api/documents/${ID}`;

const active = version({
  id: '33333333-3333-4333-8333-000000000001',
  versionNo: 3,
  filename: 'leave-2026.pdf',
  sizeBytes: 2048,
  isActive: true,
  createdAt: '2026-11-03T09:30:00.000Z',
});
const older = version({
  id: '33333333-3333-4333-8333-000000000002',
  versionNo: 2,
  filename: 'leave.txt',
  sizeBytes: 300,
  isActive: false,
  createdAt: '2026-11-02T09:30:00.000Z',
});
const processing = version({
  id: '33333333-3333-4333-8333-000000000003',
  versionNo: 4,
  filename: 'leave-draft.docx',
  status: 'processing',
  isActive: false,
});
const failed = version({
  id: '33333333-3333-4333-8333-000000000004',
  versionNo: 1,
  filename: 'scan.pdf',
  status: 'failed',
  error: 'document is empty',
  isActive: false,
});

function leave(
  versions: VersionSummary[] = [active, older],
  title = 'Leave policy',
): DocumentDetail {
  return detail(title, versions, { id: ID });
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense>
        <DocumentPage params={Promise.resolve({ id: ID })} />
      </Suspense>,
    );
  });
}

function rowOf(filename: string): HTMLElement {
  return screen.getByRole('button', { name: filename }).closest('tr') as HTMLElement;
}

async function openMenu(filename: string) {
  await userEvent.click(screen.getByRole('button', { name: `Actions for ${filename}` }));
}

describe('Document page', () => {
  it('shows a back arrow to Documents and no rename on the document page', async () => {
    stubApi({ [`GET ${PATH}`]: () => json(leave()) });
    await renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Leave policy' });
    const back = screen.getByRole('link', { name: 'Back to documents' });
    expect(back.getAttribute('href')).toBe('/documents');
    expect(back.querySelector('svg')).toBeTruthy();
    expect(back.textContent).not.toContain('←');
    // On the title row, so it centres on the title like the upload button does.
    expect(back.parentElement).toBe(screen.getByRole('heading', { level: 1 }).parentElement);
    // The subtitle and the upload hint share one row, so they sit on one line.
    const subtitle = screen.getByText('Answers come from the active file');
    expect(subtitle.parentElement?.contains(screen.getByText(/up to 20 MB/))).toBe(true);
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
    expect(screen.getByText('PDF, Word, text or Markdown · up to 20 MB')).toBeTruthy();
    expect(screen.getByRole('table').closest('[class*="max-w-"]')).toBeNull();
  });

  it('shows the title, the active-file line and each file in API order', async () => {
    stubApi({ [`GET ${PATH}`]: () => json(leave([active, older, processing, failed])) });
    await renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Leave policy' })).toBeTruthy();
    expect(screen.getByText('Answers come from the active file')).toBeTruthy();
    expect(screen.getAllByRole('rowgroup')[0]?.className).toContain(TABLE_HEAD);
    expect(screen.getByRole('table').className).not.toMatch(/\bmt-/);
    expect(screen.getByRole('table').className).toMatch(/\bborder\b/);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'File',
      'Size',
      'Uploaded',
      'Status',
      'Actions',
    ]);
    const rows = screen.getAllByRole('row').slice(1);
    // The status cell holds a pill beside a taller menu button; middle keeps the row on one line.
    expect(rows.every((r) => r.className.includes('align-middle'))).toBe(true);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
      'leave-2026.pdf',
      'leave.txt',
      'leave-draft.docx',
      'scan.pdf',
    ]);
    const cells = within(rowOf('leave-2026.pdf'))
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(cells.slice(1, 3)).toEqual([formatSize(2048), formatWhen('2026-11-03T09:30:00.000Z')]);
    expect(document.body.textContent).not.toMatch(/\bv\d+\b|version \d/i);
  });

  it('labels files Active, Inactive, Processing… and Failed with a friendly reason', async () => {
    stubApi({ [`GET ${PATH}`]: () => json(leave([active, older, processing, failed])) });
    await renderPage();
    await screen.findByRole('button', { name: 'leave-2026.pdf' });

    expect(within(rowOf('leave-2026.pdf')).getByText('Active')).toBeTruthy();
    expect(within(rowOf('leave.txt')).getByText('Inactive')).toBeTruthy();
    expect(within(rowOf('leave-draft.docx')).getByText('Processing…')).toBeTruthy();
    const failedRow = rowOf('scan.pdf');
    expect(within(failedRow).getByText('Failed').className).toContain('text-refuse');
    expect(within(failedRow).getByText('No text was found in this file.')).toBeTruthy();
    expect(failedRow.textContent).not.toContain('document is empty');
  });

  it('never shows a raw error it has no words for', async () => {
    const odd = { ...failed, error: 'ECONNRESET at parser' };
    stubApi({ [`GET ${PATH}`]: () => json(leave([active, odd])) });
    await renderPage();
    await screen.findByRole('button', { name: 'scan.pdf' });
    expect(within(rowOf('scan.pdf')).getByText('This file could not be processed.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('ECONNRESET');
  });

  it('offers only a disabled Delete with a hint on the active file', async () => {
    const api = stubApi({ [`GET ${PATH}`]: () => json(leave()) });
    await renderPage();
    await screen.findByRole('button', { name: 'leave-2026.pdf' });

    await openMenu('leave-2026.pdf');
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(items[0]?.textContent).toBe("DeleteThe active file can't be deleted");
    await userEvent.click(items[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls(`DELETE ${PATH}/versions/${active.id}`)).toBe(0);
  });

  it('disables the menu of a processing file and offers only Delete on a failed one', async () => {
    stubApi({ [`GET ${PATH}`]: () => json(leave([active, processing, failed])) });
    await renderPage();
    await screen.findByRole('button', { name: 'leave-2026.pdf' });

    const trigger = screen.getByRole('button', { name: 'Actions for leave-draft.docx' });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    await openMenu('scan.pdf');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Delete']);
    expect(items[0]?.className).toContain('text-danger');
  });

  it('marks an inactive file active with one request when clicked twice', async () => {
    let current = leave();
    const api = stubApi({
      [`GET ${PATH}`]: () => json(current),
      [`POST ${PATH}/versions/${older.id}/activate`]: () => {
        current = leave([
          { ...older, isActive: true },
          { ...active, isActive: false },
        ]);
        return json(current);
      },
    });
    await renderPage();
    await screen.findByRole('button', { name: 'leave.txt' });

    await openMenu('leave.txt');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Mark active', 'Delete']);
    expect(items[1]?.className).toContain('text-danger');
    await userEvent.dblClick(screen.getByRole('menuitem', { name: 'Mark active' }));
    await waitFor(() => expect(within(rowOf('leave.txt')).getByText('Active')).toBeTruthy());
    expect(api.calls(`POST ${PATH}/versions/${older.id}/activate`)).toBe(1);
  });

  it('sends no second Mark active while the first is still in flight', async () => {
    let finish: (reply: Response) => void = () => undefined;
    const api = stubApi({
      [`GET ${PATH}`]: () => json(leave()),
      [`POST ${PATH}/versions/${older.id}/activate`]: () =>
        new Promise<Response>((resolve) => (finish = resolve)),
    });
    await renderPage();
    await screen.findByRole('button', { name: 'leave.txt' });

    for (let i = 0; i < 2; i++) {
      await openMenu('leave.txt');
      await userEvent.click(screen.getByRole('menuitem', { name: 'Mark active' }));
    }
    expect(api.calls(`POST ${PATH}/versions/${older.id}/activate`)).toBe(1);
    await act(async () => finish(json(leave())));
  });

  it('confirms before deleting a file, and sends one request when clicked twice', async () => {
    let current = leave();
    const api = stubApi({
      [`GET ${PATH}`]: () => json(current),
      [`DELETE ${PATH}/versions/${older.id}`]: () => {
        current = leave([active]);
        return new Response(null, { status: 204 });
      },
    });
    await renderPage();
    await screen.findByRole('button', { name: 'leave.txt' });

    await openMenu('leave.txt');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain("Delete leave.txt? This can't be undone.");
    expect(within(dialog).getByText('leave.txt').tagName).toBe('EM');

    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'leave.txt' })).toBeNull());
    expect(api.calls(`DELETE ${PATH}/versions/${older.id}`)).toBe(1);
  });

  it('closes the viewer when the deleted file is the one open in it', async () => {
    const third = { ...older, id: '33333333-3333-4333-8333-000000000005', filename: 'old.txt' };
    let current = leave([active, older, third]);
    const removeOnly = (id: string) => () => {
      current = leave(current.versions.filter((v) => v.id !== id));
      return new Response(null, { status: 204 });
    };
    stubApi({
      [`GET ${PATH}`]: () => json(current),
      [`DELETE ${PATH}/versions/${older.id}`]: removeOnly(older.id),
      [`DELETE ${PATH}/versions/${third.id}`]: removeOnly(third.id),
    });
    viewer.target = { documentId: ID, versionId: older.id };
    await renderPage();
    await screen.findByRole('button', { name: 'leave.txt' });

    const remove = async (filename: string) => {
      await openMenu(filename);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }),
      );
      await waitFor(() => expect(screen.queryByRole('button', { name: filename })).toBeNull());
    };
    await remove('old.txt');
    expect(viewer.close).not.toHaveBeenCalled();
    await remove('leave.txt');
    expect(viewer.close).toHaveBeenCalledOnce();
  });

  it('shows a friendly error when an action fails', async () => {
    stubApi({
      [`GET ${PATH}`]: () => json(leave()),
      [`POST ${PATH}/versions/${older.id}/activate`]: () => apiError(409, 'conflict'),
    });
    await renderPage();
    await screen.findByRole('button', { name: 'leave.txt' });
    await openMenu('leave.txt');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Mark active' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That can't be done right now. Refresh and try again.",
    );
  });

  it('uploads a new version of this document', async () => {
    let current = leave();
    let uploaded: FormDataEntryValue | null = null;
    const api = stubApi({
      [`GET ${PATH}`]: () => json(current),
      [`POST ${PATH}/versions`]: (init) => {
        uploaded = (init?.body as FormData).get('file');
        current = leave([active, older, { ...processing, filename: 'leave-2027.pdf' }]);
        return json(current);
      },
    });
    await renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Upload new version' }));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File(['x'], 'leave-2027.pdf', { type: 'application/pdf' }));

    expect(await screen.findByRole('button', { name: 'leave-2027.pdf' })).toBeTruthy();
    expect(api.calls(`POST ${PATH}/versions`)).toBe(1);
    expect((uploaded as unknown as File).name).toBe('leave-2027.pdf');
  });

  it('says the document does not exist on a 404', async () => {
    stubApi({ [`GET ${PATH}`]: () => apiError(404, 'not_found') });
    await renderPage();
    expect(await screen.findByText("This document doesn't exist")).toBeTruthy();
    expect(screen.getByRole('link', { name: /documents/i }).getAttribute('href')).toBe(
      '/documents',
    );
  });

  it('says the document could not be loaded on other errors', async () => {
    stubApi({ [`GET ${PATH}`]: () => apiError(500, 'internal') });
    await renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load this document.');
  });
});

describe('FilesTable', () => {
  it('opens a file by its version id when the filename is clicked', async () => {
    const onOpenFile = vi.fn();
    render(
      <FilesTable
        documentId={ID}
        versions={[active, older]}
        refresh={async () => undefined}
        onOpenFile={onOpenFile}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'leave.txt' }));
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(older.id);
  });

  it('opens a file from anywhere on its row, but not from its menu, with no underline', async () => {
    const onOpenFile = vi.fn();
    render(
      <FilesTable
        documentId={ID}
        versions={[active, older]}
        refresh={async () => undefined}
        onOpenFile={onOpenFile}
      />,
    );
    const row = rowOf('leave.txt');
    expect(row.className).toContain('cursor-pointer');
    expect(screen.getByRole('button', { name: 'leave.txt' }).className).not.toContain('underline');
    await userEvent.click(within(row).getByText(formatSize(300)));
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(older.id);
    await userEvent.click(within(row).getByRole('button', { name: 'Actions for leave.txt' }));
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });
});
