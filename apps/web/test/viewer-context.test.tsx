// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ViewerProvider, useViewer } from '../app/viewer/viewer-context';

const navigation = vi.hoisted(() => ({ pathname: '/ask' }));
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }));

// Real sign-out unmounts the whole signed-in shell, which would hide whether the provider
// itself clears the target, so the session is replaced here to keep the provider mounted.
const session = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock('../app/session', () => ({
  useSession: () => ({
    onSignedOut: (listener: () => void) => {
      session.listeners.add(listener);
      return () => session.listeners.delete(listener);
    },
  }),
}));

afterEach(() => {
  cleanup();
  session.listeners.clear();
  navigation.pathname = '/ask';
});

function Probe() {
  const { target, open } = useViewer();
  return (
    <>
      <p>{target ? `open ${target.versionId}` : 'closed'}</p>
      <button type="button" onClick={() => open({ documentId: 'd', versionId: 'v' })}>
        Open
      </button>
    </>
  );
}

describe('ViewerProvider', () => {
  it('clears the target when the session ends, while staying mounted', () => {
    render(
      <ViewerProvider>
        <Probe />
      </ViewerProvider>,
    );
    act(() => screen.getByRole('button', { name: 'Open' }).click());
    expect(screen.getByText('open v')).toBeTruthy();
    act(() => session.listeners.forEach((listener) => listener()));
    expect(screen.getByText('closed')).toBeTruthy();
  });

  it('closes when the page changes, and stays open while it does not', () => {
    const tree = () => (
      <ViewerProvider>
        <Probe />
      </ViewerProvider>
    );
    const view = render(tree());
    act(() => screen.getByRole('button', { name: 'Open' }).click());
    view.rerender(tree());
    expect(screen.getByText('open v')).toBeTruthy();
    navigation.pathname = '/documents';
    view.rerender(tree());
    expect(screen.getByText('closed')).toBeTruthy();
  });
});
