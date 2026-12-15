import { CONTROL } from './button';

/** The only text input style. Focus shows on the input's own border, not as a ring around it. */
export const INPUT = `${CONTROL} w-full border border-rule bg-sheet px-3 text-body focus:border-ink focus:outline-none disabled:opacity-60`;
