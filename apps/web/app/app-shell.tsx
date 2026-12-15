'use client';

import type { ReactNode } from 'react';
import { ConversationProvider, useConversation } from './ask/conversation';
import { SessionProvider } from './session';
import { Sidebar } from './sidebar';
import { ToastProvider } from './ui/toast';
import { ViewerProvider } from './viewer/viewer-context';
import { ViewerPanel } from './viewer/viewer-panel';

function SignedInShell({ children }: { children: ReactNode }) {
  const { busy } = useConversation();
  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar askBusy={busy} />
      <main className="h-full min-w-0 flex-1">{children}</main>
      <ViewerPanel />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ConversationProvider>
        <ViewerProvider>
          <ToastProvider>
            <SignedInShell>{children}</SignedInShell>
          </ToastProvider>
        </ViewerProvider>
      </ConversationProvider>
    </SessionProvider>
  );
}
