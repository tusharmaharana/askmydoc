'use client';

import type { Me } from '@askmydoc/shared';
import { useEffect, useState } from 'react';
import { errorText, fetchMe, signOut } from './api';
import { AskPanel } from './ask-panel';
import { Documents } from './documents';

type Session = { kind: 'loading' } | { kind: 'error' } | { kind: 'ok'; me: Me | null };

export function Workspace() {
  const [session, setSession] = useState<Session>({ kind: 'loading' });
  const [signInFailed, setSignInFailed] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  useEffect(() => {
    // Read in an effect, not useSearchParams, so the page stays statically renderable.
    setSignInFailed(new URLSearchParams(window.location.search).get('signin') === 'failed');
    fetchMe()
      .then((me) => setSession({ kind: 'ok', me }))
      .catch(() => setSession({ kind: 'error' }));
  }, []);

  async function handleSignOut() {
    try {
      await signOut();
      setSignOutError(null);
      setSession({ kind: 'ok', me: null });
    } catch (err) {
      setSignOutError(errorText(err));
    }
  }

  const me = session.kind === 'ok' ? session.me : null;
  return (
    <>
      <header className="flex items-center justify-between border-b border-slate-200 pb-4">
        <h1 className="text-3xl font-semibold">AskMyDoc</h1>
        {me && (
          <div className="flex items-center gap-3 text-sm">
            <span>@{me.login}</span>
            <button className="rounded border px-2 py-1" onClick={() => void handleSignOut()}>
              Sign out
            </button>
          </div>
        )}
      </header>
      {signOutError && (
        <p role="alert" className="mt-2 text-rose-600">
          {signOutError}
        </p>
      )}
      {session.kind === 'loading' && <p className="mt-6 text-slate-500">Loading…</p>}
      {session.kind === 'error' && (
        <p className="mt-6 text-rose-600">Could not check whether you are signed in.</p>
      )}
      {session.kind === 'ok' && !me && (
        <div className="mt-6">
          {signInFailed && (
            <p role="alert" className="mb-3 text-rose-600">
              Sign-in with GitHub failed. Please try again.
            </p>
          )}
          <a className="text-blue-700 underline" href="/api/auth/github">
            Sign in with GitHub
          </a>
        </div>
      )}
      {me && (
        <>
          <Documents />
          <AskPanel />
        </>
      )}
    </>
  );
}
