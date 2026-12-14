// @vitest-environment jsdom
import type { ErrorCode } from '@askmydoc/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../app/workspace';
import { answer, apiError, detail, doc, json, me, stubApi } from './fake-api';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function signedIn(routes: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /api/auth/me': () => json(me),
    'GET /api/documents': () => json([]),
    ...routes,
  });
}

const txt = () => new File(['Clean the chain.'], 'notes.txt', { type: 'text/plain' });

describe('Workspace signed out', () => {
  it('shows only a Sign in with GitHub link', async () => {
    const api = stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    render(<Workspace />);
    const link = await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(link.getAttribute('href')).toBe('/api/auth/github');
    expect(screen.queryByLabelText(/upload/i)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(api.calls('GET /api/documents')).toBe(0);
  });

  it('says so when the GitHub sign-in failed', async () => {
    window.history.replaceState(null, '', '/?signin=failed');
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    render(<Workspace />);
    expect(await screen.findByText(/sign-in with GitHub failed/i)).toBeTruthy();
  });

  it('does not show the failure message on a normal visit', async () => {
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    render(<Workspace />);
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(screen.queryByText(/sign-in with GitHub failed/i)).toBeNull();
  });
});

describe('Workspace signed in', () => {
  it('shows the login and signs out', async () => {
    const api = signedIn({ 'POST /api/auth/logout': () => new Response(null, { status: 204 }) });
    render(<Workspace />);
    expect(await screen.findByText('@octocat')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(api.calls('POST /api/auth/logout')).toBe(1);
  });

  it('shows statuses and polls until every document is ready', async () => {
    vi.useFakeTimers();
    const replies = [
      [doc('bike-maintenance.txt', 'ready'), doc('notes.txt', 'processing')],
      [doc('bike-maintenance.txt', 'ready'), doc('notes.txt', 'ready')],
    ];
    const api = signedIn({ 'GET /api/documents': () => json(replies.shift() ?? []) });
    render(<Workspace />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const row = screen.getByText('notes.txt').closest('li') as HTMLElement;
    expect(within(row).getByText('processing…')).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(within(row).getByText('ready')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.calls('GET /api/documents')).toBe(2);
  });

  it('uploads a .txt file and refreshes the list', async () => {
    const replies = [[], [doc('notes.txt', 'ready')]];
    const api = signedIn({
      'GET /api/documents': () => json(replies.shift() ?? []),
      'POST /api/documents': () => json(detail('notes.txt'), 201),
    });
    render(<Workspace />);
    await userEvent.upload(await screen.findByLabelText('Upload a .txt file'), txt());
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('notes.txt')).toBeTruthy();
    expect(api.calls('POST /api/documents')).toBe(1);
  });

  it.each<[number, ErrorCode, RegExp]>([
    [413, 'payload_too_large', /too large/],
    [415, 'unsupported_type', /Upload a PDF, Word/],
    [503, 'queue_unavailable', /could not be queued/],
  ])('shows an upload %i inline', async (status, code, text) => {
    signedIn({ 'POST /api/documents': () => apiError(status, code) });
    render(<Workspace />);
    await userEvent.upload(await screen.findByLabelText('Upload a .txt file'), txt());
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(screen.queryByText(`server text for ${code}`)).toBeNull();
  });

  async function ask(question: string) {
    await userEvent.type(await screen.findByLabelText('Ask a question'), question);
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
  }

  it('shows the answer with its source', async () => {
    signedIn({ 'POST /api/ask': () => json(answer) });
    render(<Workspace />);
    await ask('How often should I oil the chain?');
    expect(await screen.findByText('Lubricate the chain every 300 km.')).toBeTruthy();
    expect(
      screen.getByText(
        'Source: bike-maintenance.txt, page 1 — “Clean and lubricate the chain every 300 km.”',
      ),
    ).toBeTruthy();
  });

  it('shows a refusal as a plain message', async () => {
    signedIn({
      'POST /api/ask': () =>
        json({ answer: '', citations: [], refused: true, reason: 'no_evidence' }),
    });
    render(<Workspace />);
    await ask('What is the capital of Peru?');
    expect(
      await screen.findByText(/couldn't find an answer to that in your documents/),
    ).toBeTruthy();
    expect(screen.queryByText(/^Source:/)).toBeNull();
  });

  it('shows models_unavailable inline', async () => {
    signedIn({ 'POST /api/ask': () => apiError(503, 'models_unavailable') });
    render(<Workspace />);
    await ask('Anything?');
    expect((await screen.findByRole('alert')).textContent).toMatch(/model is not reachable/);
  });
});
