# Track A — Auth hardening & isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden spec 1's GitHub sign-in (rotation, timeouts, constant-time state, expiry cleanup, logout Origin check, pinned cookie flags) and prove R2 over HTTP: user B gets 404 for every one of user A's resources and can't get answers from A's documents.

**Architecture:** All production changes sit in `apps/api/src/auth/**` and `packages/db/src/repos/auth.ts`; the isolation suite is test-only, in `apps/api/src/isolation/`. HTTP tests use `startServer`/`createApp` with fakes, as the C and D tests do. Database-level RLS is already proven by spec 0 (`packages/db/src/rls.test.ts`, `schema.test.ts`) and is not duplicated.

**Tech Stack:** TypeScript, Express, Drizzle, Vitest, supertest, `node:crypto`.

**Spec:** `docs/specs/2026-12-15-track-a-auth-isolation-design.md` (builds on spec 0 and spec 1 in `docs/specs/`)

## Global Constraints

- Write only `apps/api/src/auth/**`, `apps/api/src/isolation/**`, `packages/db/src/repos/auth.ts` (+ its test), this plan and the Track A spec. A leak found in C/D code → open an issue, don't fix.
- Fake `x-test-user-id` mode must keep working unchanged.
- Another user's resource → 404, never 403.
- Tests use fakes only (`testDeps()`, `fakeGithub()`, inline queue); never GitHub/Ollama.
- One commit per issue, ≤ ~200 production lines; conventional commit subject with the issue number; body says why. Before each commit: `npm test && npm run typecheck && npm run lint`, show the output.
- No `TODO`/`FIXME`; comments only for the why.
- `npm test` needs the compose database: `docker compose --env-file .env.local up -d --wait`.
- Tests marked **(pins)** already pass today; they lock behaviour in. Write them, see them pass, keep them. Every other new test must fail before its implementation step.

## Review Focus

1. **Duplicate or empty `sid` cookie** (`sid=; sid=abc`): must not sign in as anyone or crash; first non-empty value wins → Task 3.
2. **Mixed ids:** B's own document id with A's version id → 404, A's version untouched → Task 5.
3. **Non-string or different-length `state`** in the callback → 400, never 500 → Task 2.
4. **Re-login with an expired or unknown `sid`** → sign-in succeeds → Task 2.
5. **Session cleanup throws** → sign-in still succeeds, warning logged → Task 2.

---

### Task 0: Issues and housekeeping

- [ ] **Step 1:** On branch `track-a-auth-isolation`. Open issues, labels `track-a` + type, milestone "Track A - Auth & isolation", each with goal + acceptance copied from its task:
  - A1 "Delete expired sessions on sign-in" (`feature`) — Task 1 + Task 2's cleanup call
  - A2 "Logout: reject cross-origin requests" (`feature`) — Task 4a
  - A3 "Pin auth cookie flags in tests" (`chore`) — Task 4b
  - A4 "R2 isolation suite over HTTP" (`feature`) — Tasks 5–6
  - For F, `deferred`, milestone `Later`: "Hourly expired-session sweep (needs server.ts)"
  - `deferred`, `Later`: "Use `__Host-sid` once served over https" (link #147)
  - Set milestone "Track A - Auth & isolation" on #64 and #80. Add `in-progress` to #64, #80, A1–A4.
- [ ] **Step 2:** Commit the spec's updates (RLS reliance, 403 code, cleanup-failure rule, #147 non-goal) and this plan: `docs: Track A spec updates and implementation plan (#151)`.

### Task 1: `deleteExpiredSessions` repo function (A1)

**Files:** Modify `packages/db/src/repos/auth.ts`; Test `packages/db/src/repos/auth.test.ts` (exists).

**Interfaces — Produces:** `deleteExpiredSessions(): Promise<number>` — deletes rows with `expires_at <= now()` (database clock), returns the count. Docstring required.

- [ ] **Step 1: Failing test** `deletes only expired sessions and returns how many`: sessions expiring `now - 1 hour`, `now - 1 day`, `now + 1 day` (hours, not seconds, so host/DB clock skew can't flake it) → returns `2`; `getSessionUser` of the live one returns the user; `select count(*) from sessions` (`ownerDb`) → `1`.
- [ ] **Step 2:** `npm test -w packages/db -- auth` → FAIL (not exported).
- [ ] **Step 3:** Implement: `ownerDb().delete(sessions).where(lte(sessions.expiresAt, sql\`now()\`)).returning({ id: sessions.id })`, return length.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: delete expired sessions (#148)`.

### Task 2: Callback hardening — rotation, cleanup, constant-time state (#64 part, #80, A1)

**Files:** Modify `apps/api/src/auth/session.ts`, `apps/api/src/auth/router.ts`; Test `apps/api/src/auth/router.test.ts`, create `apps/api/src/auth/session.test.ts`.

**Interfaces:**
- Consumes: `deleteExpiredSessions` (Task 1), `deleteSession`.
- Produces: `sameToken(a: string, b: string): boolean` in `session.ts` — `false` if either is empty or lengths differ, else `timingSafeEqual` of UTF-8 buffers.

- [ ] **Step 1: Tests**
  - `session.test.ts`: `sameToken('abc','abc')` true; `('abc','abd')` false; `('abc','abcd')` false without throwing; `('','')` false.
  - `router.test.ts`:
    - `the callback compares state with sameToken`: `vi.spyOn` the `session` module's `sameToken` (import the module namespace in `router.ts` so the spy takes effect, or `vi.mock('./session', …)` keeping the real implementation) → called once with `(query state, cookie state)` on a normal callback.
    - `re-login deletes the previous session`: sign in → `sid=t1`; callback again with `Cookie: oauth_state=<s>; sid=t1` → new `sid` ≠ `t1`; `sessions` row `sha256(t1)` gone (`ownerDb`); `/api/auth/me` with `t1` → 401.
    - `re-login keeps other browsers' sessions`: a second session for the same user (created via `createSession`) survives the re-login.
    - (pins) `re-login with an unknown sid still signs in` → 302 to `WEB/`, new `sid`.
    - `sign-in deletes expired sessions`: `createSession(id, user, now - 1 day)`; complete a callback; row gone.
    - `sign-in succeeds when session cleanup fails`: `vi.spyOn(db, 'deleteExpiredSessions').mockRejectedValue(new Error('x'))` (same module-namespace note) → 302 to `WEB/`, `sid` set, `console.warn` called with a message that contains no cookie or token value.
    - (pins) `state of a different length → 400` (cookie `abc`, query `abcd`); (pins) `repeated state param → 400` (already at `router.test.ts:88`, keep).
    - (pins) `error param clears oauth_state` (#80): `?error=access_denied&state=<s>` with matching cookie → redirect `/?signin=failed` and a `Set-Cookie` clearing `oauth_state`.
    - #80: parse `/api/auth/me` bodies with `Me.parse` in the tests at `router.test.ts:165` and `:223`.
- [ ] **Step 2:** Run `npm test -w apps/api -- auth` → non-(pins) tests FAIL.
- [ ] **Step 3:** In the callback: keep the `typeof state === 'string'` check, then `sameToken(state, expected)`. After `upsertGithubUser`: if `readCookie(req, SESSION_COOKIE)` → `deleteSession(sessionIdFor(old))`. After `createSession`: `await deleteExpiredSessions()` inside `try/catch`; on error `console.warn('Session cleanup failed:', message)` and carry on with the sign-in.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `fix: rotate sessions and compare OAuth state in constant time (#64, #80, #148)`. If over ~200 production lines, split `sameToken` (#80) from rotation/cleanup (#64, #148).

### Task 3: GitHub timeouts and `readCookie` edge cases (#64 rest)

**Files:** Modify `apps/api/src/auth/github-client.ts`, `apps/api/src/auth/session.ts`; Test `github-client.test.ts`, `session.test.ts`, `router.test.ts`.

**Interfaces — Produces:** `GithubOAuthConfig.timeoutMs?: number` (default `10_000`); both fetches pass `signal: AbortSignal.timeout(timeoutMs)`. `readCookie(req, name)` keeps its signature (tests pass `{ get: () => header } as unknown as Request`) and returns the first non-empty value, `undefined` if none.

- [ ] **Step 1: Tests**
  - `github-client.test.ts`: a `fetchFn` that rejects with `signal.reason` when its `signal` aborts and never resolves otherwise; `timeoutMs: 20` → `exchangeCode` rejects with an error named `TimeoutError`; same for `getUser`.
  - (pins) `router.test.ts`: `exchangeCode` rejecting with `new DOMException('t', 'TimeoutError')` → redirect `WEB/?signin=failed`.
  - `session.test.ts` `readCookie`: `sid=` → undefined; `sid=; sid=abc` → `abc`. (pins): header absent → undefined; `sid` (no `=`) → undefined; `sid=a; sid=b` → `a`; `xsid=a; sidx=b` → undefined; ` sid = abc ` → `abc`.
- [ ] **Step 2:** Run → the client timeout and the two empty-value cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `fix: time out GitHub calls and ignore empty cookies (#64)`.

### Task 4a: Logout Origin check (A2)

**Files:** Modify `apps/api/src/auth/router.ts`; Test `router.test.ts`.

- [ ] **Step 1: Tests**
  - `logout from another origin → 403`: signed in; `Origin: https://evil.example` → 403, `ApiError` code `unauthorized`; session row still present; no `Set-Cookie` for `sid`.
  - `logout with Origin: null → 403`, session untouched.
  - (pins) `Origin = WEB_ORIGIN → 204`, session gone; no `Origin` → 204; `Origin = WEB_ORIGIN` with no cookie → 204.
- [ ] **Step 2:** Run → the two 403 tests FAIL.
- [ ] **Step 3:** First lines of the logout handler: if `req.get('origin')` is defined and `!== webOrigin` (already normalised to `.origin` by startup) → `sendError(res, 403, 'unauthorized', 'Sign-out must come from the app')`. Why-comment: `SameSite=Lax` already blocks cross-site; this blocks same-site pages on other ports.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: reject cross-origin logout (#149)`.

### Task 4b: Pin cookie flags (A3)

**Files:** Test `router.test.ts` — extend the existing flag assertions at `router.test.ts:66-75` and `:188-195`, don't duplicate them.

- [ ] **Step 1:** (pins) With `createApp({ ...testDeps(), webOrigin, fakeAuth: false })`: `sid` has `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`; no `Secure` for `http://localhost:3000`, `Secure` for `https://askmydoc.example`. `oauth_state`: same, `Path=/api/auth/github`. The logout clear-cookie carries the same `Path`/`SameSite`.
- [ ] **Step 2:** Run → pass.
- [ ] **Step 3:** Full check; commit `test: pin auth cookie flags (#150)`.

### Task 5: R2 isolation suite — fake header (A4)

**Files:** Create `apps/api/src/isolation/setup.ts` (shared seeding, test-only helpers) and `apps/api/src/isolation/r2-isolation.test.ts`.

**Setup (in `beforeAll`, once; no per-test truncate — `truncateUserData` in `beforeAll` before seeding and in `afterAll`):**
- `startServer` as in `apps/api/src/ask/r3-answer.test.ts`, with its own `LocalFileStore` on a temp dir and a recording `FakeChatModel` whose script always answers `"The vault code is 4417."` quoting that exact sentence as its citation, and pushes every prompt it gets into `prompts: string[]`.
- Users `A`, `B` = `randomUUID()`. A uploads doc titled `Vault notes` with v1 `"The vault code is 4417."`, then v2 `"The vault code is 4417. Changed in spring."` (v2 active, v1 inactive and ready). B uploads doc `Garden` with `"Tomatoes need full sun."` (no word in common with the question).
- Helper `aSnapshot()`: A's `GET /api/documents/:a` body plus `storage_path` of A's two versions (`ownerDb` select) and `fileStore` existence of each.

- [ ] **Step 1: Tests**
  - `it.each` over every id-taking request, as B → 404, code `not_found`; then `expect(await aSnapshot()).toEqual(initial)` in the same test:
    `GET /:a`, `PATCH /:a {title:'x'}`, `PATCH /:a {state:'disabled'}`, `DELETE /:a/versions/:av1`, `POST /:a/versions/:av1/activate`, `POST /:a/versions` (file), `DELETE /:a` (last).
  - Mixed ids: `POST /:b/versions/:av1/activate`, `DELETE /:b/versions/:av1` → 404, snapshot unchanged.
  - `POST /:a/versions` as B leaves no new file in the file store (list the temp dir before/after) — rule 5.
  - `GET /api/documents` as B: only B's document; `JSON.stringify(body)` contains none of A's ids or `Vault notes`.
  - `POST /api/ask` as B, `What is the vault code?` → `AskResponse.parse` → `refused: true`, `citations: []`; and no entry added to `prompts` during B's call contains `4417` or `Vault notes`. Same question as A → `refused: false`, a citation to A's v2.
  - Route-list guard: parse `apps/api/src/documents/router.ts` for `router.(get|post|patch|delete)('<path>'` with a `:` param → the set of `(method, path)` must equal the shapes in the table above (6). Also assert `apps/api/src/ask/router.ts` has no `:` param route, so a new id route there fails the guard too.
- [ ] **Step 2:** `npm test -w apps/api -- isolation` → all pass. A failing case is a leak: open an issue (labels `bug`, `track-c` or `track-d`), mark the case `it.fails` with the issue number in its name, and report it to the user.
- [ ] **Step 3:** Full check; commit `test: R2 isolation suite over HTTP (#151)`.

### Task 6: R2 isolation — real session cookies (A4)

**Files:** Create `apps/api/src/isolation/r2-cookie.test.ts` (reuse `setup.ts`).

**Setup:** seed with the Task 5 helper (fake-header server). Then a second app on the same process DB pool: `createApp({ ...testDeps(), fakeAuth: false, fileStore: <the server's>, queue: <the server's> })`. (`startServer` can't disable fake auth: `NODE_ENV=test` forces it on.) Tokens via `createSession(sessionIdFor(t), userId, new Date(Date.now() + SESSION_TTL_MS))` for A and B.

- [ ] **Step 1: Tests** (all expected to pass)
  - B's cookie: `GET /api/documents/:a` → 404; `DELETE /api/documents/:a` → 404 and snapshot unchanged; `GET /api/documents` → only B's.
  - A's cookie: `GET /api/documents/:a` → 200 (proves the cookie path sets the right `userId`).
  - B's cookie plus `x-test-user-id: <A>` → still B's view (header ignored when fake auth is off).
- [ ] **Step 2:** Run → pass.
- [ ] **Step 3:** Full check; commit `test: R2 isolation with real session cookies (#151)`.

### Task 7: Wrap-up

- [ ] **Step 1:** `npm test && npm run typecheck && npm run lint`, show output.
- [ ] **Step 2:** Push; open PR to `master`: `Closes #64, Closes #80, Closes #148, Closes #149, Closes #150, Closes #151`; list the F sweep, `__Host-` and #147 as follow-ups. Don't merge.
