// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDocuments } from '../app/use-documents';
import { doc, json, stubApi } from './fake-api';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

describe('useDocuments', () => {
  it('polls every 2 s while a document is pending or processing, then stops', async () => {
    const replies = [
      [doc('a.txt', 'pending'), doc('bb.txt', 'ready')],
      [doc('a.txt', 'processing'), doc('bb.txt', 'ready')],
      [doc('a.txt', 'ready'), doc('bb.txt', 'ready')],
    ];
    const api = stubApi({ 'GET /api/documents': () => json(replies.shift() ?? []) });
    const { result } = renderHook(() => useDocuments());
    await flush();
    expect(api.calls('GET /api/documents')).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(api.calls('GET /api/documents')).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.calls('GET /api/documents')).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.calls('GET /api/documents')).toBe(3);
    expect(result.current.documents?.map((d) => d.latestStatus)).toEqual(['ready', 'ready']);

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.calls('GET /api/documents')).toBe(3);
  });

  it('does not poll when nothing is in progress', async () => {
    const api = stubApi({ 'GET /api/documents': () => json([doc('a.txt', 'failed')]) });
    renderHook(() => useDocuments());
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.calls('GET /api/documents')).toBe(1);
  });

  it('starts polling after a refresh finds a new upload in progress', async () => {
    const replies = [[], [doc('a.txt', 'pending')], [doc('a.txt', 'ready')]];
    const api = stubApi({ 'GET /api/documents': () => json(replies.shift() ?? []) });
    const { result } = renderHook(() => useDocuments());
    await flush();
    await act(() => result.current.refresh());
    expect(api.calls('GET /api/documents')).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.calls('GET /api/documents')).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.calls('GET /api/documents')).toBe(3);
  });

  it('keeps a newer reply when an older request resolves after it', async () => {
    let resolveOlder: (reply: Response) => void = () => undefined;
    const older = new Promise<Response>((resolve) => (resolveOlder = resolve));
    const replies = [() => older, () => json([doc('newer.txt', 'ready')])];
    stubApi({ 'GET /api/documents': () => replies.shift()!() });
    const { result } = renderHook(() => useDocuments());
    await act(() => result.current.refresh());
    expect(result.current.documents?.map((d) => d.title)).toEqual(['newer.txt']);

    resolveOlder(json([doc('older.txt', 'processing')]));
    await flush();
    expect(result.current.documents?.map((d) => d.title)).toEqual(['newer.txt']);
  });

  it('keeps polling through a failed request and stops on unmount', async () => {
    const replies = [json([doc('a.txt', 'processing')]), new Response('', { status: 502 })];
    const api = stubApi({
      'GET /api/documents': () => replies.shift() ?? json([doc('a.txt', 'processing')]),
    });
    const { result, unmount } = renderHook(() => useDocuments());
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.failed).toBe(true);
    expect(result.current.documents).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(api.calls('GET /api/documents')).toBe(3);
    expect(result.current.failed).toBe(false);

    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.calls('GET /api/documents')).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});
