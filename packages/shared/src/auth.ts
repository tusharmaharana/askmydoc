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

/**
 * Body of `POST /api/auth/signup` and `POST /api/auth/login`. The email is trimmed here; the API
 * lowercases it before storage and lookup. 254 characters is the longest deliverable address; the
 * 128-character password cap bounds hashing cost.
 */
export const PasswordCredentials = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(8).max(128),
});
export type PasswordCredentials = z.infer<typeof PasswordCredentials>;
