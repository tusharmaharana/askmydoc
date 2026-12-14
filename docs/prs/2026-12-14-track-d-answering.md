Track D — answering, per `docs/specs/2026-12-14-track-d-answering-design.md` (plan `docs/plans/2026-12-14-track-d-answering.md`, task order in #108).

`/ask` now answers only from verified quotes of the user's active documents and refuses everything else. Hybrid search finds the passages, a similarity gate refuses weak matches before the model is called, the model must copy the exact sentences it relies on, and every quote is checked against the stored chunk text (R1). Old versions never reach an answer (R3, answer level), and document text can't forge or escape its passage block (R5, structural half).

## What's in it
- **Search** (`packages/db/src/repos/search.ts`):
  - Vector candidates use `hnsw.iterative_scan = relaxed_order` in a materialized CTE re-sorted by distance, so in-scope hits survive HNSW filtering as the table grows (#63).
  - Keyword candidates match any word: an OR tsquery built only from lexemes Postgres produced, ranked by distinct lexemes matched, then `ts_rank_cd`.
  - The two lists are fused by reciprocal rank (`RRF_K = 60`, ties broken by similarity, then chunk id).
  - `searchChunks` returns `{ hits, bestSimilarity }`. `SearchHit` gains `similarity`, and `score` is the fused score (#103).
  - Inputs are validated (`limit` 1–50, finite vector), and null embeddings are excluded from both lists (#79).
- **Gate** (`retrieval/answer.ts`): refuses `no_evidence` without calling the model when there are no hits, or the best vector similarity is not `>= MIN_SCORE`. Keyword matches alone never pass. A vector whose length isn't `embedder.dim` throws before search (#104).
- **Prompt and reply** (`retrieval/prompt.ts`, `reply.ts`):
  - The system prompt treats passages as data, never instructions.
  - The model replies `{answer, citations: [{passage, quote}]}` with verbatim quotes, at most 5 (#101).
  - Malformed replies → `invalid_model_reply`; an empty answer or no citations → `no_evidence`.
- **Citation validation (R1)** (`retrieval/citations.ts`):
  - Each quote must be ≥ 15 normalised characters and a substring of the cited passage's stored text.
  - Matching ignores case, whitespace, curly vs straight quotes and dashes, invisible characters and NFKC differences.
  - Duplicates and contained quotes are merged; none surviving → `no_evidence` (#102).
- **Passage tags:**
  - Each request uses a random tag name (`passage_` + 8 hex chars from node:crypto) that the system prompt names, so a document written in advance can't forge a block (#113).
  - Tag-like spellings of `passage` (full-width, entity, escaped, zero-width and accent-mark variants) are still renamed as a second layer (#79, #110).
- **Public surface:** `@askmydoc/db` exports only `searchChunks`, `SearchHit` and `SearchResult` from search (#111).
- **Log privacy:** a failing search throws `SearchFailedError` carrying only the error class and Postgres code, never the question or embedding, which Drizzle puts into its error messages. NUL characters are stripped from the question before searching (#115).
- **Spec** updated to describe the tag handling and quote normalisation as shipped (#112).

## Calibration
`MIN_SCORE = 0.5`, set from a manual run with real Qwen (qwen-local) on `fixtures/bike-maintenance.txt` plus a `.txt` copy of the sourdough recipe:
- unanswerable questions: best similarity ≈ 0.3 on average
- answerable questions: ≈ 0.6 on average

0.5 leans towards refusing borderline questions (hard rule 4). These are averages from a small set; if a real answerable question gets refused, check the lowest single answerable value first.

## Deliberate behaviour and known limits
- A strong keyword-only match with low vector similarity is refused, as the spec decided. Exact-code questions with weak embeddings will refuse until the reranker (#107).
- The model's quote is shown as written. Because matching folds case and NFKC, the quote can differ from the document in those ways only.
- A passage that contains a tag-like form reaches the model NFKD-folded (e.g. `2½` → `21⁄2`); passages without one are passed unchanged.
- R5 known limit, named in the test file: a model that obeys an injection *and* quotes the injected line verbatim passes validation. Real resistance is measured by #42.
- The R3 answer test copies helpers from Track C's acceptance test; #99 dedupes them.

## Lane
Everything is in Track D's paths, except:
- `apps/api/src/documents/r3-acceptance.test.ts`, updated to `.hits` under the spec's test-only exception;
- `packages/db/src/index.ts` and `package-exports.test.ts` (#111);
- the Track D spec (#112).

The owner approved the last two.

## Testing
All with fakes (`FakeEmbedder`, `FakeChatModel`, `x-test-user-id`, inline queue). `npm test` 812 passed / 29 skipped (Redis-gated); typecheck and lint clean.

Highlights:
- R1: fabricated, wrong-passage, elided (`…`) and too-short quotes are dropped.
- R3 through `POST /api/ask`: the fake model throws unless exactly one version's passage is in the prompt; activating v1 switches the answer; disabling refuses.
- R5 injection containment with a lease fixture.
- #63: iterative scan, mutation-checked; the test fails without the `iterative_scan` line.
- Hostile tag tables for #79, #110 and #113. #113's tag check was fuzzed against 600k inputs.

## Follow-ups opened
#109 (remove unused `quoteOf` from core), #116 (shared error handler should log only error class and code, the root cause behind #115). Not in this track: #107 (reranker), #42 (promptfoo evals, now unblocked).

Closes #63, Closes #79, Closes #101, Closes #102, Closes #103, Closes #104, Closes #105, Closes #106, Closes #110, Closes #111, Closes #112, Closes #113, Closes #115, Closes #108

🤖 Generated with [Claude Code](https://claude.com/claude-code)
