/** One height and corner radius for every control: buttons, inputs, links, menu options. */
export const CONTROL = 'h-10 rounded-lg';

const BASE = `inline-flex ${CONTROL} shrink-0 items-center justify-center gap-2 px-3 text-body font-medium disabled:cursor-not-allowed disabled:opacity-60`;

/** The only button styles: one height and text size, four looks. */
export const BUTTON = {
  primary: `${BASE} bg-ink text-sheet hover:bg-ink-hover disabled:hover:bg-ink`,
  secondary: `${BASE} border border-rule bg-sheet text-ink hover:bg-paper disabled:hover:bg-sheet`,
  danger: `${BASE} bg-danger text-sheet hover:bg-danger-hover disabled:hover:bg-danger`,
  /** Square, for a single glyph such as ✕, ← or ⋯. */
  icon: `${BASE} w-9 px-0 text-muted hover:bg-rule hover:text-ink`,
  /** Square and bordered, so leaving a page reads as a control rather than a stray glyph. */
  back: `${BASE} w-9 border border-rule bg-sheet px-0 text-ink hover:bg-paper`,
} as const;
