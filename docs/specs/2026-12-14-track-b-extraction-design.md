# Track B — Extraction and chunking (AskMyDoc)

Date: 2026-12-14 · Status: draft · Builds on: `docs/specs/2026-12-11-foundation-design.md` (spec 0), `docs/specs/2026-12-13-walking-skeleton-design.md` (spec 1), `docs/specs/2026-12-14-track-c-document-lifecycle-design.md` (Track C), `docs/specs/2026-12-14-track-d-answering-design.md` (Track D)

## Intent

Today only TXT works end to end: `TextParser` reads `text/plain` as page 1 and `SimpleChunker` cuts prose with no idea of tables. Users' real files are long PDFs full of tables (R4). Track B turns PDF, DOCX and Markdown into markdown pages and chunks them so that a table is never split and every chunk keeps its page, so citations point at the right page.

Spec 0's requirement that is B's: **R4** ("my files are long PDFs full of tables"). B also keeps rule 3 (parsed text stays untrusted data) and rule 5 (no copy of a document outlives it, including in LlamaIndex cloud).

Success: R4's acceptance test passes under `npm test` with fakes only (a recorded LlamaParse response served by a fake HTTP server; rule 7). In a manual check with a real key, `fixtures/household-budget-2026.pdf` uploads, and "What was electricity in March?" answers 142.8 citing page 1, and the version shows `warnings: []` (the local fallback also finds 142.8 on page 1, so only the empty warnings prove LlamaParse produced the pages). Without a key, the same PDF becomes `ready` with the warning `tables_degraded`.

## Goals

- A parser that routes by resolved mime: TXT and MD read as-is; PDF and DOCX through LlamaParse when `LLAMA_CLOUD_API_KEY` is set; PDF through a local `unpdf` fallback otherwise or when LlamaParse fails, flagged `tables_degraded`.
- The `tables_degraded` warning stored on the version (`document_versions.warnings`) and returned in `VersionSummary.warnings` (contract already has the field).
- A table-aware chunker behind `createChunker()`, used by both the pipeline and `reembed`.
- Markdown upload end to end (#117); PDF and DOCX upload accepted by the API.
- R4's acceptance tests, at unit level in B's lane and end to end through `POST /api/ask`.
- Issues #25, #81 and #117 closed.

## Non-goals

| Not in Track B | Where |
|---|---|
| Web upload `accept` attribute (`.md`, then PDF/DOCX) | #118, Track E |
| Pipeline failure-path edge cases | #78: relabel `spec-f`, stays deferred |
| OCR for scanned PDFs with no text layer (fail as "document is empty" for now) | new deferred issue |
| Local DOCX parsing without a key (DOCX without a key is unsupported) | new deferred issue |
| A separate poll job that frees the worker while LlamaParse runs | not needed; see Approaches |
| Showing `tables_degraded` in the UI | Track E |
| README text on the LlamaIndex privacy cost | spec F (B supplies the wording in the PR) |

## Anti-goals

- A chunk that contains part of a table, or a table chunk without its header row.
- A chunk whose `page` isn't the page its text came from.
- Any request to LlamaParse that varies with the document's content beyond the file itself (no `parsing_instruction`, prompts or other free-text options): parsed text is data (rule 3).
- A file or parse result left in LlamaIndex cloud's cache after parsing (rule 5).
- Document text, filenames or LlamaParse error bodies in logs or in `document_versions.error`.
- A test that calls LlamaParse or any network service (rule 7).
- A production edit outside B's lane other than the approved shared changes S1–S5.

## Constraints

- Ownership (spec 0): B writes `packages/core/src/parser/**` and `packages/core/src/chunker/**`.
- Schema is fixed and sufficient: `version_pages(page, markdown)`, `chunks(page, is_table, ordinal, text)`, `document_versions.warnings text[]`. The versions repo's `setVersionStatus` already accepts `{ warnings }`.
- Contract is fixed and sufficient: `resolveMime` already maps `.md`, `text/markdown`, `text/x-markdown` and the extension fallback; `VersionSummary.warnings` exists.
- `JOB_TIMEOUT_MS` defaults to 10 min; one attempt includes parse, chunk and embed.
- Upload limit 20 MB (spec 0).
- Hard rules 2 (lanes), 3 (untrusted text), 5 (delete means gone), 6 (no secrets), 7 (fakes).

## Decisions

### Shared changes (approved by the user; made by Track B, one issue and one commit each)

Tracks C and D are merged and tracks run one after another, so no other session edits these files. Each change gets its own issue (`track-b`, `chore`) before the code, and its commit touches only the lines the issue names.

- **S1 — `DocumentParser.parse` returns `ParsedDocument`** (`packages/core/src/interfaces.ts`, `fakes/parser.ts`): `type ParsedDocument = { pages: ParsedPage[]; warnings: VersionWarning[] }`, `type VersionWarning = 'tables_degraded'`. `FakeParser` takes pages and optional warnings. Explicit and type-checked; new warnings need no further interface change.
- **S2 — the pipeline stores warnings** (`packages/core/src/pipeline/process-version.ts`): `ProcessVersionDeps.setVersionStatus`'s `details` gains `warnings?: string[]`; the run saves `pages`, and the `ready` write passes `{ warnings }`. The repo already writes them. Its imports of the parser errors move to `parser/errors.ts` (#81).
- **S3 — config** (`packages/core/src/config`, `.env.example`): optional `LLAMA_CLOUD_API_KEY` (blank = no key) and `LLAMA_PARSE_TIMEOUT_MS` (default 300000). The comparison with `JOB_TIMEOUT_MS` (so a parse can't eat the whole attempt) is in S5. `.env.example` gets both without values.
- **S4 — upload accepts every parsed type** (`apps/api/src/documents/upload.ts`): `ACCEPTED_MIMES` becomes PDF, DOCX, TXT, MD (#117), and the 415 message (today "Only .txt files can be uploaded for now") becomes "Only PDF, DOCX, TXT and Markdown files can be uploaded." The issue names both lines. *My call (builder check).* DOCX is accepted even without a key; it then fails in processing with "unsupported file type", so the API doesn't need to know about parser config.
- **S5 — wiring** (`apps/api/src/server.ts`): `parser: createParser(config)` instead of `new TextParser()`; the boot check that `LLAMA_PARSE_TIMEOUT_MS` is below `readJobTimeoutMs(env)` (both are known only here), refusing to start otherwise; and the non-blocking boot key check below. *My call (builder check): S3 holds the config fields, the comparison lives in S5.*

**Test-only lane exception** (same pattern as Tracks C and D): B may add `apps/api/src/ask/r4-tables.test.ts` and `apps/api/src/documents/*.test.ts` cases for MD/PDF/DOCX upload, may add #25's acceptance test to `apps/api/src/scripts/reembed.test.ts` (user's decision: it needs the database, so it can't live in core), and may update, in the commit that breaks them, tests outside its lane that build `FakeParser` or assert on `parse`'s return (e.g. `fakes/fakes.test.ts`, `pipeline/process-version.test.ts`, api tests). No production file outside B's lane beyond S1–S5.

### Parser routing (`packages/core/src/parser/`)

`createParser({ llamaParse?: { apiKey, baseUrl?, timeoutMs } }): DocumentParser` returns a router that decides by `resolveMime(mime, filename)`:

| Resolved type | Key set | No key |
|---|---|---|
| `text/plain`, `text/markdown` | `TextParser`: whole file as page 1, no warnings | same |
| `application/pdf` | `LlamaParseParser`; on failure → `PdfTextParser` + `tables_degraded` | `PdfTextParser` + `tables_degraded` |
| DOCX | `LlamaParseParser`; failure handled as below | `UnsupportedTypeError` |
| anything else / null | `UnsupportedTypeError` | same |

Failure handling for LlamaParse:

| Failure | PDF | DOCX |
|---|---|---|
| Timeout, network error, 5xx, 429, malformed response | fallback, `tables_degraded` | retryable `Error` (queue retries; final failure → "processing failed") |
| 4xx (bad key, rejected file) | fallback, `tables_degraded` | `UnreadableFileError` (permanent) |
| Job finished with an error status | fallback, `tables_degraded` | `UnreadableFileError` |

| Job succeeded but every page is empty | fallback, `tables_degraded` (user's decision, made during the build) | `EmptyDocumentError` |

A permanent fallback error (e.g. `unpdf` can't open the PDF) → `UnreadableFileError`. All pages empty on the final path (LlamaParse for DOCX, the local fallback for PDF) → `EmptyDocumentError` (a scanned PDF fails as "document is empty"; OCR deferred). Errors keep spec 1's rule: fixed messages, never document text or LlamaParse's error body.

`ParserError` and its subclasses move to `parser/errors.ts` (#81), re-exported from the package index.

### LlamaParse client (`parser/llamaparse-parser.ts`)

- Raw `fetch` against the REST API, `baseUrl` injectable (default the LlamaIndex cloud endpoint), no SDK.
- Upload the file (multipart) with fixed options: markdown result, and **caching disabled** (`disable_cache: true` in the v2 API; `do_not_cache` was the v1 name). No `parsing_instruction`, prompt or other free-text option; the options object is a constant (rule 3).
- Poll the job status with backoff (1 s, growing to 10 s) until success, error status, or the deadline `LLAMA_PARSE_TIMEOUT_MS` (default 5 min, measured from upload). The whole call takes an `AbortSignal` from the deadline, so no request outlives it.
- Fetch the result as JSON with per-page markdown; map to `ParsedPage { page, markdown }`, page numbers as LlamaParse gives them (from 1). Empty pages dropped. For DOCX, the pages LlamaParse returns are kept as given; if it returns none with numbers, all text is page 1.
- **Delete after fetch (rule 5):** after the result is read (or the job fails or times out), best-effort delete of the uploaded file/job via the API. The builder confirms which delete endpoints exist today and records them in the module's comment. A failed delete is logged with the job id and HTTP status only and doesn't fail the parse. The job id is never stored in our database.
- **If no delete exists, or only part can be deleted (user's decision):** LlamaParse still ships, with caching disabled as the defence; the README (spec F, wording in B's PR) states that LlamaIndex may keep a copy for its retention period and that this is the cost of opting in with a key. Whatever delete exists is called. *As built:* the v2 job delete removes the job and its results; the docs don't say it removes the uploaded source file, which LlamaIndex may keep for up to 48 hours, so the README wording says so.
- **Boot key check (user's decision):** when a key is set, the API makes one authenticated call that sends no document (e.g. a job list or account endpoint) at boot; a 401/403 logs a loud warning ("LlamaParse key rejected; PDFs fall back to local text, DOCX fails") and the API still starts. Network errors log a softer warning. There is one warning value, `tables_degraded`; no new `VersionWarning`, no contract or UI change. Runs from S5's wiring via a `checkLlamaParseKey()` exported by the parser.
- **DOCX retries:** a retryable DOCX failure goes through the queue's existing 3 attempts; worst case about three uploads and 15 minutes of worker time, each attempt deleting its own upload. Accepted; changing queue retries is outside B's lane. *My call (builder check).*
- Logs go through an injected `log` function (default `console`), so tests spy on it. Logs: job id (or "upload" when no job exists yet), HTTP status, elapsed time. Never filename, text or response body. The upload goes up as `document.pdf` or `document.docx`, named from the resolved type, never from the filename. Every PDF fallback logs one fixed line naming the reason (LlamaParse failure kind, or empty result), so a broken integration is visible.

### Local PDF fallback (`parser/pdf-text-parser.ts`)

`unpdf` (pdf.js, ESM, no native deps): text per page, each page → `ParsedPage` with its 1-based page number, whitespace-only pages dropped. Always returns `warnings: ['tables_degraded']`. Runs only in-process; nothing leaves the machine.

### Text and Markdown (`parser/text-parser.ts`)

`TextParser` accepts `text/plain` and `text/markdown` (#117). Markdown is read as-is, page 1 (size splitting is the chunker's job). UTF-8 checks as today, plus #81: BOM-less UTF-16 text (including all-CJK, which decodes as valid but meaningless UTF-8) → `UnreadableFileError`. Detection heuristic is the builder's (e.g. NUL or byte-pair patterns, a share of implausible code points); acceptance is the issue's fixture test. A UTF-16 file with a BOM is rejected as today, not decoded.

### Chunker (`chunker/`)

`TableAwareChunker` replaces `SimpleChunker` in `createChunker()`; `SimpleChunker`'s prose splitting is reused for text between tables.

- **Prose:** unchanged: `CHUNK_CHARS = 3200` (~800 tokens), `OVERLAP_CHARS = 320`, paragraph → sentence → whitespace breaks, chunks never span pages. For a page with no table the output equals `SimpleChunker`'s exactly (tested), so existing TXT chunks don't change.
- **Table detection:** a GFM table is a header line that starts and ends with `|`, then a delimiter line (`|`-separated cells of `:?-+:?`), then every following line that starts with `|`, up to the first line that doesn't. Lines inside a fenced code block (```` ``` ```` or `~~~`) are never tables.
- **Table chunk:** each table is its own chunk, `isTable: true`, never overlapped. Its text is a context prefix, then the table. The prefix is the nearest preceding heading line on the same page, plus the paragraph directly before the table if it's at most 300 characters; total prefix capped at 400 characters. Context is copied, not moved: the prose still appears in its own prose chunk.
- **Oversized table (> `CHUNK_CHARS`):** split by rows into consecutive chunks; each repeats the prefix, header line and delimiter line, then as many whole rows as fit in `CHUNK_CHARS`. Each part is a valid table, `isTable: true`. A single row that doesn't fit even alone stays whole in its own part, above the limit (the contract outranks the size).
- **Pages:** chunking is per page. A table that crosses a page break comes back from LlamaParse as two tables on two pages; each becomes its own table chunk with its own page. Accepted; stated in the module doc.
- `ordinal` from 0 across the version, in reading order.

### Existing data and reembed (#25)

- Every stored version is TXT today, and the new chunker's prose output is identical, so **no re-parse and no re-embed** are needed. A TXT that contains a pipe table only changes on the next `npm run reembed` (which re-chunks from `version_pages`), which is acceptable.
- `reembed` already gets its chunker from `createChunker()`; B adds #25's acceptance test (reembed produces the same chunks as the pipeline for the same `version_pages`) and closes #25.
- Warnings live on the version, not derived from pages, so `reembed` keeps them.

### Rule 3 (untrusted text)

The parser never filters, rewrites or interprets document text: the lease's hidden injection sentence comes through verbatim and is contained by Track D's passage tags. The one exception (user's decision): NUL characters (`\u0000`) are removed from PDF and DOCX output (LlamaParse and `unpdf`), because Postgres text columns can't store them and they are never meaningful content; without this, `savePages` would fail, retry 3 times and end "processing failed". All other characters pass unchanged. TXT/MD keep rejecting NUL as `UnreadableFileError` (#81 path, a NUL there signals UTF-16). The only defence in B is structural: no request option or prompt depends on document content, and parse errors never echo document text.

### Issues decided

| Issue | Decision |
|---|---|
| #117 | In: `TextParser` reads MD; S4 widens `ACCEPTED_MIMES`; test uploads `fixtures/sourdough-recipe.md` with `application/octet-stream` (what a browser sends for an unknown type; an empty part type never reaches the server) and with `text/x-markdown` mime. |
| #118 | Track E. Comment: after B, the API also accepts PDF and DOCX. |
| #25 | In: acceptance test added; closed by B. |
| #78 | Not B's: pipeline failure paths. Relabel `spec-f`, stays deferred; comment. |
| #81 | In: UTF-16 detection, `parser/errors.ts`. |
| New | OCR for scanned PDFs (deferred); local DOCX without a key (deferred); one issue per S1–S5. |

## Testing (rule 7: no network; `FakeParser`, `FakeEmbedder`, `FakeChatModel`, inline queue, fake HTTP server)

**Recorded response.** `packages/core/src/parser/__fixtures__/llamaparse-household-budget.json`: the result JSON (per-page markdown) for `fixtures/household-budget-2026.pdf`. The user records it once by hand with a real key (steps in `packages/core/src/parser/__fixtures__/README.md`; the top-level `fixtures/README.md` is outside B's lane) and checks it holds nothing beyond the made-up fixture content. Until then, the builder writes it by hand from the PDF's content in the same shape, so B isn't blocked. DOCX is tested with synthetic server responses only (routing, pages kept, no page numbers → page 1); a DOCX recording is optional and blocks nothing. *My call (builder check).*

**Fake LlamaParse server.** `packages/core/src/parser/fake-llamaparse-server.ts` (not `__fixtures__/`, which the core tsconfig excludes from the build that the tests typecheck against): `http.createServer` on 127.0.0.1 port 0 implementing upload, status and result (and delete) endpoints, with scripts: immediate success; pending → success; never finishes (deadline, with a short test timeout); 5xx; 429; 401; job error status; malformed JSON; delete fails.

**Parser**
- Routing table: every cell of the routing and failure tables above, PDF and DOCX, key and no key.
- Request body is the same constant options for two different files; caching disabled flag present; no free-text option.
- Delete is called after success, after job error and after timeout; a failed delete doesn't fail the parse; logs contain no filename or text (spy on the logger).
- Page numbers from the recording are kept; empty pages dropped; pages sharing a number are merged in reading order; all empty → PDF falls back locally, DOCX → `EmptyDocumentError`.
- NUL in LlamaParse output and in fallback output → removed, rest of the text unchanged, parse succeeds.
- Fallback on the real `fixtures/household-budget-2026.pdf` via `unpdf` (local): 3 pages, "142.8" on page 1, "287.4" on page 2, "6,601.89" on page 3, warnings `['tables_degraded']`.
- `fixtures/lease-with-injection.pdf` via the fallback: the injection sentence is present verbatim (contained, not filtered).
- TXT/MD as-is, page 1; `sourdough-recipe.md` keeps its table markdown; #81 BOM-less UTF-16 CJK → `UnreadableFileError`.

**Chunker**
- No-table page: output equals `SimpleChunker`'s (property-style over several generated pages).
- Table detection: pipes in prose, in code fences, a header without a delimiter → not tables.
- Each table one chunk with `isTable`, prefix rules, no overlap into or out of it.
- Oversized table: every part parses as a complete table (header + delimiter + whole rows), header repeated, rows in order, none lost or duplicated; oversized single row kept whole.
- Ordinals across pages; pages kept.

**R4 (unit, B's lane):** recorded household-budget response → fake server → `LlamaParseParser` → `createChunker()`: every `isTable` chunk is a complete GFM table (checked by a small table parser in the test); no non-table chunk contains a delimiter line; the chunk containing "142.8" is page 1, "287.4" page 2, "6,601.89" page 3.

**R4 (end to end, `apps/api/src/ask/r4-tables.test.ts`, test-only exception):** API built with `FakeParser` loaded with the recording's pages, the real chunker, a constant-vector test embedder, inline queue. (`FakeEmbedder` refuses this question: "March" against the table's "Mar" scores below `MIN_SCORE`, so the test gives every passage the same vector and lets keyword search rank the table.) Upload a PDF, ask "What was electricity in March?"; `FakeChatModel` quotes the passage containing 142.8 → answer cites page 1 of that version.

**Pipeline (S2):** `FakeParser` with `tables_degraded` → version `ready` with `warnings: ['tables_degraded']` in `GET /documents/:id`; no warning → `[]`.

**#25 (`apps/api/src/scripts/reembed.test.ts`):** for the same `version_pages`, `reembed` chunks equal the pipeline's chunks (text, page, isTable, ordinal).

**Config (S3, S5):** key blank → no LlamaParse; parse timeout ≥ job timeout → startup refuses; boot key check: 401 → warning logged, API starts; no key → no call.

## Approaches considered

- **No key / privacy:** key required for PDF and DOCX (no PDFs without a cloud account) vs. local-first with LlamaParse as an upgrade (against R4's chosen approach) vs. **opt-in by key with a local PDF fallback** (chosen by user: runs fully local out of the box; sending pages to the cloud is the owner's choice).
- **How the warning travels:** stateful `lastWarnings()` (races between jobs) vs. a marker in the markdown (a document could forge it; rule 3) vs. **`parse` returns `{ pages, warnings }`** (chosen by user).
- **Who makes shared changes now that C and D are merged:** a separate spec 0 follow-up branch first vs. defer the warning vs. **B makes them under named, approved issues** (chosen by user).
- **LlamaParse waiting:** a second `poll_parse` job (new `Job` kind, more to clean on delete) vs. the TS SDK (heavy, harder to fake) vs. **poll inside the job with a deadline** (chosen by user).
- **Table layout:** tables share chunks with surrounding prose (fewer chunks, fuzzy `isTable`, harder to prove no partial table) vs. **each table its own chunk with a context prefix; oversized split by rows with the header repeated** (chosen by user).
- **PDF fallback library:** `pdf-parse` (old pdf.js fork, pages via callback) vs. `pdfjs-dist` (most code) vs. **`unpdf`** (chosen by user).
- **Cloud copies:** store the job id and delete on version delete (schema change) vs. document the risk only vs. **disable caching and delete right after fetch** (chosen by user).

## Left to the builder

Exact LlamaParse endpoint paths and option names (checked against current docs; recorded in the module); backoff curve within 1–10 s; #81 detection heuristic; the test's GFM table checker; prefix wording and caps within the rules above; module split inside `parser/` and `chunker/`.
