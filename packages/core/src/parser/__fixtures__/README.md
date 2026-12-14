# LlamaParse fixtures

`llamaparse-household-budget.json` is the `GET /api/v2/parse/{id}?expand=markdown` response for
`fixtures/household-budget-2026.pdf`. The fake LlamaParse server returns it in
`llamaparse-parser.test.ts`, `create-parser.test.ts`, `r4.test.ts` and
`apps/api/src/ask/r4-tables.test.ts`.

**It is hand-written**, shaped after the v2 API notes in `../llamaparse-parser.ts`. Until it is
replaced by a recorded response, it shows what we expect LlamaParse to return, not what it returns.

## Recording it with a real key

Tests never call LlamaParse (rule 7); recording is a manual step. Keep the key in your shell only,
never in a file in the repo. The configuration matches the client's.

```sh
read -s LLAMA_CLOUD_API_KEY && export LLAMA_CLOUD_API_KEY
BASE=https://api.cloud.llamaindex.ai
AUTH="Authorization: Bearer $LLAMA_CLOUD_API_KEY"

ID=$(curl -s -H "$AUTH" -F file=@fixtures/household-budget-2026.pdf \
  --form-string 'configuration={"tier":"cost_effective","version":"latest","disable_cache":true}' \
  "$BASE/api/v2/parse/upload" | jq -r .id)

# Repeat until it prints COMPLETED.
curl -s -H "$AUTH" "$BASE/api/v2/parse/$ID" | jq -r .job.status

curl -s -H "$AUTH" "$BASE/api/v2/parse/$ID?expand=markdown" > /tmp/llamaparse-raw.json
curl -s -X DELETE -H "$AUTH" "$BASE/api/v2/parse/$ID"
```

Before committing, strip anything that identifies the job or the account. Keep only the fields
the client reads and replace the ids with the placeholders:

```sh
jq '{job: {id: "pjb-fixture-household-budget", project_id: "prj-fixture", status: .job.status,
      error_message: .job.error_message},
    markdown: {pages: [.markdown.pages[] | {page_number, success, markdown}]}}' \
  /tmp/llamaparse-raw.json > packages/core/src/parser/__fixtures__/llamaparse-household-budget.json
rm /tmp/llamaparse-raw.json
```

Check the diff for anything else identifying, update the "hand-written" note above, then run the
full suite: `npm test && npm run typecheck && npm run lint`. The R4 tests assert on this text, so a
real response may need them adjusted.
