'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/** How long a toast stays on screen. */
export const TOAST_MS = 3000;

type Tone = 'success' | 'error';
type Toast = { id: number; tone: Tone; text: string };
type Toasts = { success(text: string): void; error(text: string): void };

const ToastContext = createContext<Toasts | null>(null);

export function useToast(): Toasts {
  const toasts = useContext(ToastContext);
  if (!toasts) throw new Error('useToast is only available inside ToastProvider');
  return toasts;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const show = useCallback((tone: Tone, text: string) => {
    const id = (nextId.current += 1);
    setToasts((all) => [...all, { id, tone, text }]);
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), TOAST_MS);
  }, []);

  const api = useMemo(
    () => ({
      success: (text: string) => show('success', text),
      error: (text: string) => show('error', text),
    }),
    [show],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed right-6 bottom-6 z-50 flex flex-col items-end gap-2">
        {toasts.map((toast) => (
          <p
            key={toast.id}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto max-w-sm rounded-lg px-4 py-3 text-body text-sheet shadow-lg ${toast.tone === 'error' ? 'bg-danger' : 'bg-ink'}`}
          >
            {toast.text}
          </p>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
