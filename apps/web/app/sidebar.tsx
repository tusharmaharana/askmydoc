'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { errorText } from './api';
import { HealthStatus } from './health-status';
import { useSession } from './session';
import { HEADER_BAR } from './ui/page-layout';

const LINKS = [
  { href: '/documents', label: 'Documents' },
  { href: '/ask', label: 'Ask' },
  { href: '/coming', label: "What's coming" },
] as const;

function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Sidebar({ askBusy }: { askBusy: boolean }) {
  const pathname = usePathname();
  const { me, signOut } = useSession();
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    try {
      await signOut();
    } catch (err) {
      setSignOutError(errorText(err));
    }
  }

  return (
    <nav className="on-ink flex w-56 shrink-0 flex-col bg-ink px-3 pb-5 text-sheet">
      <div className={`${HEADER_BAR} -mx-3 border-b border-sheet/20 px-6`}>
        <p className="font-serif text-2xl font-semibold">AskMyDoc</p>
      </div>
      <ul className="mt-4 space-y-1">
        {LINKS.map(({ href, label }) => {
          const current = isCurrent(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={`flex items-center gap-2 rounded-md px-3 py-2 ${current ? 'bg-sheet/15 font-semibold' : 'hover:bg-sheet/10'}`}
              >
                {label}
                {href === '/ask' && askBusy && (
                  <span
                    role="img"
                    aria-label="Answer in progress"
                    className="h-2 w-2 rounded-full bg-marker motion-safe:animate-pulse"
                  />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="mt-auto space-y-3 border-t border-sheet/20 px-3 pt-4 text-sm">
        <div className="flex items-center gap-2">
          {me.avatarUrl && <img src={me.avatarUrl} alt="" className="h-6 w-6 rounded-full" />}
          <span>{me.login}</span>
        </div>
        <button
          type="button"
          className="w-full rounded-md bg-danger px-2 py-1.5 font-medium text-sheet hover:brightness-110"
          onClick={() => void handleSignOut()}
        >
          Sign out
        </button>
        {signOutError && (
          <p role="alert" className="text-xs text-sheet">
            {signOutError}
          </p>
        )}
        <HealthStatus />
      </div>
    </nav>
  );
}
