export const MAX_CITATIONS = 5;

export type ModelCitation = { passage: number; quote: string };

/**
 * Parses the model's `{answer, citations: [{passage, quote}]}` reply. Any shape violation is
 * `'invalid'`; passage range and quote checks are left to the caller. Citations past
 * `MAX_CITATIONS` are ignored, not checked, so a long reply is not rejected for its tail.
 */
export function parseReply(
  reply: string,
): { answer: string; citations: ModelCitation[] } | 'invalid' {
  let value: unknown;
  try {
    value = JSON.parse(reply);
  } catch {
    return 'invalid';
  }
  if (!isObject(value)) return 'invalid';
  const { answer, citations } = value;
  if (typeof answer !== 'string' || !Array.isArray(citations)) return 'invalid';
  const parsed: ModelCitation[] = [];
  for (const c of citations.slice(0, MAX_CITATIONS)) {
    if (!isObject(c)) return 'invalid';
    const { passage, quote } = c;
    if (!Number.isInteger(passage) || typeof quote !== 'string') return 'invalid';
    parsed.push({ passage: passage as number, quote });
  }
  return { answer: answer.trim(), citations: parsed };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
