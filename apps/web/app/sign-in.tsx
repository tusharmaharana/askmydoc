'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ApiRequestError, errorText, signIn, signUp } from './api';
import { BUTTON } from './ui/button';
import { INPUT } from './ui/input';

type Mode = 'signIn' | 'signUp';

function formError(err: unknown): string {
  // By status, not code: a 403 from the Origin check also carries `unauthorized`.
  const status = err instanceof ApiRequestError ? err.status : undefined;
  if (status === 401) return 'Email or password is incorrect.';
  if (status === 409) return "That email can't be used. Try signing in.";
  return errorText(err);
}

export function SignIn() {
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Read in an effect, not useSearchParams, so pages stay statically renderable.
    setFailed(new URLSearchParams(window.location.search).get('signin') === 'failed');
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await (mode === 'signIn' ? signIn : signUp)({ email, password });
      // A reload lets the app shell pick up the new session the same way as after GitHub.
      window.location.reload();
    } catch (err) {
      setError(formError(err));
      setPending(false);
    }
  }

  function toggleMode() {
    setMode(mode === 'signIn' ? 'signUp' : 'signIn');
    setError(null);
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border border-rule bg-sheet p-8 text-center">
        <h1 className="text-logo font-semibold">AskMyDoc</h1>
        <p className="mt-3 text-muted">
          Ask questions about your own documents and get answers that cite them.
        </p>
        {failed && (
          <p role="alert" className="mt-4 text-danger">
            Sign-in with GitHub failed. Please try again.
          </p>
        )}
        <a className={`${BUTTON.primary} mt-6 w-full`} href="/api/auth/github">
          Sign in with GitHub
        </a>
        <div className="my-6 flex items-center gap-3 text-muted">
          <span className="h-px flex-1 bg-rule" />
          or
          <span className="h-px flex-1 bg-rule" />
        </div>
        <form className="flex flex-col gap-4 text-left" onSubmit={(e) => void submit(e)}>
          <label className="flex flex-col gap-1">
            Email
            <input
              className={INPUT}
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            Password
            <input
              className={INPUT}
              type="password"
              autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
              required
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <button type="submit" className={BUTTON.secondary} disabled={pending}>
            {mode === 'signIn' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <p className="mt-4 text-muted">
          {mode === 'signIn' ? 'No account? ' : 'Have an account? '}
          <button type="button" className="text-ink underline" onClick={toggleMode}>
            {mode === 'signIn' ? 'Create one' : 'Sign in instead'}
          </button>
        </p>
      </div>
    </main>
  );
}
