# AskMyDoc

AskMyDoc lets you upload documents and ask questions about them in plain language. Answers include citations you can open to inspect the source. When the app cannot find enough evidence, it declines to answer.

Upload PDF, DOCX, text, or Markdown files up to 20 MiB. You can upload a new version of a document, switch back to an earlier version, or disable a document to exclude it from search. Search uses the active version of each enabled document in your account.

## Run locally

You'll need Node.js 22, npm, Docker with Compose, and either Ollama or an OpenAI API key. GitHub OAuth credentials are required by the default sign-in configuration.

```sh
npm ci
cp .env.example .env.local
```

Fill in `.env.local` before starting the app:

- **Postgres:** Set `POSTGRES_PASSWORD` and `APP_USER_PASSWORD`. Set `DATABASE_URL_OWNER` to `postgres://askmydoc_owner:<owner-password>@127.0.0.1:5432/askmydoc` and `DATABASE_URL` to `postgres://app_user:<app-password>@127.0.0.1:5432/askmydoc`.
- **Redis:** Set `REDIS_PASSWORD` and `REDIS_URL` (`redis://:<redis-password>@127.0.0.1:6379`).
- **Sign-in:** Create a GitHub OAuth app with homepage `http://localhost:3000` and callback `http://localhost:3000/api/auth/github/callback`. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. The UI also supports email and password, but the default API startup still requires GitHub credentials.
- **Models:** Choose one preset below. Set the optional `LLAMA_CLOUD_API_KEY` if you need DOCX support or PDF table extraction.

Use matching passwords in the service settings and connection URLs. Percent-encode reserved characters in URL passwords, or use randomly generated hex passwords. Keep `.env.local` out of version control.

### Choose a model preset

| Preset | Configuration | Models |
| --- | --- | --- |
| Ollama | `MODEL_PROVIDER=qwen-local`, `OLLAMA_BASE_URL=http://127.0.0.1:11434/v1` for Ollama on the same machine | `qwen3.5:9b` and `qwen3-embedding:0.6b` |
| OpenAI | `MODEL_PROVIDER=openai`, `OPENAI_API_KEY` | `gpt-4o-mini` by default and `text-embedding-3-small` |

For Ollama, start Ollama and download both models before asking questions:

```sh
ollama pull qwen3.5:9b
ollama pull qwen3-embedding:0.6b
```

With the Ollama preset and no LlamaCloud key, model requests and parsing can stay local. PDF parsing then extracts text with limited table support, and DOCX uploads are unavailable. With a LlamaCloud key, PDF and DOCX files may be sent to LlamaCloud for parsing. With OpenAI, requests send document chunks for embedding and relevant excerpts with the question for answering.

### Start and try it

```sh
npm run dev
```

This starts Postgres and Redis, applies database migrations, and launches the web app and API. Open [localhost:3000](http://localhost:3000), sign in, and upload [bike-maintenance.txt](fixtures/bike-maintenance.txt). When processing finishes, open **Ask** and try “When is the next service due?” Open the citation to check the source.

Use `http://localhost:3000/api/health` to check database and embedding model reachability. For Compose commands, include `--env-file .env.local`. Stop the development processes with Ctrl+C and stop the containers with `docker compose --env-file .env.local down`.

## Development

```sh
docker compose --env-file .env.local up -d --wait
npm test
npm run typecheck
npm run lint
```

Database tests use `askmydoc_test` on the configured Postgres server. Model calls use fakes. Redis tests are skipped unless `REDIS_URL` is set in the test process environment. Use a local development Redis instance to run them.

If you change the embedding provider, stop the API, update the model configuration, and run `npm run reembed` before restarting. The API refuses to start when its configured embedding model differs from the one recorded in Postgres.

## Design decisions, trade-offs, and risks

| Decision | Trade-off |
| --- | --- |
| **Build retrieval on Postgres.** I use pgvector and Postgres full-text search, so retrieval and document versioning share one database. Search is scoped to the signed-in user and the active versions of enabled documents. | Hybrid search gives both semantic and keyword matches a chance, but a vector similarity threshold still controls when the app answers. It can refuse a valid question about an exact name or code even when keyword search finds it. |
| **Require evidence before showing an answer.** The model has to cite text from retrieved passages, and the app checks each quote against its source. | Checking that a quote exists cannot establish that it supports every claim. Retrieved documents can also contain instructions that influence the model. |
| **Offer local PDF extraction with optional cloud parsing.** Local extraction keeps text PDFs usable without a LlamaCloud key. Cloud parsing gives the app a path to better table extraction and DOCX support. | Local extraction can lose table structure, and scanned PDFs need OCR. A cloud parser can also fail on an individual page and leave an apparently ready document incomplete. [OCR follow-up](https://github.com/tusharmaharana/askmydoc/issues/136) · [Partial page failures](https://github.com/tusharmaharana/askmydoc/issues/141) |

### What I deferred and why

- **A reranker.** First, I want a Promptfoo baseline using real models in a separate evaluation suite. It should cover correct answers and citations, appropriate refusals, prompt injection, and questions about superseded versions. I’d also track whether the supporting passage made it into the candidate set. If the right passage is retrieved but ranked too low, or the current vector threshold blocks good keyword matches, I’d try a cross-encoder reranker and compare it against the baseline. If the right passage is missing entirely, I’d improve parsing, chunking, or candidate retrieval first. [Promptfoo evaluation](https://github.com/tusharmaharana/askmydoc/issues/42) · [Reranker](https://github.com/tusharmaharana/askmydoc/issues/107)
- **Saved conversations and streaming.** I focused on single questions with citations tied to specific document versions. History adds follow-up context, retention and deletion rules, and decisions about citations whose source version is later deleted. Streaming adds the question of what to show before citations pass validation. [Chat history](https://github.com/tusharmaharana/askmydoc/issues/4) · [Streaming](https://github.com/tusharmaharana/askmydoc/issues/9)
- **Public deployment and full account lifecycle.** The first deployment target is a household behind private HTTPS. Public sign-up needs abuse controls and resource limits. Account deletion and backups each need their own design so a restore cannot quietly bring back deleted data. [Private HTTPS](https://github.com/tusharmaharana/askmydoc/issues/147) · [Sign-up protections](https://github.com/tusharmaharana/askmydoc/issues/230) · [Account deletion](https://github.com/tusharmaharana/askmydoc/issues/3) · [Backups](https://github.com/tusharmaharana/askmydoc/issues/6)

### Biggest remaining risks

- **A plausible answer can be wrong even with a real quote.** The evaluation needs to measure whether citations actually support answers and whether the app refuses when evidence is missing or misleading.
- **Incomplete extraction can look like missing evidence.** A skipped page or flattened table can make an answerable question look unanswerable. Import warnings and extraction cases in the evaluation make these failures easier to distinguish from retrieval problems.
- **An internet-facing instance can exhaust household resources.** Open sign-up and expensive upload or model requests can consume storage and compute. Rate limits, sign-up controls, and per-user budgets are prerequisites for public exposure. [Abuse protection backlog](https://github.com/tusharmaharana/askmydoc/issues/230)

## Project layout

| Path | Role |
| --- | --- |
| `apps/web` | Next.js UI and same origin API proxy |
| `apps/api` | Express API, sign-in, and background worker wiring |
| `packages/core` | Parsing, chunking, embedding, job processing, and answer generation |
| `packages/db` | Postgres and pgvector schema, migrations, and repositories |
| `packages/shared` | API contracts |
| [docs/specs](docs/specs) | Design decisions and feature scope |

Uploads are stored on disk, Postgres stores document metadata and searchable chunks, and Redis holds processing jobs. This guide covers local development.
