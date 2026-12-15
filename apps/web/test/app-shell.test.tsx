// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listDocuments } from '../app/api';
import { AppShell } from '../app/app-shell';
import { HEADER_BAR, PageLayout } from '../app/ui/page-layout';
import { useSession } from '../app/session';
import { apiError, json, me, stubApi } from './fake-api';

const navigation = vi.hoisted(() => ({ pathname: '/documents' }));
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }));

const healthy = { db: 'up', models: 'up', provider: 'qwen-local' };

beforeEach(() => {
  navigation.pathname = '/documents';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function signedOut(routes: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /api/auth/me': () => apiError(401, 'unauthorized'),
    'GET /api/health': () => json(healthy),
    ...routes,
  });
}

function signedIn(routes: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /api/auth/me': () => json(me),
    'GET /api/health': () => json(healthy),
    'GET /api/documents': () => json([]),
    ...routes,
  });
}

function ListsDocuments() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    listDocuments()
      .then((docs) => setCount(docs.length))
      .catch(() => undefined);
  }, []);
  return <p>{count === null ? 'Listing…' : `${count} documents`}</p>;
}

describe('AppShell while checking the session', () => {
  it('shows Loading… until /api/auth/me answers', async () => {
    signedIn();
    render(<AppShell>page</AppShell>);
    expect(screen.getByText('Loading…')).toBeTruthy();
    await screen.findByText('page');
  });

  it('says so when the session check fails', async () => {
    signedOut({ 'GET /api/auth/me': () => apiError(500, 'internal') });
    render(<AppShell>page</AppShell>);
    expect(await screen.findByText('Could not check whether you are signed in.')).toBeTruthy();
    expect(screen.queryByText('page')).toBeNull();
  });
});

describe('AppShell signed out', () => {
  it('shows only a Sign in with GitHub link, without the sidebar or the page', async () => {
    const api = signedOut();
    render(<AppShell>page</AppShell>);
    const link = await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(link.getAttribute('href')).toBe('/api/auth/github');
    expect(screen.queryByRole('link', { name: 'Documents' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(screen.queryByText('page')).toBeNull();
    expect(api.calls('GET /api/documents')).toBe(0);
  });

  it('says so when the GitHub sign-in failed', async () => {
    window.history.replaceState(null, '', '/documents?signin=failed');
    signedOut();
    render(<AppShell>page</AppShell>);
    expect(await screen.findByText('Sign-in with GitHub failed. Please try again.')).toBeTruthy();
  });

  it('does not show the failure message on a normal visit', async () => {
    signedOut();
    render(<AppShell>page</AppShell>);
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(screen.queryByText(/sign-in with GitHub failed/i)).toBeNull();
  });
});

describe('AppShell signed in', () => {
  it('shows Sign out as a full-width red button', async () => {
    signedIn();
    render(<AppShell>page</AppShell>);
    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    expect(signOut.className).toContain('w-full');
    expect(signOut.className).toContain('bg-danger');
  });

  it('gives the logo bar and the page header one height, so their lines meet', async () => {
    signedIn();
    render(
      <AppShell>
        <PageLayout title="Documents" subtitle="Your files.">
          body
        </PageLayout>
      </AppShell>,
    );
    const logo = (await screen.findByText('AskMyDoc')).closest('div');
    const header = screen.getByRole('heading', { name: 'Documents' }).closest('header');
    expect(logo?.className).toContain(HEADER_BAR);
    expect(logo?.className).toContain('border-b');
    // Same size as the page title, and both bars align to the top, so the two lines share a baseline.
    expect(screen.getByText('AskMyDoc').className).toContain('text-title');
    expect(header?.querySelector('h1')?.className).toContain('text-title');
    expect(HEADER_BAR).toMatch(/\bitems-start\b/);
    expect(header?.className).toContain(HEADER_BAR);
    expect(screen.getByText('Your files.')).toBeTruthy();
  });

  it('shows the sidebar links, the login and the page', async () => {
    signedIn();
    render(<AppShell>page</AppShell>);
    expect(await screen.findByText('octocat')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Documents' }).getAttribute('href')).toBe('/documents');
    expect(screen.getByRole('link', { name: 'Ask' }).getAttribute('href')).toBe('/ask');
    expect(screen.getByRole('link', { name: "What's coming" }).getAttribute('href')).toBe(
      '/coming',
    );
    expect(screen.getByText('page')).toBeTruthy();
  });

  it('marks the link of the current page', async () => {
    navigation.pathname = '/ask';
    signedIn();
    render(<AppShell>page</AppShell>);
    const ask = await screen.findByRole('link', { name: 'Ask' });
    expect(ask.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Documents' }).getAttribute('aria-current')).toBeNull();
  });

  it('keeps Documents current on a document page', async () => {
    navigation.pathname = '/documents/22222222-2222-4222-8222-000000000001';
    signedIn();
    render(<AppShell>page</AppShell>);
    const documents = await screen.findByRole('link', { name: 'Documents' });
    expect(documents.getAttribute('aria-current')).toBe('page');
  });

  it('shows the avatar when there is one', async () => {
    signedIn({
      'GET /api/auth/me': () => json({ ...me, avatarUrl: 'https://example.test/octocat.png' }),
    });
    const { container } = render(<AppShell>page</AppShell>);
    await screen.findByText('octocat');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.test/octocat.png',
    );
  });

  it('signs out to the signed-out page', async () => {
    const api = signedIn({
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    render(<AppShell>page</AppShell>);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(screen.queryByText('page')).toBeNull();
    expect(api.calls('POST /api/auth/logout')).toBe(1);
  });

  it('stays signed in and shows the error when signing out fails', async () => {
    signedIn({ 'POST /api/auth/logout': () => apiError(500, 'internal') });
    render(<AppShell>page</AppShell>);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Something went wrong. Try again.');
    expect(screen.getByText('page')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in with GitHub' })).toBeNull();
  });

  it('treats a 401 from sign-out as signed out', async () => {
    signedIn({ 'POST /api/auth/logout': () => apiError(401, 'unauthorized') });
    render(<AppShell>page</AppShell>);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('returns to the signed-out page when any API call gets a 401 (#75)', async () => {
    signedIn({ 'GET /api/documents': () => apiError(401, 'unauthorized') });
    render(
      <AppShell>
        <ListsDocuments />
      </AppShell>,
    );
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(screen.queryByRole('link', { name: 'Documents' })).toBeNull();
  });
});

describe('useSession', () => {
  function Watcher({ onSignedOut }: { onSignedOut: () => void }) {
    const session = useSession();
    useEffect(() => session.onSignedOut(onSignedOut), [session, onSignedOut]);
    return (
      <>
        <p>watching</p>
        <ListsDocuments />
        <ListsDocuments />
      </>
    );
  }

  it('tells listeners once when several requests get a 401 together', async () => {
    signedIn({ 'GET /api/documents': () => apiError(401, 'unauthorized') });
    const onSignedOut = vi.fn();
    render(
      <AppShell>
        <Watcher onSignedOut={onSignedOut} />
      </AppShell>,
    );
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('tells listeners on sign-out', async () => {
    signedIn({
      'GET /api/documents': () => json([]),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    const onSignedOut = vi.fn();
    render(
      <AppShell>
        <Watcher onSignedOut={onSignedOut} />
      </AppShell>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
});

describe('service status line', () => {
  it('is hidden while everything is up', async () => {
    const api = signedIn();
    render(<AppShell>page</AppShell>);
    await screen.findByText('octocat');
    await vi.waitFor(() => expect(api.calls('GET /api/health')).toBe(1));
    expect(screen.queryByText(/not reachable/i)).toBeNull();
  });

  it('names the part that is down', async () => {
    signedIn({ 'GET /api/health': () => json({ ...healthy, models: 'down' }) });
    render(<AppShell>page</AppShell>);
    expect((await screen.findByText(/not reachable/i)).textContent).toBe(
      'Not reachable: models (qwen-local).',
    );
  });

  it('says so when the API itself is unreachable', async () => {
    signedIn({ 'GET /api/health': () => new Response('Bad gateway', { status: 502 }) });
    render(<AppShell>page</AppShell>);
    expect((await screen.findByText(/not reachable/i)).textContent).toBe('Not reachable: the API.');
  });
});
