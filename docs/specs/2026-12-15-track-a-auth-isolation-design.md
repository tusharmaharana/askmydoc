# Track A — Auth hardening & isolation (AskMyDoc)

Date: 2026-12-15 · Status: draft · Builds on: `docs/specs/2026-12-11-foundation-design.md` (spec 0), `docs/specs/2026-12-13-walking-skeleton-design.md` (spec 1)

## Intent

Spec 1 built GitHub sign-in; Track A hardens it and proves spec 0's **R2** ("nobody else should ever see my documents or anything taken from them") end to end, before the app is shared with a household. Tracks C and D are merged, so isolation can be tested against the real document and ask endpoints.

Success: every C/D endpoint returns 404 to user B for user A's ids; B's question answerable only from A's document is refused; the session hardening items below each have a passing test. Database-level isolation is spec 0's existing tests (below).

## Goals

- **Rotation (#64):** on callback, an existing `sid` cookie's session is deleted before the new one is created.
- **GitHub timeouts (#64):** `GithubClient` fetches use `AbortSignal.timeout(10_000)`; a timeout redirects to `/?signin=failed`. Unit tests for `readCookie` edge cases (missing `=`, empty, duplicates, prefix names).
- **Constant-time state compare (#80, pulled from Later):** `timingSafeEqual` on equal-length buffers (length mismatch → 400); test that `oauth_state` is cleared on the error-param path; parse the fake `/me` response with the `Me` schema.
- **Expiry cleanup:** each successful sign-in deletes expired rows from `sessions` (new `deleteExpiredSessions()`, which compares against the database clock, in `repos/auth.ts`). `getSessionUser` already rejects expired sessions, so leftover rows are harmless; a cleanup failure is logged and never fails the sign-in.
- **Logout CSRF:** `POST /logout` with an `Origin` header that isn't `WEB_ORIGIN` → 403 with code `unauthorized` (the shared `ErrorCode` enum has no `forbidden`; adding one is a contract change), session untouched. No `Origin` → allowed (`SameSite=Lax` already withholds the cookie cross-site).
- **Cookie flags pinned:** tests assert `sid` and `oauth_state` are `HttpOnly`, `SameSite=Lax`, correct `Path`, and `Secure` exactly when `WEB_ORIGIN` is https. No flag changes.
- **Isolation suite** in `apps/api/src/isolation/`:
  - HTTP, fake header: user A seeds a document with two versions; user B gets 404 on every C/D route that takes A's document or version id (get, patch, delete, add version, activate, delete version, and any other id-taking route in the routers at build time). A's data is unchanged afterwards.
  - B asks a question answerable only from A's document → refused (no citation), with fakes.
  - RLS: already covered by spec 0 and relied on, not duplicated: `packages/db/src/rls.test.ts` (per-table reads under `withUser`, `WITH CHECK` inserts, pooled-connection leaks) and `schema.test.ts` (composite foreign keys reject cross-user links, `23503`, run as owner; foreign keys apply regardless of role).
  - B's rejected version upload leaves no file in the file store (rule 5).
  - Cookie subset: B signed in with a real session cookie (seeded via `createSession`) gets 404 on at least one read and one delete of A's resources.

## Non-goals

| Not in track A | Where |
|---|---|
| Timed expired-session sweep (needs `server.ts`) | issue for F |
| `__Host-sid` cookie prefix (needs https) | deferred issue, self-host |
| Private HTTPS household profile, reverse-proxy runbook | #147, later (waits on Google sign-in; needs startup code outside A) |
| `SameSite=Strict` | rejected: drops the cookie on the post-GitHub redirect, user looks signed out |
| CSRF tokens, sliding expiry, rolling session ids, "log out everywhere" | not planned |
| Account deletion | already deferred (spec 0) |

## Anti-goals

- Breaking the fake `x-test-user-id` mode C, D, E rely on.
- Any 403 for another user's resource (rule 1: 404). The logout Origin 403 is not a resource check.
- Editing outside A's lane (`apps/api/src/auth/**`, `apps/api/src/isolation/**`, `packages/db/src/repos/auth.ts`). If the suite finds a leak in C/D code, open an issue, don't fix it here.

## Approaches

- **Expiry cleanup:** on sign-in (chosen, in lane) vs. hourly timer (needs `server.ts`, F's file) vs. both (timer filed as an issue for F).
- **Logout CSRF:** Origin check (chosen, a few lines, no contract change) vs. CSRF token (needs web + contract changes for little gain over `SameSite=Lax`).
- **Isolation auth:** fake header for breadth plus a cookie-based subset (chosen) vs. header only (misses a wrong `userId` on the real path) vs. cookies everywhere (slower, no added coverage).

## Delivery

Branch `track-a-auth-isolation` from master; one PR closing #64, #80 and the new issues (expiry cleanup, logout Origin check, cookie flag tests, isolation suite). New issues for F (timer sweep) and `__Host-` (deferred).

## Left to the builder

Test file layout under `isolation/`; how to enumerate C/D routes (list them explicitly in the test, checked against the routers); commit split within the ~200-line rule.
