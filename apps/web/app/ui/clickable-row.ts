import type { MouseEvent } from 'react';

/** Row classes for a table row that opens its item when clicked anywhere (no hover highlight). */
export const CLICKABLE_ROW = 'cursor-pointer';

/** Classes for a table's <thead>, so the heading row reads apart from the data rows. */
export const TABLE_HEAD = 'bg-paper font-semibold text-muted';

/**
 * Opens a row's item by clicking its own link or button (marked `data-row-open`), so keyboard
 * users and the row share one action. Clicks on another control in the row are left alone.
 */
export function openRow(event: MouseEvent<HTMLTableRowElement>) {
  const target = event.target as HTMLElement;
  if (target.closest('a, button, input, [role="menu"]')) return;
  event.currentTarget.querySelector<HTMLElement>('[data-row-open]')?.click();
}
