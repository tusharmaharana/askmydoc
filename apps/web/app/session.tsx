'use client';

import type { Me } from '@askmydoc/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { ApiRequestError, fetchMe, onUnauthorized, signOut as requestSignOut } from './api';
import { SignIn } from './sign-in';

type Status =
  { kind: 'loading' } | { kind: 'error' } | { kind: 'signedOut' } | { kind: 'signedIn'; me: Me };

export type Session = {
  me: Me;
  /** Ends the session; rejects (staying signed in) unless the API confirms or answers 401. */
  signOut(): Promise<void>;
  /** Calls `listener` once each time the session ends, by sign-out or a 401; returns an unsubscribe. */
  onSignedOut(listener: () => void): () => void;
};

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession is only available inside the signed-in shell');
  return session;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const signedIn = useRef(false);
  const listeners = useRef(new Set<() => void>());

  // Several requests in flight can each get a 401 for the same expiry; only the first counts.
  const endSession = useCallback(() => {
    if (!signedIn.current) return;
    signedIn.current = false;
    setStatus({ kind: 'signedOut' });
    [...listeners.current].forEach((listener) => listener());
  }, []);

  useEffect(() => onUnauthorized(endSession), [endSession]);

  useEffect(() => {
    fetchMe()
      .then((me) => {
        signedIn.current = me !== null;
        setStatus(me ? { kind: 'signedIn', me } : { kind: 'signedOut' });
      })
      .catch(() => setStatus({ kind: 'error' }));
  }, []);

  const signOut = useCallback(async () => {
    try {
      await requestSignOut();
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.status === 401)) throw err;
    }
    endSession();
  }, [endSession]);

  const onSignedOut = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const me = status.kind === 'signedIn' ? status.me : null;
  const session = useMemo(
    () => (me ? { me, signOut, onSignedOut } : null),
    [me, signOut, onSignedOut],
  );

  if (status.kind === 'loading') return <p className="p-8 text-muted">Loading…</p>;
  if (status.kind === 'error') {
    return <p className="p-8 text-danger">Could not check whether you are signed in.</p>;
  }
  if (!session) return <SignIn />;
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
