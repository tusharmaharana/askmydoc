'use client';

import { useEffect, useState } from 'react';

export function SignIn() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Read in an effect, not useSearchParams, so pages stay statically renderable.
    setFailed(new URLSearchParams(window.location.search).get('signin') === 'failed');
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border border-rule bg-sheet p-8 text-center">
        <h1 className="font-serif text-logo font-semibold">AskMyDoc</h1>
        <p className="mt-3 text-muted">
          Ask questions about your own documents and get answers that cite them.
        </p>
        {failed && (
          <p role="alert" className="mt-4 text-danger">
            Sign-in with GitHub failed. Please try again.
          </p>
        )}
        <a
          className="mt-6 inline-block rounded-md bg-ink px-4 py-2 font-medium text-sheet"
          href="/api/auth/github"
        >
          Sign in with GitHub
        </a>
      </div>
    </main>
  );
}
