'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useSession } from '../session';

/** What the viewer shows: a version's original file, optionally at a page with a quote marked. */
export type ViewerTarget = { documentId: string; versionId: string; page?: number; quote?: string };

type Viewer = {
  target: ViewerTarget | null;
  open(target: ViewerTarget): void;
  close(): void;
};

const ViewerContext = createContext<Viewer | null>(null);

export function useViewer(): Viewer {
  const viewer = useContext(ViewerContext);
  if (!viewer) throw new Error('useViewer is only available inside the signed-in shell');
  return viewer;
}

// Lives in the shell so it can close on sign-out and on every page change.
export function ViewerProvider({ children }: { children: ReactNode }) {
  const { onSignedOut } = useSession();
  const [target, setTarget] = useState<ViewerTarget | null>(null);

  const open = useCallback((next: ViewerTarget) => setTarget(next), []);
  const close = useCallback(() => setTarget(null), []);

  useEffect(() => onSignedOut(close), [onSignedOut, close]);

  const pathname = usePathname();
  useEffect(close, [pathname, close]);

  const viewer = useMemo(() => ({ target, open, close }), [target, open, close]);
  return <ViewerContext.Provider value={viewer}>{children}</ViewerContext.Provider>;
}
