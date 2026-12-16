'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { errorText } from './api';
import { HealthStatus } from './health-status';
import { useSession } from './session';
import { FOOTER_HEIGHT, HEADER_HEIGHT } from './ui/page-layout';
import { useToast } from './ui/toast';
import { BUTTON } from './ui/button';
import { CONTROL } from './ui/button';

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
  const toast = useToast();

  async function handleSignOut() {
    try {
      await signOut();
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  return (
    <nav className="on-ink flex w-56 shrink-0 flex-col bg-ink px-3 text-sheet">
      <div
        className={`${HEADER_HEIGHT} -mx-3 flex shrink-0 items-center border-b border-nav-rule px-6`}
      >
        <p className="text-logo font-semibold">AskMyDoc</p>
      </div>
      <ul className="mt-6 space-y-1">
        {LINKS.map(({ href, label }) => {
          const current = isCurrent(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={`flex ${CONTROL} items-center gap-2 px-3 ${current ? 'bg-nav-current font-semibold' : 'hover:bg-nav-hover'}`}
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
      <div className={`${FOOTER_HEIGHT} -mx-3 mt-auto shrink-0 space-y-3 border-t border-nav-rule px-6 pt-4 text-small`}>
        <div className="flex items-center gap-2">
          {me.avatarUrl && <img src={me.avatarUrl} alt="" className="h-6 w-6 rounded-full" />}
          <span>{me.login}</span>
        </div>
        <button
          type="button"
          className={`${BUTTON.danger} w-full`}
          onClick={() => void handleSignOut()}
        >
          Sign out
        </button>
        <HealthStatus />
      </div>
    </nav>
  );
}
