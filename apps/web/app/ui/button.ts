const BASE =
  'inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md px-3 text-small font-medium disabled:cursor-not-allowed disabled:opacity-60';

/** The only button styles: one height and text size, four looks. */
export const BUTTON = {
  primary: `${BASE} bg-ink text-sheet hover:bg-ink/85 disabled:hover:bg-ink`,
  secondary: `${BASE} border border-rule bg-sheet text-ink hover:bg-paper disabled:hover:bg-sheet`,
  danger: `${BASE} bg-danger text-sheet hover:brightness-110 disabled:hover:brightness-100`,
  /** Square, for a single glyph such as ✕, ← or ⋯. */
  icon: `${BASE} w-9 px-0 text-muted hover:bg-paper hover:text-ink`,
} as const;
