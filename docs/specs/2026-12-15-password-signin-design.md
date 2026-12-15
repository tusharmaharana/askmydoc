# Email and password sign-in — design

Issue: #229. Related: #2 (magic link, will also carry password reset), #230 (abuse hardening before going online).

## Intent

Household members without a GitHub account must be able to create an account with an email and password, sign out, and sign back in to the same account and documents. GitHub sign-in stays as it is.

## Goals

- Sign up with email + password; sign in again with the same credentials; sign out.
- Password accounts use the existing session model (hashed cookie token, rotation on sign-in, same TTL, same sign-out).
- Passwords stored only as argon2id hashes.

## Non-goals (decided)

- **Password reset:** none for now. A user who forgets their password has no recovery; reset ships with magic links (#2).
- **Rate limiting, sign-up restriction, bot protection, per-user quotas:** deferred to #230. Sign-up is open to anyone who can reach the app.
- **Account linking:** GitHub accounts and password accounts are always separate, even for the same person. GitHub emails were never stored, so there is nothing to link on.
- Email verification, changing email or password, deleting an account.

## Anti-goals

- A database leak must not reveal passwords or allow sign-in.
- The sign-in route must not reveal whether an email has an account. Sign-up does reveal it (409 on a taken email); accepted for now and tracked in #230, since hiding it needs email verification.
- Must not weaken GitHub sign-in or fake auth.

## Approaches considered

1. **argon2id via `@node-rs/argon2`, columns on `users` — chosen.** Strongest current password hash (OWASP first choice); prebuilt binaries, no native build step in Docker. Costs one dependency in `apps/api`.
2. Node's built-in `crypto.scrypt`, columns on `users`. No dependency, sound algorithm, but not the current first choice. Rejected by the user in favour of argon2id.
3. A separate `credentials` table (one row per user per method). More flexible for future methods, but adds a table and a join for methods not designed yet; an `email` column already covers magic links. Rejected.

## Design

### Database (`packages/db`)

Migration `0005_password_signin.sql` adds to `users`:

- `email text` — nullable, stored lowercased and trimmed, unique.
- `password_hash text` — nullable; the full argon2id PHC string (salt and parameters included).
- A check: a row has `github_id` alone, or `email` and `password_hash` together and no `github_id`, or none of them (fake-auth rows). Never both kinds.

Repo functions in `repos/auth.ts` (the only file allowed to touch `users`):

- `createPasswordUser({ email, login, passwordHash }): Promise<User | null>` — null when the email is taken (unique violation), no throw.
- `getPasswordUserByEmail(email): Promise<{ user: User; passwordHash: string } | null>`.

`User` gains nothing visible; `email` is not exposed by `/me`.

### Contract (`packages/shared/src/auth.ts`)

- `PasswordCredentials = { email: z.email(), password: z.string().min(8).max(128) }` used by both routes. The 128-char cap bounds hashing cost.
- Responses: `204` with the session cookie on success; errors through the existing error shape.

### API (`apps/api/src/auth`)

Two routes on the existing auth router, both with the same Origin check as `/logout`:

Email is trimmed before validation and lowercased before storage or lookup. 409 uses the existing `conflict` error code, 401 uses `unauthorized`.

- `POST /api/auth/signup` — validate; normalise email; hash with argon2id (library defaults); `createPasswordUser` with `login` = the part of the email before `@`. Taken email → `409` "That email can't be used; try signing in". Success → rotate session, set cookie, `204`.
- `POST /api/auth/login` — validate; look up by email. Unknown email → still run one argon2 verify against a fixed dummy hash so response time doesn't reveal existence; then `401` "Email or password is incorrect". Wrong password → same `401`. Success → rotate session, sweep expired sessions (as GitHub callback does), set cookie, `204`.

Session-issuing code shared with the GitHub callback is extracted into one helper in `apps/api/src/auth/` so both paths rotate, sweep, and set the cookie identically.

Hashing sits behind a small `PasswordHasher` interface local to `apps/api` (`hash`, `verify`), with the argon2 implementation in production and a fast fake in tests (rule 7 doesn't name it, but real argon2 in every test is slow). One test exercises the real hasher round-trip.

### Web (`apps/web/app/sign-in.tsx`)

The signed-out card keeps "Sign in with GitHub" and adds below it an email + password form with two modes, toggled by a link: "Sign in" and "Create account". Submitting posts JSON to the route; on `204` the page reloads into the app; on error the message is shown in the existing alert style. These requests opt out of the client's global 401 handler (as `fetchMe` does in `apps/web/app/api.ts`), so a wrong password isn't treated as a lost session. Password field has `autocomplete="current-password"` / `"new-password"` per mode.

```
  AskMyDoc
  Ask questions about your own documents…
  [ Sign in with GitHub ]
  ──────── or ────────
  Email     [            ]
  Password  [            ]
  [ Sign in ]
  No account? Create one
```

## Constraints

- Hard rule 1: `users` is touched only from `repos/auth.ts` on the owner connection.
- Hard rule 7: no real external calls in tests; raw SQL only in `*.test.ts`.
- Changes `packages/shared` and the `packages/db` schema; issue #229 records this. Own branch `password-signin`.

## Left to the builder

- Exact argon2 parameters beyond library defaults (defaults are acceptable).
- Component structure and copy details in the web form, within the existing UI primitives.
- Commit split (each ≤ ~200 production lines, tests passing).
