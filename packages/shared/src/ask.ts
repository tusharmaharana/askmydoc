import { z } from 'zod';

/** `POST /api/ask` request body. */
export const AskBody = z.object({
  question: z.string().trim().min(1).max(2000),
});
export type AskBody = z.infer<typeof AskBody>;

/** Where a claim in an answer came from; each quote matches a retrieved chunk of that version. */
export const Citation = z.object({
  documentId: z.uuid(),
  documentTitle: z.string(),
  versionId: z.uuid(),
  versionNo: z.int().positive(),
  page: z.int().positive(),
  quote: z.string().min(1),
});
export type Citation = z.infer<typeof Citation>;

/**
 * `POST /api/ask` response. A refusal (`refused: true`) carries no citations and may
 * explain itself in `reason`; an answer without evidence must be a refusal.
 */
export const AskResponse = z
  .object({
    answer: z.string(),
    citations: z.array(Citation),
    refused: z.boolean(),
    reason: z.string().optional(),
  })
  .refine((r) => !r.refused || r.citations.length === 0, {
    message: 'A refusal carries no citations',
    path: ['citations'],
  })
  .refine((r) => r.refused || r.citations.length > 0, {
    message: 'An answer without citations must be a refusal',
    path: ['refused'],
  });
export type AskResponse = z.infer<typeof AskResponse>;
