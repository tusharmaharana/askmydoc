import Link from 'next/link';
import type { ReactNode } from 'react';
import { BUTTON } from './button';

/**
 * The fixed height of every top bar: the sidebar's logo, the page header and the viewer header.
 * Sharing it keeps their bottom borders on one line.
 */
export const HEADER_HEIGHT = 'h-24';

/**
 * The fixed height of every bottom bar: the sidebar's account footer and the ask composer.
 * Sharing it keeps their top borders on one line; it leaves room for the health warning.
 */
export const FOOTER_HEIGHT = 'h-32';

/** Padding of a page's scrolling body; the sidebar's links start at the same top offset. */
export const PAGE_BODY = 'px-8 py-6';
export const HEADER_BAR = `flex ${HEADER_HEIGHT} shrink-0 items-start pt-6`;

type HeaderProps = {
  title: string;
  subtitle?: string;
  /** Shows a back button to this path before the title. */
  back?: { href: string; label: string };
  /** Controls on the title row, at the end, e.g. an upload button. */
  actions?: ReactNode;
  /** A note on the subtitle row, under the actions, e.g. the upload limits. */
  aside?: ReactNode;
};

function ChevronLeft() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12.5 4.5 7 10l5.5 5.5" />
    </svg>
  );
}

// Two fixed rows (title row as tall as a button, then the subtitle row) so subtitles sit at the
// same height on every page and in the viewer.
export function PageHeader({ title, subtitle, back, actions, aside }: HeaderProps) {
  return (
    <header className={`${HEADER_BAR} border-b border-rule px-8`}>
      <div className="min-w-0 flex-1">
        <div className="flex h-10 items-center gap-3">
          {back && (
            <Link
              href={back.href}
              aria-label={back.label}
              title={back.label}
              className={BUTTON.back}
            >
              <ChevronLeft />
            </Link>
          )}
          <h1 className="min-w-0 flex-1 truncate text-title font-semibold">{title}</h1>
          {actions}
        </div>
        {(subtitle || aside) && (
          // Indented past the back button so the subtitle starts under the title.
          <div
            className={`mt-1 flex justify-between gap-4 text-small text-muted ${back ? 'pl-12' : ''}`}
          >
            <p className="truncate">{subtitle}</p>
            {aside && <p className="shrink-0">{aside}</p>}
          </div>
        )}
      </div>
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
