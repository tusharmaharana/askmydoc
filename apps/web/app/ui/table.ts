/**
 * The only table styles. Separate borders let the table keep rounded corners (collapsed
 * borders ignore border-radius); rows are divided by a top border on each body cell.
 */
export const TABLE =
  'w-full border-separate border-spacing-0 rounded-lg border border-rule bg-sheet text-left text-body';

/** The heading row reads apart from the data rows; its end cells follow the table's corners. */
export const TABLE_HEAD =
  'bg-rule font-semibold text-ink [&_th:first-child]:rounded-tl-lg [&_th:last-child]:rounded-tr-lg';

export const TH = 'h-10 px-4';

export const TD = 'h-12 border-t border-rule px-4';
