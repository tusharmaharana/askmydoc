// @vitest-environment jsdom
import type { DocumentDetail, VersionSummary } from '@askmydoc/shared';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDocument } from '../app/use-document';
import { apiError, detail, json, stubApi, version } from './fake-api';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
function leave(
  versions: VersionSummary[] = [active, older],
  title = 'Leave policy',
): DocumentDetail {
  return detail(title, versions, { id: ID });
}

describe('useDocument', () => {
  async function flush() {
    await act(() => vi.advanceTimersByTimeAsync(0));
  }

  it('polls every 2 s while a version is processing, then stops', async () => {
    const replies = [
      leave([active, { ...processing, status: 'pending' }]),
      leave([active, processing]),
      leave([active, { ...processing, status: 'ready' }]),
    ];
    const api = stubApi({ [`GET ${PATH}`]: () => json(replies.shift() ?? leave()) });
    const { result } = renderHook(() => useDocument(ID));
    await flush();
    expect(api.calls(`GET ${PATH}`)).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(api.calls(`GET ${PATH}`)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.calls(`GET ${PATH}`)).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.calls(`GET ${PATH}`)).toBe(3);
    expect(result.current.document?.versions.map((v) => v.status)).toEqual(['ready', 'ready']);

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.calls(`GET ${PATH}`)).toBe(3);
  });

  it('keeps a newer reply when an older request resolves after it', async () => {
    let resolveOlder: (reply: Response) => void = () => undefined;
    const olderReply = new Promise<Response>((resolve) => (resolveOlder = resolve));
    const replies = [() => olderReply, () => json(leave(undefined, 'Newer'))];
    stubApi({ [`GET ${PATH}`]: () => replies.shift()!() });
    const { result } = renderHook(() => useDocument(ID));
    await act(() => result.current.refresh());
    expect(result.current.document?.title).toBe('Newer');

    resolveOlder(json(leave([processing], 'Older')));
    await flush();
    expect(result.current.document?.title).toBe('Newer');
  });

  it('reports a 404 as missing, not failed', async () => {
    stubApi({ [`GET ${PATH}`]: () => apiError(404, 'not_found') });
    const { result } = renderHook(() => useDocument(ID));
    await flush();
    expect(result.current.missing).toBe(true);
    expect(result.current.failed).toBe(false);
    expect(result.current.document).toBeNull();
  });
});
