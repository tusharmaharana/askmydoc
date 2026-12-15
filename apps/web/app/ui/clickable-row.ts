import type { MouseEvent } from 'react';

/** Row classes for a table row that opens its item when clicked anywhere. */
// Not while the pointer is on the row's ⋯ menu or its options, which have hovers of their own.
export const CLICKABLE_ROW = 'cursor-pointer [&:hover:not(:has([data-action-menu]:hover))]:bg-paper';

/**
 * Opens a row's item by clicking its own link or button (marked `data-row-open`), so keyboard
 * users and the row share one action. Clicks on another control in the row are left alone.
 */
export function openRow(event: MouseEvent<HTMLTableRowElement>) {
  const target = event.target as HTMLElement;
  if (target.closest('a, button, input, [role="menu"]')) return;
  event.currentTarget.querySelector<HTMLElement>('[data-row-open]')?.click();
}
