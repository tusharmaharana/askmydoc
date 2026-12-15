import Link from 'next/link';
import type { ReactNode } from 'react';
import { BUTTON } from './button';

/**
 * The fixed height of every top bar: the sidebar's logo, the page header and the viewer header.
 * Sharing it keeps their bottom borders on one line.
 */
export const HEADER_HEIGHT = 'h-24';
export const HEADER_BAR = `flex ${HEADER_HEIGHT} shrink-0 items-start pt-6`;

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
      <div className="flex min-w-0 items-start gap-3">
        {back && (
          <Link href={back.href} aria-label={back.label} title={back.label} className={BUTTON.icon}>
            <span aria-hidden="true">←</span>
          </Link>
        )}
        <div className="min-w-0">
          <h1 className="truncate font-serif text-title font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 truncate text-small text-muted">{subtitle}</p>}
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
