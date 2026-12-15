import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The fixed height of every top bar: the sidebar's logo, the page header and the viewer header.
 * Sharing it keeps their bottom borders on one line.
 */
export const HEADER_BAR = 'flex h-24 shrink-0 items-center';

type HeaderProps = {
  title: string;
  subtitle?: string;
  /** Shows a ← link to this path before the title. */
  back?: { href: string; label: string };
  /** Controls at the end of the header, e.g. an upload button. */
  actions?: ReactNode;
};

export function PageHeader({ title, subtitle, back, actions }: HeaderProps) {
  return (
    <header className={`${HEADER_BAR} justify-between gap-4 border-b border-rule px-8`}>
      <div className="flex min-w-0 items-center gap-3">
        {back && (
          <Link
            href={back.href}
            aria-label={back.label}
            title={back.label}
            className="rounded-md px-2 py-1 text-xl text-muted hover:bg-sheet hover:text-ink"
          >
            <span aria-hidden="true">←</span>
          </Link>
        )}
        <div className="min-w-0">
          <h1 className="truncate font-serif text-2xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 truncate text-sm text-muted">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-col items-end gap-1">{actions}</div>}
    </header>
  );
}

/**
 * A page in the signed-in shell: a fixed header and a body that scrolls on its own, so the
 * sidebar and header stay put while long content scrolls.
 */
export function PageLayout({ children, ...header }: HeaderProps & { children: ReactNode }) {
  return (
    <section className="flex h-full min-h-0 flex-col">
      <PageHeader {...header} />
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}
