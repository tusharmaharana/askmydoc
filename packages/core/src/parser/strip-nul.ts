/**
 * Removes NUL characters from parsed PDF and DOCX text: Postgres text columns cannot store them,
 * and in those formats they are never meaningful content.
 */
export function stripNul(text: string): string {
  return text.replaceAll('\u0000', '');
}
