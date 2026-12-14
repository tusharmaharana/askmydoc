'use client';

import type { ReactNode } from 'react';
import { SessionProvider } from './session';
import { Sidebar } from './sidebar';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <div className="flex min-h-screen">
        <Sidebar askBusy={false} />
        <main className="min-w-0 flex-1 px-8 py-6">{children}</main>
      </div>
    </SessionProvider>
  );
}
