# AI notes

AI mistakes that were caught: what was wrong, how it was caught, what fixed it.

## zsh loop assumed 0-based arrays

While creating the GitHub issues for spec 0, a zsh loop assumed 0-based arrays (zsh arrays are 1-based), so every issue got the next issue's body. Caught by listing each issue's title against the first line of its body. Fixed by re-applying the correct bodies.

## Spec review: a cascade that deleted documents, and `''::uuid` on pooled connections

The first draft of the foundation spec cascaded `documents.active_version_id`, so deleting a document's active version would have deleted the document with it, and the RLS policy cast `current_setting('app.user_id')::uuid` directly. After a `set local` transaction a pooled connection reads that setting as `''`, and `''::uuid` throws instead of returning no rows. Caught by a review of the spec before any code was written (it also found cross-user foreign keys, missing grants for `app_user` and two writers of `embedding_config`). Fixed in the spec (7171e75): `on delete set null (active_version_id)` on a composite foreign key, and a `nullif(…, '')::uuid` policy; `rls.test.ts` pins both, forcing connection reuse by backend pid.

## Lint rule for the privacy rule was bypassable (#10)

The first lint rule only matched `import … from '@askmydoc/db/schema'`. A dynamic `import()`, a deep `@askmydoc/db/src/schema` path, a relative `../../packages/db/src/schema` path or the `.ts` extension all got past it, and every file under `__fixtures__` was ignored repo-wide. Caught by the review of the scaffold commits. Fixed in #13 (ea08f6d): an `exports` map on `packages/db`, glob groups plus `no-restricted-syntax` selectors for dynamic imports, the ignore narrowed to the one fixture file, and `lint-rules.test.ts` running 14 bypass forms through ESLint.

## Dev database URL and API keys leaked into tests (#11)

The first `packages/db` Vitest config loaded all of `.env.local` with `process.loadEnvFile`, so every test process got the dev `DATABASE_URL`, `DATABASE_URL_OWNER` and model API keys; a test that ran DDL could have run it against the dev database. Caught by the task review. Fixed by reading only the two URLs and rewriting both to `askmydoc_test` in the root config, with a test asserting the database name.

## Per-package Vitest runs skipped the test-database rewrite (#11, round 2)

The round-1 fix put the rewrite only in the root Vitest config, so `cd packages/db && npx vitest run` (or an IDE runner) still saw the shell's dev URLs. Caught by the re-review of round 1. Fixed by a shared `useTestDatabaseEnv()` in `vitest.test-env.ts` called by every config with DB tests, plus a guard (`test-database-guard.ts`) in `setupFiles` that throws unless both URLs point at `askmydoc_test`; `test-isolation.test.ts` pins it for each project.

## `requireUser` placed outside Track A's lane

When the spec and issues were revised, the fake `requireUser` was first placed in a path no track owned, so Track A, which must add the real check, would have had to write outside its lane, and the mount order was unstated. Caught by the review of that docs fix. Fixed by putting it in `apps/api/src/auth/require-user.ts` (Track A owns `auth/**`) and stating the mount order in the spec and #19. The final review later found "Track A replaces this file" could be read as dropping the fake mode that C, D and E tests need; the spec, #19 and the code comment now say A keeps it.

## Absolute `storage_path` in the file store (#16)

`LocalFileStore.put` returned the host-absolute path, and `get`/`delete` string-matched it against the current root, so a stored `storage_path` would break whenever the checkout moved or the data directory changed. Caught by the task review. Fixed by storing `<userId>/<versionId>` relative to the root and rejecting anything that isn't exactly two safe segments (absolute paths, `..`, backslash, `//`, NUL), with tests for each form.

## `FakeChunker` in the production `reembed` script (#20)

The `npm run reembed` script passed `FakeChunker` (one chunk per page) because no real chunker exists yet; once Track B ships one, re-embedding would silently rebuild every user's chunks differently from uploads. Caught by the task review. Tracked as #25 (spec F): wire the pipeline's chunker into `reembed`, so both use the same one; the script's comment says why it is a fake until then.

## A "no connection stays open" test that could not fail (#54)

The startup-refusal tests checked that no database connection was left by counting `pg_stat_activity` backends through `ownerDb()` from `@askmydoc/db/testing`, excluding `pg_backend_pid()`. That is the same owner pool the server uses, so when the server's pool was left open the query ran on it and excluded its own backend: deleting `closeConnections()` from `startServer`'s refusal path still passed. Caught by the task review. Fixed by counting from an independent one-off `postgres(DATABASE_URL_OWNER, { max: 1 })` client, shown to fail with the cleanup removed (expected 0, received 1), plus a case pinning the GitHub env check before the database check.

## TextParser decoded invalid text leniently (#47)

The first `TextParser` decoded uploads with a lenient UTF-8 decoder, so invalid UTF-8 (a binary file, or UTF-16) became replacement characters and was indexed as garbage, and NUL bytes passed through until Postgres rejected them later as a retryable error, instead of either failing for good at parse time. Caught by the task review. Fixed in 46732fc: fatal decoding plus a NUL check that throw `UnreadableFileError`, a permanent parser error.

## A `ready` version skipped on re-run was never activated (#53)

`processVersion` returned early for a version already `ready`, so if the worker crashed between marking it ready and activating it, the retry skipped it and the version stayed ready but never active. Caught by the task review. Fixed in a92f31a: a re-run of a `ready` version still activates it.

## Web API client written before its tests (#58)

The web `api.ts` client was written before its tests, breaking test-first, so its first test run could not show a real RED. Self-reported by the implementer, who moved the file aside, ran the tests to see them fail, then restored it to get GREEN.

## BOM-less UTF-16 check skipped files with whitespace low bytes (#81)

The first UTF-16 heuristic in `TextParser` only flagged ASCII text with no whitespace anywhere. Very common characters such as 不 (U+4E0D), 上 (U+4E0A), 下 and 三 have an ASCII whitespace low byte, so BOM-less UTF-16 containing them passed the check and was stored as garbage, the bug #81 was meant to fix. Caught by the task review, which reproduced it with `'不是中字'.repeat(25)`. Fixed by counting whitespace only at the offsets where a UTF-16 character's high byte sits (odd for LE, even for BE), with LE and BE test rows containing 不 and 上 and an English prose row that must still parse.

## LlamaParse upload name and duplicate page numbers (#130)

The first `LlamaParseParser` named the upload `document` plus `extname(filename)`. Because the resolved mime can come from the header, a name like `Smith family.Jan 2026` leaked `document.jan 2026` to LlamaParse, and a file with no extension went up as `document`, which LlamaParse may reject, permanently for a DOCX. `toParsedPages` could also emit two pages with the same number (a repeated `page_number`, or unnumbered pages in a mixed result put on page 1). `version_pages` is keyed by page, so the save would fail, retry and end "processing failed" without ever falling back. Caught by the task review. Fixed by naming the upload from the resolved mime only (`document.pdf` / `document.docx`, other types rejected before sending), and by merging pages that share a number in reading order, with tests for odd and missing extensions and for both duplicate cases.

## `unpdf` pinned to a release that needs Node 24 (#129, #145)

The local PDF fallback pinned `unpdf` 2.2.3, picked as the newest release that was more than two weeks old, without checking its runtime support. The whole 2.x line targets Node.js 24+ (2.0.0–2.2.2 declare `engines.node >=24`; 2.2.3 just omits the field, so `engine-strict` stayed silent), while the project runs Node 22 LTS. Every review missed it; the user caught it on the PR. Fixed by pinning 1.9.1, the last release declaring `engines.node >=22`; the parser code and its tests needed no change.

## Isolation check that could not fail (#151)

The first R2 isolation suite asserted that no prompt sent to the model during B's question contained A's text, by looping over the prompts added during that call. B's document shares no words with the question, so retrieval refuses before the model is called, the loop ran zero times and the check proved nothing. Caught by the task review. Fixed by asserting that B's vault question sends no prompt at all, and adding a B question that does reach the model (about B's own document) and asserting its prompts contain neither `4417` nor `Vault notes`.

## An unrelated regression test deleted while editing another (#168)

While replacing the home-page smoke test in `apps/web/test/rewrite.test.ts`, a scripted edit cut from that test to the end of the file. That silently deleted the `web proxy to an api listening on ::1` end-to-end test, the #21 guard against bracketed IPv6 rewrite targets, and the report did not mention it. Caught by the task review. Fixed by restoring the test unchanged; edits now replace an exact block rather than a span to the end of the file.

## Committed past a failing full check (#169)

The Task 3 implementer chained `npm test; npm run typecheck; npm run lint` with `;` instead of `&&`, so the commit went in while two tests outside `apps/web` were failing (the Docker Postgres clock had drifted ten minutes, expiring sessions early). The implementer's report disclosed it; the controller confirmed the clock had resynced and re-ran the full check green on the same commit. Implementers are now told to gate commits on `npm test && npm run typecheck && npm run lint`.

## Viewer quote matching tested with a quote form the API never sends (#173)

The plan's hyphenation test matched the quote `example` against `exam-\nple`, and the first `findQuote` dropped only a hyphen followed by a line break. But `citations.ts` stores the quote with whitespace collapsed, so a real citation arrives as `exam- ple`. The API also accepts evidence under `normaliseForMatch` (default-ignorables stripped, NFKC, dashes folded, lowercase), which the viewer ignored, so real quotes went unmarked. `normalize` also built its string with `+=` and `endsWith`, which hung on a 1 MB file. Caught by the task review, which read `citations.ts`. Fixed by making `mark-quote.ts` mirror `normaliseForMatch` per character while keeping the offset map, dropping a `-` followed by any whitespace run, and building the result in one linear pass. Its tests now use API-shaped quotes (`exam- ple`, case, em dash, soft hyphen) plus a 1 MB timing test.

## DOCX sanitiser trusted docx-preview's own CSS (#175)

The first DOCX viewer cleaned the rendered HTML but trusted docx-preview's generated stylesheets and only looked for a literal `url(`. docx-preview writes file values (colours, style ids) into its CSS text unescaped, so a colour such as `000}body{display:none}x{` adds real top-level rules. Those rules were moved into the live page, where they could restyle or cover the whole app. SVG `fill`/`stroke` copied raw from VML could also spell `url(` with CSS escapes (`u\72l(https://…)`). Caught by the security-focused task review. Fixed by rendering the document inside a shadow root (`:root` rewritten to `:host`, marker style injected there, quote searched outside the stylesheets) on a host with `contain: layout paint`. Attribute values containing a backslash are now dropped, SVG paint attributes must be a plain colour or keyword, `background` counts as a URL attribute, and `area` links are made inert like `a`.

## Refusal threshold calibrated on averages from two short fixtures (#104, #235)

`MIN_SCORE` was raised from 0.35 to 0.5 using the average best similarity of a few questions against `bike-maintenance.txt` and a copy of the sourdough recipe (answerable about 0.6, unanswerable about 0.3). Averages hid the low end, and the fixtures were short, plain chunks. On real uploads, answerable questions scored 0.34–0.50 and were refused before the model was asked, including the README's own demo question ("When is the next service due?", 0.385) and a two-document question at 0.495. The user caught it when every question about an uploaded PDF was refused. Diagnosed by logging best similarity per question and running the pipeline with the gate bypassed, which gave correct, validated citations. Fixed by setting 0.35, between the unrelated questions tried (0.13–0.23) and most answerable ones; the calibration values are in #235. A threshold on one similarity score stays fragile; the reranker (#107) and an evaluation set (#42) are the real fix.

## LlamaParse table format assumed from a hand-written fixture (#237)

The LlamaParse parser and the table-aware chunker were built against `llamaparse-household-budget.json`, a fixture written by hand with GFM pipe tables (its README says it is not a recorded response). Real LlamaParse v2 returns tables as HTML `<table>` unless `output_options.markdown.tables.output_tables_as_markdown` is true. The HTML stayed raw in chunks, so tables were never chunked as tables, and the model's quote of a cell ("Deadline: 48 hours from receiving this brief") could not match `<tr><td>Deadline</td><td>…`, so a correct answer was refused as `no_evidence`. The user caught it when "what is the deadline for this project" was refused on an uploaded take-home brief. Diagnosed by logging the raw model reply and comparing its quote with the stored chunk. Fixed by sending `output_tables_as_markdown: true` and `merge_continued_tables: true`, checked against the LlamaParse tables docs. The fixture is still hand-written; recording a real response would catch the next mismatch of this kind.
