'use client';

import type { ReactNode } from 'react';
import { ConversationProvider, useConversation } from './ask/conversation';
import { SessionProvider } from './session';
import { Sidebar } from './sidebar';

function SignedInShell({ children }: { children: ReactNode }) {
  const { busy } = useConversation();
  return (
    <div className="flex min-h-screen">
      <Sidebar askBusy={busy} />
      <main className="min-w-0 flex-1 px-8 py-6">{children}</main>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ConversationProvider>
        <SignedInShell>{children}</SignedInShell>
      </ConversationProvider>
    </SessionProvider>
  );
}
