import type { ReactNode } from 'react';

/**
 * A page in the signed-in shell: a fixed header and a body that scrolls on its own, so the
 * sidebar and header stay put while long content scrolls.
 */
export function PageLayout({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-rule px-8 py-5">{header}</header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}
