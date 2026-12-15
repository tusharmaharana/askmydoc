# Track C — Document lifecycle (AskMyDoc)

Date: 2026-12-14 · Status: draft · Builds on: `docs/specs/2026-12-11-foundation-design.md` (spec 0), `docs/specs/2026-12-13-walking-skeleton-design.md` (spec 1)

## Intent

Spec 1 lets a user upload a document once and ask about it. Track C makes documents live over time: upload a new version that takes over only once it is ready, roll back to an older one, switch a document off, rename it, and delete a document or an old version so that nothing derived from it is left anywhere (database, disk, Redis).

Two of spec 0's user requirements are C's: **R3** ("answers must never come from an old version") and **R6** ("when I delete something, it is gone"). Search already covers only `documents.active_version_id` of `active` documents (spec 1, `searchChunks`), so R3 holds as long as C keeps `active_version_id` and `state` right. R6 is C's to deliver end to end.

Success: every row of the C endpoints in spec 0's API table works with the fake `x-test-user-id` header. R3's acceptance test passes at the repo/search level with fakes (v1 "limit is 10", v2 "limit is 20" → search returns only v2; activate v1 → only v1; disable → nothing). R6's acceptance test passes: after a delete, no row in any table, no file on disk and no job in Redis refers to the deleted version or document.

## Goals

- `GET /documents/:id`, `PATCH /documents/:id`, `DELETE /documents/:id`, `POST /documents/:id/versions`, `POST /documents/:id/versions/:vid/activate`, `DELETE /documents/:id/versions/:vid`, `GET /documents/:id/versions/:vid/file` (#162), as in spec 0's API table.
- The remaining repo stubs implemented, with outcomes the routes can map to distinct HTTP answers (#31).
- Delete removes rows (cascade), files (after commit) and BullMQ jobs; refused with 409 while processing.
- Routes split one file per route under `documents/`.
- Pipeline and status writes that stay correct when several versions of one document exist and when a job is redelivered or outlives its timeout (#65 part 1, #67, #69).
- Tests for every rule below, with fakes (rule 7). Delete tests per rule 5.

## Non-goals

| Not in track C | Where |
|---|---|
| Versions UI, document detail page | E |
| Parsing PDF/DOCX/MD (version upload accepts what upload accepts; today TXT) | B |
| Retrieval changes; the R3 *answer* test with a chat model | D (C proves it at search level) |
| Job cancellation on timeout (#65 commit 2, `JobHandler` gets an `AbortSignal`) | deferred, needs a core interface change |
| Orphan file sweep (#32 second half) | deferred: needs `FileStore.list` and a boot hook in `server.ts` |
| Shutdown exit code (#76), queue close/drain edge cases (#77) | spec F (relabel), deferred |
| Account deletion, backups | `Later` |

## Anti-goals

- A delete that reports success while a file, row or Redis job for the version remains (other than the logged post-commit file-delete failure below).
- An answer from a version the user didn't make active, or from a disabled document.
- An active version shown as `failed`, or a `failed` version that is active.
- Breaking the fake `x-test-user-id` mode: every C API test authenticates with it.
- Editing a path C doesn't own (see "Shared changes").

## Constraints

- Ownership (spec 0): C writes `apps/api/src/documents/**`, `packages/core/src/pipeline/**`, `packages/db/src/repos/documents.ts`, `repos/versions.ts`, `repos/chunks-write.ts`. Repo files are re-exported by `export *`, so new repo functions need no index change.
- Hard rules 1 (all through repos, `withUser`, 404 never 403), 5 (delete means gone, with tests), 7 (fakes, inline queue).
- Schema is fixed: `documents.active_version_id` with the composite `set null` FK and the trigger that rejects deleting the active version unless the document itself is being deleted; child tables cascade.

## Decisions

### Shared changes (decided by the user, made outside C's lane)

C does not edit these. Each is an issue (`track-c`, `chore`) that C's dependent issues wait on; the user decides who makes it (a spec 0 follow-up).

- **S1 — `JobQueue.removeJobs(versionId): Promise<void>`** in `packages/core` (`interfaces`/`queue/job-queue.ts`). `BullJobQueue` implements it by removing the job (existing `removeVersionJobs`) **and then deleting every event-stream entry that carries the version id** (`XRANGE` over the capped stream, `XDEL` the matches; removing a job itself writes a `removed` event with the id, so this step runs last). User's decision: the id is gone from Redis when the delete returns, not eventually. The in-process queue drops any waiting job for that version. Lets the delete route clear Redis through `AppDeps.queue` without touching `app.ts`.
- **S2 — `ErrorCode` gains `processing`** in `packages/shared/src/errors.ts`, so "still processing, try later" (409 `processing`) is distinct from "can't do that to the active version" (409 `conflict`). Spec 1 already named the code.
- **S3 — #71: BullMQ event streams don't keep version ids.** `BullJobQueue` creates its `Queue` with `streams: { events: { maxLen: <small, e.g. 100> } }` (builder's number), so S1's scan stays cheap and ids from jobs that were never deleted (completed ones) don't linger either. Test (Redis-gated, with S1): right after `removeJobs`, no Redis key or stream entry contains the version id. Lives in `packages/core/src/queue/`, not C's.

- **Test-only lane exception (user delegated test decisions; tracks A–E run sequentially, so no other session edits these files meanwhile):** the C issue that breaks them may edit, in the same commit, (a) test helpers that move a version `pending → ready` directly (`packages/db/src/repos/search.test.ts`, `apps/api/src/ask/router.test.ts`, `packages/db/src/repos/documents.test.ts`), changing them to `pending → processing → ready`, and (b) `packages/db/src/repos/stubs.test.ts`, removing the names it implements. No production file outside C's lane.

### Repo functions (C's files)

All open `withUser(userId, …)` themselves; docstrings say so (#31). Outcomes are tagged unions so routes never guess.

`documents.ts`
- `getDocument(userId, documentId)` → `Document | null`.
- `getDocumentDetail(userId, documentId)` → `{ document, activeVersion, latestStatus, versions } | null`, or the route composes it from `getDocument` + `listVersions` (builder's call).
- `updateDocument(userId, documentId, { title?, state? })` → `Document | null`: one `update`, bumps `updatedAt`. Replaces the `renameDocument` / `setDocumentState` stubs (they stay only if something else uses them; nothing does today, so they're removed).
- `deleteDocument(userId, documentId)` → `{ outcome: 'deleted'; storagePaths: string[]; versionIds: string[] } | { outcome: 'not_found' } | { outcome: 'processing' }`. In one transaction: lock the document row (`for update`), refuse if any version is `pending`/`processing`, collect paths and ids, delete the document (cascade removes versions, pages, chunks; the trigger allows it).

`versions.ts`
- `listVersions(userId, documentId)` → versions with `isActive`, active first, then `versionNo` desc.
- `makeVersionActive(userId, documentId, versionId)` (new, for the manual route) → `'activated' | 'not_found' | 'wrong_document' | 'not_ready'` (#31). Version not found for this user → `not_found`; found under another of the user's documents → `wrong_document`; not `ready` → `not_ready`. Activating the already-active version → `activated` (idempotent).
- `deleteVersion(userId, documentId, versionId)` → `{ outcome: 'deleted'; storagePath } | 'not_found' | 'wrong_document' | 'active' | 'processing'` (#31: takes the document id). Locks the document row so it can't race an activation.
- **Guarded status writes** (#65 part 1, #69): `setVersionStatus` becomes compare-and-set. Allowed transitions: `pending → processing`, `processing → processing` (retry), `processing → ready`, `pending|processing → failed`. Anything else returns false and writes nothing; in particular `failed` never lands on a `ready` version, and `ready` never on a `failed` one. Its return stays `boolean` (false = not found *or* transition refused), so `ProcessVersionDeps` is unchanged. An unconditional writer is not kept.
- `createVersion` exists (spec 1).
- `getVersionPages` stays a stub unless a C issue needs it (reembed reads pages itself).

### Activation rules (pipeline, `packages/core/src/pipeline/`)

- **Highest version number wins (user's decision).** Automatic activation by the pipeline, for a fresh run *and* for a redelivered job of a version already `ready` (#67), happens only if the document has no active version or the version's `versionNo` is higher than the active version's. Finish order doesn't matter, so a retried, timed-out or rescanned older upload never takes over from a newer one (R3), and a run that died between `ready` and activate still takes over on redelivery.
- The check and the update happen in one statement or transaction, so two runs can't race past it. This is the existing repo `activateVersion(userId, documentId, versionId): Promise<boolean>`, which keeps its name and signature (false = not found, not ready, or superseded) and gains the version-number check. Reason: `apps/api/src/server.ts` (not C's lane) wires it into `ProcessVersionDeps`, so keeping its shape lets the guard reach the running app without a wiring change. The manual route uses the new `makeVersionActive`, which has no version-number check (rollback).
- Accepted consequence: if the user rolls back to v1 while v2 is still processing, v2 takes over when it becomes ready; the user rolls back again. Pinning a rollback would need a schema column and is not in scope.
- Any outcome but `activated` in the pipeline means another version won; the pipeline stops without error.
- `markVersionFailedAfterRetries` uses the guarded write, so a final failure after a timed-out run already made the version `ready` is a no-op (#65 scenario).
- A new version's failure leaves the previous active version untouched (spec 0 rule 2).
- Disabling a document doesn't stop its jobs; versions still become ready and active, and the document stays disabled (not searched) until enabled.

### Routes (`apps/api/src/documents/router.ts`, split into files under `documents/` as it grows)

All behind `requireUser`; every id param is validated as a uuid (non-uuid → 404, same as not found, never a 500).

| Route | Behaviour |
|---|---|
| `GET /:id` | `DocumentDetail` (versions active first, then newest). Not found → 404. |
| `PATCH /:id` | Body: at least one of `title`, `state`, parsed by composing the shared `RenameDocumentBody` and `SetDocumentStateBody` as partials in the route (no shared change); unknown keys ignored; empty → 400 `validation`. Both fields applied atomically in one `updateDocument` (#33). → 200 `DocumentDetail`. |
| `DELETE /:id` | `deleteDocument` → `processing` → 409 `processing`; `not_found` → 404; `deleted` → delete each file, then `queue.removeJobs` for each version id → 204. |
| `POST /:id/versions` | Multipart `file`, same validation as create (shared helper extracted from the create route: size 413, type 415, malformed multipart 400 per #72). Document not found → 404 (the stored file is deleted). Store file under a new version id → `createVersion` → `enqueue`; enqueue failure → guarded `failed` write + 503 `queue_unavailable` (#69). → 201 `DocumentDetail`. Allowed while another version is processing; the document's current active version keeps answering. |
| `POST /:id/versions/:vid/activate` | `activated` → 200 `DocumentDetail`; `not_found` → 404; `wrong_document` → 404 (the pair doesn't exist for this user; #31 suggested 400, 404 chosen since a version under another document is "not this document's version" and leaks nothing); `not_ready` → 409 `conflict`. Works on a disabled document (it only changes which version would be searched). |
| `DELETE /:id/versions/:vid` | `deleted` → delete file, `removeJobs` → 204; `not_found`/`wrong_document` → 404; `active` → 409 `conflict`; `processing` → 409 `processing`. |
| `GET /:id/versions/:vid/file` | `getVersion`; missing or `documentId` ≠ `:id` → 404; file missing in the store (`ENOENT`) → 404. Any status. → 200 with the exact stored bytes, `Content-Type` = stored mime (no charset added), `Content-Disposition: inline; filename="<ASCII fallback without quotes, backslashes, CR/LF>"; filename*=UTF-8''<RFC 5987>`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`. For the web viewer (#162). |

### Delete order and failure handling (#32 first half)

1. Repo transaction deletes rows and returns storage paths + version ids (commit).
2. Delete files. A failure is logged with the version id only (never the path's user id beyond what's needed, never content) and does not fail the request: the rows are gone, so the user's data is no longer reachable, and the leftover file is what the deferred sweep will remove.
3. `queue.removeJobs(versionId)` for each version. Only failed jobs can exist here (no pending/processing versions, `removeOnComplete`), so nothing is locked. A Redis failure is logged and doesn't fail the request; the failed job expires within 24 h by `removeOnFail` / `cleanFailedJobs`.

DB-error log (#72 "also"): the documents routes catch their own unexpected errors (a wrapper inside `documents/**`), log a generic message with the error class and code only, never the query, and answer 500 `internal`; `middleware/error-handler.ts` (not C's) is untouched.

### Malformed multipart (#72)

A body busboy can't parse (bad boundary, truncated) → 400 `validation` with the contract error shape, for both upload routes. Today non-Multer errors fall through to 500.

## Testing (rule 7: fakes, inline queue, `LocalFileStore` on a temp dir, `x-test-user-id`)

- **Repo (DB tests):** each outcome of `activateVersion`, `deleteVersion`, `deleteDocument`, `updateDocument`; every allowed and refused status transition; another user's ids → `not_found` everywhere.
- **R6 / rule 5:** after document delete and after version delete: zero rows in `documents` / `document_versions` / `version_pages` / `chunks` for the ids (raw SQL via `ownerDb`), file absent, `removeJobs` called with each version id (spy on the in-process queue); Redis-gated variant with `BullJobQueue`: no key or stream entry contains the version id (S3).
- **409:** document with a `pending` version and with a `processing` version → 409 `processing`, nothing deleted; same for the version route; active version → 409 `conflict`.
- **R3 (search level):** v1/v2 scenario through the API with `FakeEmbedder`, then `searchChunks` returns only the active version's chunks; activate v1 → only v1; disable → none; re-enable → back.
- **Pipeline:** redelivered ready job with a newer active version → no change (#67); older version finishing after a newer one (retry) → newer stays active; redelivered ready job with an older active version → takes over; no active version → activates; final failure after `ready` → stays ready and active (#65 scenario); new version fails → old stays active.
- **Routes:** each row of the table, PATCH with both / one / none, non-uuid ids → 404, malformed multipart → 400, version upload enqueue failure → 503 + `failed`, version upload to another user's document → 404 and no file left.
- **Fake auth:** all of the above use `x-test-user-id`; a request without it → 401.

## Issues decided

| Issue | Decision |
|---|---|
| #31 | In: tagged outcomes (via new `makeVersionActive`; `activateVersion` keeps its boolean shape for the pipeline wiring), `deleteVersion` takes document id, docstrings. `wrong_document` → 404 (not 400). |
| #32 | Split: post-commit file delete in; orphan sweep → new deferred issue (needs `FileStore.list`, boot hook). |
| #33 | PATCH part in (atomic, empty → 400). Title truncation already done in spec 1. |
| #65 | Commit 1 (guarded writes) in; commit 2 (cancellation) stays deferred. |
| #67 | In. |
| #69 | In (version upload route and create route both use the guarded write). |
| #71 | In as shared change S3. |
| #72 | In. |
| #76, #77 | Not C's lane: relabel `spec-f`, stay deferred. |

## Approaches considered

- **Where rules are enforced:** route checks then acts (racy: a job can start between check and delete) vs. DB trigger/FKs alone (cover only the active version, raise generic errors) vs. **repo transaction with a document-row lock returning tagged outcomes** (chosen: race-free, maps cleanly to HTTP).
- **Removing Redis jobs:** widen `AppDeps` with the Bull queue (touches `app.ts`, `server.ts`) vs. **add `removeJobs` to `JobQueue`** (chosen by user, S1).
- **409 code:** reuse `conflict` (UI would have to branch on message) vs. **add `processing`** (chosen by user, S2).
- **Automatic activation:** last to finish wins (breaks R3 on retries) vs. pin manual rollbacks (schema change) vs. **highest version number wins** (chosen by user).
- **Redis event entries:** eventually gone through the stream cap vs. **removed by `removeJobs` before delete returns** (chosen by user).
- **Orphan sweep:** request `FileStore.list` now vs. **post-commit delete only, sweep deferred** (chosen by user).

## Left to the builder

Exact SQL for locking and outcome detection; whether `GET /:id` is one repo query or two; file split inside `documents/`; S3's `maxLen` value; log wording.
