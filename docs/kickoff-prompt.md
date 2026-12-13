I'm doing a 48-hour take-home: the brief is ViralLens_Take-Home__Chat_With_Your_Documents.pdf in this repo. Read it fully first.

Goal of this session: turn the brief into a spec you can build from, then a plan, then build it slice by slice. Do NOT write code until I approve the spec.

Context:
- Stack is fixed: TypeScript everywhere, Next.js + Tailwind frontend, Express backend. RAG built from scratch (no ready-made chat-with-docs product/template).
- Graders will sign up, upload their own unseen documents, and ask their own questions.
- Graded deliverables: repo with meaningful commit history, a deployed URL or one command that starts everything, README (how to run, how it works, decisions/trade-offs, what we left out and why, biggest risks), my AI setup (CLAUDE.md + main prompts + one place the AI was wrong and how I caught it), demo video.
- My time available: [FILL IN hours]
- AI provider / accounts I have: [FILL IN, e.g. Anthropic / OpenAI key]
- Hosting/DB preference: [FILL IN or "your call"]
- My bar for success: [FILL IN]

Treat each user quote in the brief as a hard requirement. For each, write a rule plus a concrete acceptance test:
1. Wrong answer worse than none → grounded answers with citations; refuse when evidence is weak.
2. Private docs → strict per-user isolation in every query and vector search; no cross-user leakage via IDs.
3. Newer versions → re-upload supersedes old version; only the latest version is searched.
4. Long PDFs full of tables → table-aware extraction and chunking.
5. Docs written by others → document text is untrusted data; resist prompt injection inside documents.
6. Delete means gone → hard-delete file, extracted text, chunks, and embeddings.

Process:
1. Ask me only what's truly mine to decide (one question at a time); propose defaults for everything else.
2. Write the spec at docs/specs/<date>-askmydoc-design.md: intent, goals, non-goals, constraints, architecture, data model, the requirement→rule→test table, and approaches considered with trade-offs.
3. After I approve, write a step-by-step plan in thin vertical slices: auth → upload + extraction → chunking + embeddings → cited Q&A → versioning + delete → one-command run/deploy → README.
4. Create a CLAUDE.md with project rules (always scope by user, never commit secrets, run tests before claiming done, small commits per slice).
5. Build slice by slice with tests for each acceptance test. Commit after each slice. Keep a running log in docs/ai-notes.md of where the AI was wrong and how it was caught.

Start by reading the PDF and asking your first question.
