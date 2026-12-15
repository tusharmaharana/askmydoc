# Email and Password Sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users without GitHub can sign up, sign in and sign out with an email and password, landing in the same account each time.

**Architecture:** Two nullable columns on `users` (`email`, `password_hash`) with repo functions in `repos/auth.ts`; two routes on the existing auth router that reuse one session-issuing helper shared with the GitHub callback; argon2id behind a `PasswordHasher` injected via `AppDeps`; a form on the signed-out card.

**Tech Stack:** Drizzle + Postgres 16, Express, zod, `@node-rs/argon2`, Next.js/React, Vitest.

**Spec:** `docs/specs/2026-12-15-password-signin-design.md`

## Global Constraints

- Branch `password-signin`; one commit per task, ≤ ~200 production lines each; subject ends `(#229)`; `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer.
- Before each commit: `npm test && npm run typecheck && npm run lint` all pass; show the output.
- `users` is touched only from `packages/db/src/repos/auth.ts` (owner connection). Raw SQL only in `*.test.ts`.
- Password: `z.string().min(8).max(128)`. Email trimmed before validation, lowercased before storage and lookup.
- Error codes: taken email → `409 conflict` "That email can't be used; try signing in". Bad credentials → `401 unauthorized` "Email or password is incorrect" (identical for unknown email and wrong password).
- GitHub and password accounts never share a row. `/me` does not expose email.
- No real argon2 in tests except the one hasher round-trip test.
- Comments: only the "why"; no TODOs.

## Review Focus

1. Email differing only in case or surrounding spaces (`" Ann@X.com "` then `ann@x.com`) → same account; sign-up of the second is `409`. Test in Task 3.
2. Sign-in to a GitHub-only or fake-auth account by guessing a matching email → impossible: those rows have no `email`; returns `401`. Test in Task 3.
3. A session cookie planted before password sign-in → replaced, old one invalid (same as GitHub rotation). Test in Task 3.
4. Wrong password on the web form → inline error, the app does not flip to "session ended". Test in Task 4.
5. Request from a foreign `Origin` to signup/login → `403`, no account or session created. Test in Task 3.

---

### Task 1: Schema, migration and password repo functions

**Files:**
- Modify: `packages/db/src/schema.ts` (users table)
- Create: `packages/db/migrations/0005_password_signin.sql` + snapshot/journal via `npm run generate -w @askmydoc/db`, then hand-add the check constraint to the SQL
- Modify: `packages/db/src/repos/auth.ts`, `packages/db/src/index.ts` (exports if not re-exported wholesale)
- Test: `packages/db/src/repos/auth.test.ts`, `packages/db/src/schema.test.ts`

**Interfaces:**
- Produces:
  - `createPasswordUser(input: { email: string; login: string; passwordHash: string }): Promise<User | null>` — null on unique violation of `email` (SQLSTATE 23505), other errors rethrown.
  - `getPasswordUserByEmail(email: string): Promise<{ user: User; passwordHash: string } | null>` — matches only rows with non-null `password_hash`.
  - Both expect an already-normalised (trimmed, lowercased) email; the route normalises.

- [ ] **Step 1: Write failing tests**
  - `auth.test.ts`: `createPasswordUser` returns a `User` with `githubId: null` and the given `login`; a second call with the same email returns `null`; `getPasswordUserByEmail` returns `{ user, passwordHash }` matching what was stored; returns `null` for an unknown email; returns `null` for a GitHub user (`upsertGithubUser`) row.
  - `schema.test.ts` ("schema constraints"): inserting `users` with `github_id` and `email` + `password_hash` fails with `23514`; with `email` but no `password_hash` fails `23514`; with neither succeeds (fake-auth shape).
- [ ] **Step 2: Run** `npm test -w @askmydoc/db` → new tests FAIL.
- [ ] **Step 3: Implement**
  - `users`: `email: text('email').unique()`, `passwordHash: text('password_hash')`, plus a Drizzle `check('users_one_sign_in_method', sql\`(github_id is null or (email is null and password_hash is null)) and ((email is null) = (password_hash is null))\`)`.
  - Generate migration; confirm the SQL contains the column adds, unique constraint and check.
  - Repo functions as in Interfaces, using `userColumns`. Docstrings on both (public repo signatures).
- [ ] **Step 4: Run** `npm test -w @askmydoc/db` → PASS.
- [ ] **Step 5: Verify and commit** — full check, then `feat: add email and password columns and repo functions (#229)`.

### Task 2: Contract, hasher and shared session helper

**Files:**
- Modify: `packages/shared/src/auth.ts`
- Create: `apps/api/src/auth/password-hasher.ts`, `apps/api/src/auth/password-hasher.test.ts`
- Create: `apps/api/src/auth/issue-session.ts`
- Modify: `apps/api/src/auth/router.ts` (GitHub callback uses `issueSession`), `apps/api/src/app.ts` (`AppDeps.passwords`), `apps/api/src/server.ts` (real hasher), `apps/api/src/test-deps.ts` (fake hasher), `apps/api/package.json` (`@node-rs/argon2`)

**Interfaces:**
- Produces:
  - `PasswordCredentials` zod schema + type in `@askmydoc/shared`: `z.object({ email: z.string().trim().pipe(z.email()), password: z.string().min(8).max(128) })`. Docstring.
  - `interface PasswordHasher { hash(password: string): Promise<string>; verify(hash: string, password: string): Promise<boolean> }` and `argon2Hasher: PasswordHasher` (argon2id, library defaults) in `password-hasher.ts`.
  - `fakeHasher: PasswordHasher` in `test-deps.ts`: `hash` → `fake$${password}`, `verify` compares.
  - `AppDeps.passwords: PasswordHasher`.
  - `issueSession(req: Request, res: Response, userId: string, webOrigin: string): Promise<void>` — rotate (using the previous `sid` cookie), sweep expired sessions (failure logged, not thrown), set the session cookie. Exactly the steps currently inline in the GitHub callback.

- [ ] **Step 1: Write failing tests**
  - `password-hasher.test.ts`: `argon2Hasher.hash('correct horse')` starts with `$argon2id$`; `verify(hash, 'correct horse')` → true; `verify(hash, 'wrong horse')` → false.
  - Existing `auth/router.test.ts` GitHub callback tests must keep passing unchanged (they pin the refactor).
- [ ] **Step 2: Run** `npm test -w @askmydoc/api -- password-hasher` → FAIL.
- [ ] **Step 3: Implement** as in Interfaces; `npm install @node-rs/argon2 -w @askmydoc/api`. Replace the callback's inline rotate/sweep/cookie block with `await issueSession(...)` followed by the existing redirect.
- [ ] **Step 4: Run** `npm test -w @askmydoc/api` → PASS (including all prior auth tests).
- [ ] **Step 5: Verify and commit** — `feat: add password contract, argon2id hasher and shared session issuing (#229)`.

### Task 3: Signup and login routes

**Files:**
- Modify: `apps/api/src/auth/router.ts`
- Create: `apps/api/src/auth/password-routes.test.ts`

**Interfaces:**
- Consumes: Task 1 repo functions, Task 2 `PasswordCredentials`, `PasswordHasher`, `issueSession`.
- Produces: `POST /api/auth/signup`, `POST /api/auth/login`; JSON body `PasswordCredentials`; `204` + `sid` cookie on success.

- [ ] **Step 1: Write failing tests** (supertest against `createApp(testDeps())`, `Origin: testEnv web origin`):
  - signup `204`, sets `sid`; `GET /me` with it returns `login` = local part (`ann` for `ann@x.com`), no `email` key.
  - signup then logout then login with the same credentials → `204`; `/me` returns the same `id` as after signup.
  - signup `" Ann@X.com "` then `ann@x.com` → second is `409` with code `conflict` (Review Focus 1); login with `ANN@x.com` succeeds.
  - login wrong password → `401` `unauthorized` "Email or password is incorrect"; unknown email → identical status and body; and `passwords.verify` was called once in both cases (spy on the fake), proving the dummy verify runs.
  - login with the email of a GitHub user → `401` (Review Focus 2).
  - password of 7 chars or 129 chars, or invalid email → `400` `validation`, no user row created.
  - foreign `Origin` → `403` on both routes, no user row, no `Set-Cookie` (Review Focus 5).
  - a planted pre-existing `sid` is invalid after login (Review Focus 3).
- [ ] **Step 2: Run** `npm test -w @askmydoc/api -- password-routes` → FAIL.
- [ ] **Step 3: Implement** in the auth router:
  - Extract the existing Origin check from `/logout` into a local `fromApp(req, res): boolean` used by all three routes.
  - Signup: parse; `email = parsed.email.toLowerCase()`; hash; `createPasswordUser({ email, login: email.split('@')[0], passwordHash })`; null → 409; else `issueSession`, `204`.
  - Login: parse; lookup; if null, `await passwords.verify(DUMMY_HASH, password)` where `DUMMY_HASH` is computed once at router creation via `passwords.hash(newToken())` (comment: why — equalise timing); return 401. Wrong password → 401. Else `issueSession`, `204`.
- [ ] **Step 4: Run** `npm test -w @askmydoc/api` → PASS.
- [ ] **Step 5: Verify and commit** — `feat: add email and password signup and login routes (#229)`.

### Task 4: Sign-in form on the signed-out page

**Files:**
- Modify: `apps/web/app/api.ts` (`signUp`, `signIn`)
- Modify: `apps/web/app/sign-in.tsx`
- Test: `apps/web/test/sign-in.test.tsx` (create), `apps/web/test/api.test.ts`

**Interfaces:**
- Consumes: Task 3 routes, `PasswordCredentials` type.
- Produces: `signUp(c: PasswordCredentials): Promise<void>` and `signIn(c: PasswordCredentials): Promise<void>` in `api.ts`, both calling `send(..., false)` so 401 doesn't notify `onUnauthorized`; they throw `ApiRequestError` on failure.

- [ ] **Step 1: Write failing tests**
  - `api.test.ts`: `signIn` on a 401 throws `ApiRequestError` with code `unauthorized` and does not call an `onUnauthorized` listener (Review Focus 4).
  - `sign-in.test.tsx`: card shows "Sign in with GitHub" link, Email and Password fields and a "Sign in" button; clicking "Create one" switches the button to "Create account" and the password `autocomplete` to `new-password`; submitting with a mocked 401 shows alert "Email or password is incorrect."; mocked 409 in create mode shows "That email can't be used. Try signing in."; mocked 204 calls `window.location.reload`.
- [ ] **Step 2: Run** `npm test -w @askmydoc/web -- sign-in api` → FAIL.
- [ ] **Step 3: Implement** the form per the spec sketch: GitHub button, an "or" divider, `<form>` with labelled `type="email"` and `type="password"` (`minLength={8}`) inputs using existing UI primitives (`BUTTON`, input styles from `./ui`), submit disabled while pending, mode toggle link. Map `unauthorized`/`conflict` to the copy above, anything else to `errorText(err)`. Keep the existing `?signin=failed` GitHub alert.
- [ ] **Step 4: Run** `npm test -w @askmydoc/web` → PASS.
- [ ] **Step 5: Verify, manually check, commit** — `npm run dev`, create an account, sign out, sign back in, see the same documents. Commit `feat: add email and password form to the sign-in page (#229)`.

### Task 5: Open the PR

- [ ] Push `password-signin`; open PR to `master` with body `Closes #229`, a summary, the test output, and the Claude Code attribution line. Do not merge.
