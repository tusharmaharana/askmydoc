import type { ReactNode } from 'react';

const TONES = {
  ink: 'border-ink bg-ink text-sheet',
  muted: 'border-rule text-muted',
  refuse: 'border-refuse text-refuse',
} as const;

export function Pill({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-small font-semibold ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}
