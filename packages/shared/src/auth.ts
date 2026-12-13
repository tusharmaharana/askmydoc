import { z } from 'zod';

/** `GET /api/auth/me`: the signed-in user. */
export const Me = z.object({
  id: z.uuid(),
  login: z.string().min(1),
  /** Null when GitHub has no display name, and for fake-auth users. */
  name: z.string().nullable(),
  avatarUrl: z.url().nullable(),
});
export type Me = z.infer<typeof Me>;
