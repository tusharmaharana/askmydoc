import type { Citation } from '@askmydoc/shared';
import type { Passage } from './answer';
import type { ModelCitation } from './reply';

/** Shorter normalised quotes ("the", "yes") would match almost any passage, so they are not evidence. */
export const MIN_QUOTE_CHARS = 15;

/**
 * Folds the differences a model introduces when it copies text (Unicode forms, invisible
 * default-ignorable characters such as soft hyphens, curly vs straight quotes, dash variants, case, whitespace runs)
 * so a verbatim quote matches its source.
 */
export function normaliseForMatch(text: string): string {
  // Ignorables go first: a CGJ between a letter and its mark ("e\u034f\u0301") blocks composition.
  return text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Keeps only the model's citations whose quote appears verbatim (after `normaliseForMatch`) in the
 * stored text of the passage it names, in reply order. Out-of-range passages and quotes under
 * `MIN_QUOTE_CHARS` are dropped; a quote equal to or contained in another kept quote of the same
 * passage is merged into it. Fuzzy matching is deliberately absent: a paraphrase is not evidence.
 */
export function validateCitations(citations: ModelCitation[], passages: Passage[]): Citation[] {
  const valid = citations.flatMap(({ passage, quote }) => {
    const hit = passages[passage - 1];
    const normalised = normaliseForMatch(quote);
    if (!hit || normalised.length < MIN_QUOTE_CHARS) return [];
    // Stored text, not the neutralised prompt text, so the quote shown really is in the document.
    if (!normaliseForMatch(hit.text).includes(normalised)) return [];
    return [{ passage, hit, normalised, quote: quote.trim().replace(/\s+/g, ' ') }];
  });

  return valid
    .filter(
      (c, i) =>
        !valid.some(
          (other, j) =>
            j !== i &&
            other.passage === c.passage &&
            other.normalised.includes(c.normalised) &&
            (other.normalised.length > c.normalised.length || j < i),
        ),
    )
    .map(({ hit, quote }) => ({
      documentId: hit.documentId,
      documentTitle: hit.documentTitle,
      versionId: hit.versionId,
      versionNo: hit.versionNo,
      page: hit.page,
      quote,
    }));
}
