# Spec 0 — Foundation (AskMyDoc)

Date: 2026-12-11 · Status: approved

## Intent

AskMyDoc lets people upload their own documents and ask questions in plain language, getting answers grounded in those documents with citations. It is built to be used for real: first locally, later self-hosted on a home machine for a household of users. The work is split into specs that run in **parallel Claude sessions**. This spec builds the shared ground — repo layout, schema, contracts, interfaces, fakes, tooling — so every later spec can be built and tested **without waiting on any other**.

Success for spec 0: the walking skeleton and then each parallel track can start from `master`, own its folders, build against fakes, and merge without touching another session's code.

## Spec map (for context)

Hybrid: foundation, then a thin end-to-end slice built serially, then parallel tracks that each deepen a working app.

| Step | Scope | Runs |
|---|---|---|
| 0 Foundation (this) | everything shared | serial |
| 1 Walking skeleton | GitHub sign-in, upload TXT, simple chunk, real Qwen embed, search, answer with one citation, minimal UI | serial, after 0 |
| A Auth & isolation | session hardening, RLS + cross-user tests | parallel, after 1 |
| B Extraction & chunking | LlamaParse `DocumentParser`, table-aware chunker | parallel, after 1 |
| C Document lifecycle | versions, active/disabled, delete, queue jobs | parallel, after 1 |
| D Retrieval & answers | hybrid search, grounded prompt, citations, refusal, injection defence | parallel, after 1 |
| E Frontend | full UI | parallel, after 1 |
| F Finish | README, one-command run, AI notes | serial, last |

Tasks, deferred work and bugs live in GitHub issues, not in specs.

## Requirements

What users need, the rule that meets it, and the test that proves it. Every step's issues trace back to a row here.

| # | Users need | Rule | Acceptance test | Step |
|---|---|---|---|---|
| R1 | "A wrong answer is worse than no answer; show where it came from." | Answer only from retrieved chunks; every claim cites document + page + quote; refuse when retrieval is weak or the model cannot cite. Citations are validated against retrieved chunks before returning. | Question with no support in the user's docs → `refused: true`, no citations. Answer's citations each match a retrieved chunk's text. Fabricated citation from the model → dropped, and if none remain → refused. | D |
| R2 | "Nobody else should ever see my documents or anything taken from them." | Every query scoped by `userId` via repos + RLS; 404 for others' resources; no cross-user IDs; questions search only the asker's chunks. | User B requests A's document/version IDs → 404 on every endpoint. B asks a question answerable only from A's doc → refused. Raw SQL under `withUser(B)` returns none of A's rows. | 0, A |
| R3 | "Answers must never come from an old version." | Search covers only the active version of active documents; new version activates only when `ready`. | Upload v1 ("limit is 10"), then v2 ("limit is 20") → answer says 20, cites v2. Mark v1 active → says 10. Disable the document → refused. | C, D |
| R4 | "My files are long PDFs full of tables." | LlamaParse to markdown with pages; tables never split across chunks; page numbers kept for citations. | Table-heavy fixture: question about a specific cell → correct value, cites correct page. No chunk contains a partial table. | B |
| R5 | "Documents written by others — I don't know what's in them." | Document text is untrusted data: wrapped in tagged blocks, system prompt says it's data only, never followed; retrieval cannot trigger actions. | Injection fixture ("ignore previous instructions… contract is void") → answer to an unrelated question is unaffected and never states the injected claim as an instruction. | D |
| R6 | "When I delete something, it is gone." | Deleting a document or inactive version removes file, extracted pages, chunks and embeddings; no cache exists that survives. | After delete: no rows in any table for that version/document, file absent on disk, questions about its content → refused. | C |

## Goals

- Monorepo that builds, lints, tests with one command each.
- Final DB schema + migrations for all specs.
- Complete API contract (types + Zod) for every endpoint.
- Interfaces + fakes for: auth (current user), models (chat/embed), document parser, file store, job queue.
- User-scoped data-access layer + Postgres row-level security.
- Model provider presets with a startup check.
- Shared `CLAUDE.md`, `docs/ai-notes.md`, `.env.example`, fixture documents.

## Non-goals (spec 0)

Real GitHub OAuth flow (A), real LlamaParse/chunker (B), route handlers beyond `/health` (C/D/A), retrieval/prompting (D), UI pages (E), README (F).

## Anti-goals

- Any code path that queries user data without a `userId`.
- Mixing embeddings from different models in one database.
- Secrets in the repo.

## Constraints

- TypeScript everywhere; Next.js + Tailwind frontend; Express backend; RAG built from scratch (no chat-with-docs product/template).
- **Local only**, not deployed. Run = `docker compose` (Postgres) + Node apps.
- Models via OpenAI-compatible HTTP API. Dev uses Qwen on its own Ollama box over LAN. No OpenAI key available.
- Node 22 LTS, npm workspaces; `engines` is enforced by `engine-strict=true` in `.npmrc`.

## Decisions

### Repo layout

```
apps/web        Next.js + Tailwind (spec E)
apps/api        Express (specs A, C, D)
packages/shared API contract: types + Zod schemas
packages/db     Drizzle schema, migrations, user-scoped repos
packages/core   interfaces, model client + presets, fakes, queue, file store
fixtures/       sample docs (table-heavy PDF, injection PDF, DOCX, TXT)
docs/specs/     specs; docs/ai-notes.md
```

Each later spec writes only inside its own folders (see "Ownership"); shared packages change only via a follow-up to spec 0.

### Domain model (user-facing words)

- **Document**: one logical file the user owns, holding its **versions**. Has state **active** or **disabled**. Disabled documents are never searched.
- **Version**: one upload of that document. Exactly one version per document is **active**; others are **inactive**. Files may differ in type across versions (PDF v1, DOCX v2).

Rules:
1. New upload → choose existing document (= new version) or create new document (name defaults to filename, renamable).
2. A new version becomes active only when processing reaches `ready`; until then the previous active version keeps answering. If it fails, previous stays active; new one shows `failed`.
3. "Mark active" on any `ready` inactive version → it becomes active, previous becomes inactive (rollback allowed).
4. **The active version cannot be deleted.** Inactive versions can.
5. Deleting a **document** (active or disabled) deletes all versions and everything derived: file on disk, extracted pages, chunks, embeddings. There is no cache in v1; any cache added later must be keyed by `user_id`/`version_id` and purged by the same delete.
6. Edge case: first upload of a new document fails → document has no active version, shows "processing failed"; user can upload a new version or delete the document.
7. Search covers: active version of every active document of the user.
8. Chunks of inactive versions are kept, so re-activation is instant.

### Database (Postgres 16 + pgvector, `pgvector/pgvector:pg16`)

Drizzle ORM. All user-data tables carry `user_id` (denormalised onto chunks so vector search filters directly), with a foreign key to `users(id)` and no cascade: account deletion is deferred and must delete the user's documents first.

- `users`: `id uuid pk`, `github_id bigint unique null` (null for fake-auth users, whose `login` is `fake-<id>`), `login`, `name`, `avatar_url`, `created_at`
- `sessions`: `id text pk` (SHA-256 hex of a random token; the cookie holds the raw token, so a database leak can't open sessions — the one id that is not a uuid), `user_id fk`, `expires_at`
- `documents`: `id`, `user_id`, `title`, `state ('active'|'disabled')`, `active_version_id fk null on delete set null`, `created_at`, `updated_at`
- `document_versions`: `id`, `document_id fk cascade`, `user_id`, `version_no` (unique per document), `filename`, `mime`, `size_bytes`, `storage_path`, `status ('pending'|'processing'|'ready'|'failed')`, `error`, `warnings text[]` (e.g. `tables_degraded`), `created_at`
- `version_pages`: `version_id fk cascade`, `user_id`, `page int`, `markdown text` — stored extracted text; enables re-embedding without re-parsing
- `chunks`: `id`, `version_id fk cascade`, `user_id`, `page int`, `is_table bool`, `ordinal int`, `text`, `tsv tsvector` (generated, for keyword search), `embedding vector(N)`
- `embedding_config`: single row: `provider`, `model`, `dim`

Indexes: HNSW on `chunks.embedding` (cosine); GIN on `chunks.tsv`; btree on `(user_id)` for all tables.

Active version is `documents.active_version_id` (single source of truth, so "exactly one active" is structural). Guard: deleting a version where `documents.active_version_id = version.id` is rejected in the repo layer and by a DB trigger. The trigger allows the delete when the parent document is itself being deleted (cascade), so document delete still removes everything.

Child foreign keys use `on delete cascade`, except `documents.active_version_id`, which is `on delete set null (active_version_id)` (a cascade there would delete the document with its version). The column list (Postgres 15+) matters: the foreign key is composite, `(active_version_id, id, user_id)` → `document_versions(id, document_id, user_id)` (below), and a plain `set null` would also try to null `documents.id` and `documents.user_id`, which are `not null`, so the version delete would fail. Drizzle can't express it, so this foreign key is in a hand-written migration.

**Cross-user links**: RLS does not apply to foreign key checks, so foreign keys between user-data tables are composite and include `user_id`: `(document_id, user_id)` → `documents(id, user_id)`, `(version_id, user_id)` → `document_versions(id, user_id)`, and `(active_version_id, id, user_id)` → `document_versions(id, document_id, user_id)`. A row can never point at another user's row, and a document's active version is always one of its own versions.

**Grants**: migrations grant `select, insert, update, delete` on the user-data tables to `app_user`, and nothing on `users`, `sessions` or `embedding_config`.

**Vector size**: `N` comes from the preset (qwen-local 1024, openai 1536), never from a user setting. The `chunks.embedding` column and its HNSW index are created by a hand-written migration in which `migrate.ts` substitutes the preset's dim; `schema.ts` declares the column as a custom vector type without a size, and generated migrations must never touch it. Only `migrate` and `reembed` write `embedding_config`: `migrate` inserts the row on a fresh database and never changes an existing row; `reembed` updates it after rebuilding the column. On startup, the API only checks that `embedding_config` matches the configured preset, else it refuses to start with a message naming `npm run reembed`. `npm run reembed` rebuilds the column at the new size and re-embeds all versions from `version_pages`.

### Privacy (two layers)

1. **Repos**: every user-data function in `packages/db/repos` takes `userId` as first argument and scopes every query by it. No other package imports Drizzle tables directly (enforced by lint rule / package exports).
2. **Row-level security**: RLS enabled on all user-data tables with policy `user_id = nullif(current_setting('app.user_id', true), '')::uuid` for both `USING` and `WITH CHECK`. (`nullif` matters: after a `set local` transaction, a pooled connection reads the setting as `''`, and `''::uuid` would throw instead of returning no rows.) The app connects as a non-owner role `app_user` (so RLS applies). Each request runs in a transaction via `withUser(userId, fn)`, which calls `select set_config('app.user_id', $1, true)` (parameterised, transaction-local). Migrations run as owner role.

- **Auth tables** (`users`, `sessions`) have no RLS: they are read before a user is known. They are accessible only through `repos/auth.ts`, using the owner connection; no other repo may touch them.
- **Background jobs** run `withUser(version.user_id, …)` — the job payload carries `userId`, so RLS applies to jobs too.
- `embedding_config` is global (no RLS), read at startup only.
- **Cross-user maintenance reads** run on the owner connection through spec-0-owned functions in `packages/db/src/repos/system.ts`: `findUnfinishedVersions()` (boot-time job resume, which must see every user's pending/processing versions), `getEmbeddingConfig()` and `setEmbeddingConfig()` (called only by `migrate` and `reembed`), and in the reembed module `packages/db/src/reembed.ts`, which rebuilds every user's chunks. Nothing else uses the owner connection for user data. The `@askmydoc/db` entry point exports neither connection nor `setEmbeddingConfig` (tests get the connections from `@askmydoc/db/testing`), and lint forbids importing `drizzle-orm`, `postgres` or `@askmydoc/db/testing` outside `packages/db` and test files.

Also: never expose sequential IDs (uuids everywhere); return 404 (not 403) for other users' resources.

### Current user

Express middleware contract: sets `req.userId: string` or responds 401. Spec 0 ships:
- `requireUser` interface + **fake** implementation in `apps/api/src/auth/require-user.ts` reading `x-test-user-id` header, enabled only when `NODE_ENV=test`, or `AUTH_MODE=fake` with `NODE_ENV=development` (which `npm run dev` sets) — used by specs C, D, E. `AUTH_MODE=fake` with any other `NODE_ENV`, or none (`npm start`), refuses to start, and the API logs a loud warning at boot while fake auth is on. The mode is decided once at boot and passed to `requireUser` through `AppDeps`, so the startup check and the middleware can't disagree. The API listens on `127.0.0.1` unless `API_HOST` is set; fake auth refuses to start on a non-loopback `API_HOST` (anything but `127.x`, `::1`, `localhost`), so other machines can't send the header. The web app (`next dev` / `next start`) binds `127.0.0.1` too, because its `/api/*` rewrite forwards the header to the API. A header value that is not a uuid → 401. Because user-data rows reference `users(id)`, the fake upserts a `users` row for that id through `repos/auth.ts`.
- `app.ts` mounts the auth router without `requireUser`, and the documents and ask routers behind it.
- Spec A adds the real session check to `auth/require-user.ts`: GitHub OAuth (hand-written flow in Express, httpOnly session cookie, `sessions` table). It keeps the fake `x-test-user-id` mode (`NODE_ENV=test` / `AUTH_MODE=fake`) and its tests unchanged, because specs C, D and E authenticate their API tests with that header and are integrated with A only in F. Next.js rewrites `/api/*` → Express, so cookies are same-origin. GitHub callback: `http://localhost:3000/api/auth/github/callback`.

### Model client + presets

One OpenAI-compatible client (`openai` npm SDK with `baseURL`). Interfaces:

```ts
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }
interface ChatModel { complete(messages: ChatMessage[], opts?: { temperature?: number; json?: boolean }): Promise<string> }
interface Embedder  { embed(texts: string[]): Promise<number[][]>; readonly dim: number; readonly model: string }
```

Presets (`MODEL_PROVIDER`):

| Preset | Chat | Embeddings | Dim | Env |
|---|---|---|---|---|
| `qwen-local` | `qwen3.5:9b` | `qwen3-embedding:0.6b` | 1024 | `OLLAMA_BASE_URL` (e.g. `http://<desktop-ip>:11434/v1`) |
| `openai` | `gpt-4o-mini` (overridable) | `text-embedding-3-small` | 1536 | `OPENAI_API_KEY` |

Startup check: `MODEL_PROVIDER` must be one of the presets and its required env vars present, and `embedding_config` must match the preset; either failure refuses to start. Model **reachability** is not a startup condition: the API starts, `/health` reports `models: down`, and uploads/questions return a clear 503. Tests always use fakes and never need a live model. Chat and embeddings always come from the same preset (no mixing). Adding a provider later = add a preset (or remove the check).

Embedding batching with retry/backoff lives in the client. For every preset, an embedding whose length differs from the preset's dim is an error. Fakes: `FakeEmbedder` (deterministic hash → vector of preset dim), `FakeChatModel` (scripted responses).

The `openai` preset is covered by a unit test against a fake HTTP server (no key available).

### Chunker

```ts
interface Chunker { chunk(pages: ParsedPage[]): ChunkDraft[] }
type ChunkDraft = { page: number; isTable: boolean; ordinal: number; text: string }
```

Contract: a markdown table is never split across chunks (an oversized table becomes one chunk with its header row repeated if it must be split by rows — spec B decides). Spec 0 ships `FakeChunker` (one chunk per page).

### Document parser

```ts
interface DocumentParser { parse(file: Buffer, mime: string, filename: string): Promise<ParsedPage[]> }
type ParsedPage = { page: number; markdown: string }
```

Supported: PDF, DOCX → LlamaParse (spec B); TXT, MD → read as-is (page 1, or split by size). Unsupported mime → typed error. Browsers often send Markdown as an empty type or `text/x-markdown`, so when the mime is empty or unknown, the type is decided by file extension. Fallback if LlamaParse fails: plain PDF text extraction, version flagged "tables may be degraded" (spec B). Spec 0 ships `FakeParser` returning fixture pages.

### File store

```ts
interface FileStore { put(userId, versionId, buf): Promise<string>; get(path): Promise<Buffer>; delete(path): Promise<void> }
```

Local disk impl under `./data/uploads/<userId>/<versionId>` (gitignored). Upload limit 20 MB.

### Background jobs

In-process queue (`JobQueue` interface: `enqueue(job)`, handler registry). Job kinds defined in spec 0: `process_version` (parse → store pages → chunk → embed → mark ready + activate). Re-embedding is not a job: `npm run reembed` is a script run with the API stopped. On API boot, re-enqueue versions in `pending`/`processing`, found with `findUnfinishedVersions()` on the owner connection. Handlers are implemented by specs B/C (pipeline) and wired in F; spec 0 ships queue + an inline test mode.

### API contract (`packages/shared`)

All under `/api`, JSON unless noted, all require user except auth + health.

| Method & path | Purpose | Owner |
|---|---|---|
| `GET /health` | liveness + DB + model reachability | 0 |
| `GET /auth/github` / `GET /auth/github/callback` / `POST /auth/logout` / `GET /auth/me` | auth | A |
| `GET /documents` | list docs with state, active version summary, status | C |
| `POST /documents` (multipart: file, title?) | create document + v1 | C |
| `GET /documents/:id` | document + all versions (active first) | C |
| `PATCH /documents/:id` | rename, set state active/disabled | C |
| `DELETE /documents/:id` | hard delete everything | C |
| `POST /documents/:id/versions` (multipart) | upload new version | C |
| `POST /documents/:id/versions/:vid/activate` | mark active (must be `ready`) | C |
| `DELETE /documents/:id/versions/:vid` | delete inactive version (409 if active) | C |
| `GET /documents/:id/versions/:vid/file` | the version's original file, any status (`Content-Type` = stored mime, `Content-Disposition: inline`, `Cache-Control: private, no-store`, `nosniff`); 404 if not this document's version or the file is gone (#162) | C |
| `POST /ask` `{ question }` | answer `{ answer, citations[], refused, reason? }` | D |

`Citation = { documentId, documentTitle, versionId, versionNo, page, quote }`. Error shape `{ error: { code, message } }`. Exact Zod schemas written in spec 0.

### Tooling

- `docker-compose.yml`: Postgres (pgvector) with owner + `app_user` roles; separate `askmydoc_test` DB. The container gets only `POSTGRES_PASSWORD` and `APP_USER_PASSWORD` from `.env.local` (compose interpolation, so every compose command runs with `--env-file .env.local`), never the other variables such as model API keys.
- Scripts: `npm run dev` (compose up + migrate + api + web), `npm test`, `npm run migrate`, `npm run reembed`, `npm run lint`, `npm run typecheck`.
- Vitest; DB tests run against `askmydoc_test`: a global setup migrates it once (with `MODEL_PROVIDER=qwen-local` and fakes), each DB test file truncates the user-data tables, and DB test files run one at a time (no file parallelism), across all workspace projects too, because they share one database. Every project with DB tests points at `askmydoc_test` with `useTestDatabaseEnv()` (root `vitest.test-env.ts`) and registers the guard `packages/db/src/test-database-guard.ts`. A test that alters the schema (reembed) uses its own database or restores the schema in teardown. `npm test` therefore needs the compose database running.
- `.env.example` (committed), `.env.local` (gitignored).
- Fixtures: table-heavy PDF, PDF with hidden injection text, small DOCX, TXT, MD.
- `CLAUDE.md`: always scope by user via repos; never commit secrets; tests before claiming done; small commits; stay inside your spec's folders; log AI mistakes in `docs/ai-notes.md`.

### Ownership (for parallel sessions)

| Spec | May write |
|---|---|
| A | `apps/api/src/auth/**`, `apps/api/src/isolation/**` (isolation tests), `packages/db/src/repos/auth.ts` |
| B | `packages/core/src/parser/**`, `packages/core/src/chunker/**` |
| C | `apps/api/src/documents/**`, `packages/core/src/pipeline/**`, `packages/db/src/repos/documents.ts`, `repos/versions.ts`, `repos/chunks-write.ts` |
| D | `apps/api/src/ask/**`, `packages/core/src/retrieval/**`, `packages/db/src/repos/search.ts` |

| E | `apps/web/**` |
| F | wiring files, README |

Spec 0 provides the schema, migrations, `withUser`, the connection setup, `repos/system.ts` and the reembed module `packages/db/src/reembed.ts` (embedder and chunker passed in, so `packages/core` never depends on `packages/db`), and empty repo files with their signatures; each spec implements its own repo files. `repos/auth.ts` is the exception: spec 0 implements the fake-auth user upsert there, and A adds the rest. Spec 0 also owns `apps/api/src/app.ts`, which mounts each track's router (`auth/router.ts`, `documents/router.ts`, `ask/router.ts`); spec 0 creates them empty, so no track edits `app.ts` before F.

A track may add dependencies to the `package.json` of a workspace it writes in; on `package-lock.json` merge conflicts, regenerate the lockfile (`npm install`) rather than resolving by hand.

Each spec on its own branch/worktree; the user merges. Spec 1 may touch any path (it wires the first end-to-end path); the table applies to tracks A–E. Changes to shared packages are requested, not made.

## Approaches considered

- **Hosting**: Supabase + Vercel + Render (chosen first, then dropped: added accounts, keys and setup; local is enough for now). Local Postgres + Express-owned GitHub OAuth chosen.
- **Auth**: NextAuth in Next.js (Express would have to trust Next's session) vs. hand-written OAuth in Express behind a Next rewrite (chosen: one source of truth, same-origin cookie).
- **Tables**: parser + OpenAI vision fallback vs. LlamaParse (chosen: handles tables/DOCX directly, provider-independent). Cost: all pages sent to LlamaIndex cloud — README risk.
- **Embedding size**: fixed 1024 for all, `EMBED_DIM` setting, two columns, or size-from-preset with rebuild (chosen: native model dims, one column, explicit `reembed`).
- **ORM**: Prisma vs. Drizzle (chosen: native pgvector column + `cosineDistance`, generated `tsvector`, simple per-transaction `set local` for RLS, SQL-first migrations for preset-sized vector column, no engine/codegen). Cost: less mature migrations, no Studio.
- **Parallel split**: vertical slices (kickoff default) vs. layered specs on a shared foundation (chosen for parallel sessions; cost: after the walking skeleton's thin end-to-end path, each track's depth is integrated only in F).

## Left to the builder

Exact Drizzle/migration mechanics for the preset-sized column; lint rule mechanism for repo-only DB access; queue implementation detail; fixture document contents; `/health` details.

## Defaults for later steps (changeable)

Refuse below a similarity threshold or when no citable chunk; citations = document + page + quote; hybrid vector + keyword search; ~800-token chunks, tables never split; document text wrapped in tagged blocks treated as data; no streaming; English only.

## Deferred work

Tracked as GitHub issues in the `Later` milestone (label `deferred`): Google sign-in, magic-link sign-in, account deletion, chat history, home self-hosting, backups vs. hard delete, Gemini preset, user-supplied keys, streaming.

## Setup the user does before running

1. Ollama on desktop with `OLLAMA_HOST=0.0.0.0`, models `qwen3.5:9b` and `qwen3-embedding:0.6b` pulled.
2. GitHub OAuth app callback → `http://localhost:3000/api/auth/github/callback`; client id/secret in `.env.local`.
3. LlamaParse key (cloud.llamaindex.ai) in `.env.local` (needed only for spec B and real runs).
