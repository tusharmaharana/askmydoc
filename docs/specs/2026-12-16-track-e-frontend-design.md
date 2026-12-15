# Track E — Frontend (AskMyDoc)

Date: 2026-12-16 · Status: draft · Builds on: `docs/specs/2026-12-11-foundation-design.md` (spec 0), `docs/specs/2026-12-13-walking-skeleton-design.md` (spec 1), and the APIs of Tracks A, C and D.

## Intent

Tracks A–D are merged; the web app is still spec 1's single page (upload `.txt`, list titles, ask, one line per citation). Reviewers of the take-home will judge the product by this UI: they sign up, upload their own documents and ask their own questions. Track E replaces the skeleton with the full UI, and makes the brief's promises visible on screen:

- "I need to see where each answer came from" → every citation opens the original file beside the answer, with the quote highlighted.
- "A wrong answer is worse than no answer" → refusals look unmistakably different from answers.
- "I can't have answers coming from the old one" → versions show which file is active, when each was uploaded, and let the user switch.
- "When I delete something, I expect it to be gone" → delete is one menu item away, confirmed.

Success: a first-time user can sign in, upload a PDF/DOCX/TXT/MD file, watch it process, ask a question, click a citation and see the highlighted passage in the original file, manage versions and documents, all without reading docs.

## Goals

### Layout and navigation

```
┌──────────────┬───────────────────────────┬────────────────────────┐
│ AskMyDoc     │  page (Documents / Ask /  │  Viewer (opens from a  │
│              │  What's coming)           │  citation or a file)   │
│ Documents    │                           │  original file, cited  │
│ Ask       •  │                           │  passage highlighted ✕ │
│ What's coming│                           │                        │
│ ──────────── │                           │                        │
│ (avatar) login                           │                        │
│ Sign out     │                           │                        │
└──────────────┴───────────────────────────┴────────────────────────┘
```

- Left sidebar: **Documents**, **Ask**, **What's coming**; at the bottom, the signed-in user (avatar if any, login) and **Sign out**.
- Routes (App Router, all under one client layout holding the sidebar): `/` redirects to `/documents`; `/documents`; `/documents/[id]`; `/ask`; `/coming`.
- Signed out: no sidebar; a centred page with the app name, one line on what it does, and **Sign in with GitHub** (`/api/auth/github`). `?signin=failed` shows the existing failure message.
- **Viewer**: a right-hand panel taking half the content width, opened by a citation or a file row; closable (✕). It closes on ✕, on sign-out and whenever the page changes (e.g. switching between Documents and Ask), so it never shows a file unrelated to the page.
- On narrow screens (< 1024px) the viewer covers the page as an overlay with the same ✕.
- The existing service-status block (`health-status.tsx`) moves to the sidebar foot as a small line, shown only when something is down (builder's call on exact wording).

### Documents page (`/documents`)

- **Upload** button: file picker accepting every type the API accepts (#118): `.pdf,.docx,.txt,.md` plus their mime types, derived from one constant in `apps/web` kept in step with `SUPPORTED_MIME` in `@askmydoc/shared` (a test pins the value against the shared list). Always creates a **new document** (title = filename, renamable later). No "add to existing document" choice here.
- Client-side checks before sending: size ≤ `MAX_UPLOAD_BYTES` and `resolveMime(file.type, file.name)` not null; otherwise show the matching message without calling the API. The API remains the authority.
- After an upload the file input is reset, so the same file can't be submitted twice by accident (#74).
- Table columns: **Name** (link to the document page), **File** (type of the active file, e.g. "PDF", plus progress: "processing…", "failed" from `latestStatus`), **Last updated** (`updatedAt`), **Status** (pill **Enabled** / **Disabled**) followed by a **⋯** menu: **Rename** (the name becomes an inline input: Enter saves with `PATCH { title }`, Esc or clicking elsewhere cancels, a blank title is never sent), **Disable** / **Enable**, and **Delete** in red. Document-level changes live here; the document page holds only file (version) actions.
- Every action's result (upload, rename, enable/disable, delete, mark active, sign out, and the browser-side upload checks) is reported as a toast in the bottom-right corner that disappears after 3 seconds: errors in red as an alert, successes in ink as a status. Load errors of a page stay inline, because they describe the page, not an action; Ask errors stay in the conversation.
- Disabled rows are greyed. A line above the table: "Only enabled documents are used to answer your questions."
- Delete asks for confirmation ("Delete *Leave policy* and all its files? This can't be undone.") before calling `DELETE /api/documents/:id`.
- Empty state: an invitation to upload the first document.
- The list polls (existing `useDocuments`, 2 s) while any document is pending/processing. An older poll reply never overwrites a newer one (#73).

### Document page (`/documents/[id]`)

- A ← back link to Documents, the title, a line "Answers come from the active file", and **Upload** (a new version; `POST /api/documents/:id/versions`, same accept list and checks). The current active file keeps answering until the new one is ready.
- Files table, ordered as the API returns them (active first, then newest): **File** (filename; clicking opens it in the viewer), **Size**, **Uploaded** (`createdAt`), **Status** pill followed by a **⋯** menu.
- Pills: **Active**, **Inactive**, **Processing…** (pending or processing), **Failed** (with the error shown as a tooltip/secondary line in friendly words).
- Menu by status:
  | Row | ⋯ menu |
  |---|---|
  | Active | **Delete** shown disabled with "The active file can't be deleted" |
  | Inactive (ready) | **Mark active**, **Delete** (red) |
  | Processing | no actions (menu disabled) |
  | Failed | **Delete** (red) |
- Delete of a file confirms first. Polls (2 s) while any version is pending/processing.
- No version numbers ("v1, v2") anywhere in the UI; files are identified by filename and upload time.
- Unknown or another user's document → 404 from the API → "This document doesn't exist" with a link back.

### Ask page (`/ask`)

- A conversation for this browser tab: each question as a right-aligned ink chat bubble; each answer as left-aligned reading text followed by its numbered citation markers (highlighter style) at the end of the answer (the API doesn't link citations to sentences; inline placement is #166), and a source list beneath: "1 · Leave policy, page 4".
- Clicking a marker or a source opens the viewer on that version's original file at the cited page with the quote highlighted.
- Refusals: brown text with a dashed left edge, using the existing `refusalText(reason)` wording (`no_evidence`, `invalid_model_reply`), plus a short secondary line.
- Errors from the API: shown in the conversation as an error line with the friendly text; the question stays visible so it can be retried.
- Hint under the input: "Each question is answered on its own. This conversation clears when you reload."
- One question at a time: the input is disabled while a question is in flight; "Thinking…" shows under the question.
- **The conversation and any in-flight request live in the layout** (a React context), not the page: leaving Ask does not cancel the request; returning shows "Thinking…" or the finished answer. The sidebar's **Ask** item shows a pulsing highlighter dot while a question is in flight.
- Cleared by reload and by sign-out. Persisting conversations and follow-up context is #4 (deferred); the conversation state is shaped (list of turns) so #4 can replace it with saved threads.

### Viewer

- Opens with `{ documentId, versionId, page?, quote? }`. Fetches `GET /api/documents/:id` (for title, filename, upload date) and the original file from the route in **#162** (`GET /api/documents/:id/versions/:vid/file`).
- Header: document title, filename, "uploaded <date>", and for PDFs "page N of M"; ✕ closes.
- Rendering per type (all in the browser, loaded lazily when the viewer first opens):
  - **PDF**: `pdfjs-dist`. All pages in one scrolling column, each drawn as it nears the screen; open scrolled to the cited page, and the header's "page N of M" follows the page most in view (no page buttons); find the quote in that page's text layer, normalising whitespace, ligatures and hyphenation, and highlight the matching span(s). If not found on that page, show the page without a highlight and a note "Couldn't mark the exact passage on this page".
  - **DOCX**: `docx-preview` renders to HTML; highlight the first normalised match of the quote and scroll to it. No page numbers (the citation's page is not meaningful here).
  - **TXT**: shown as preformatted text; highlight and scroll to the match.
  - **MD**: rendered as Markdown (sanitised, no raw HTML); highlight and scroll to the match.
- Opened from a file row (no quote): show the file from the top, no highlight.
- File deleted since the answer: the viewer reads `GET /api/documents/:id` first; if the document or the version is missing it shows "This file has been deleted." and does not request the file. (Builder's call, settled in review.)
- Quote matching on every type: normalise whitespace, ligatures and line-break hyphenation. For a PDF, search the cited page first (citation pages are LlamaParse's 1-based physical page numbers, the same as pdf.js); if not found there, search the other pages and jump to the first match; if still not found, show the cited page with the "Couldn't mark the exact passage" note. For DOCX/TXT/MD, highlight the first match (TXT/MD are one page; DOCX page numbers aren't physical). (Builder's call, settled in review.)
- Document text is untrusted (rule 3): the viewer never executes content from files (no raw HTML in Markdown, DOCX rendered without scripts, links open nothing automatically).
- A 404 from the file route (the version was deleted after the document detail loaded) shows "This file has been deleted.", like a version missing from the detail. A mime type with no renderer shows "Preview not available for this file type." Track E does not touch the API or the contract.
- Any other error from the file route (or from reading the document) shows "Could not load this file." (Builder's call, settled in review.)

### What's coming (`/coming`)

Static page in `apps/web` (not fetched from GitHub): title, "Features we're planning. Nothing here works yet.", two groups of title + one-line description:

- **Soon**: Conversations that remember (#4) · Answers that appear as they're written (#9) · Scanned PDFs (#136) · Delete your account (#3)
- **Later**: More ways to sign in (#1, #2) · Run it at home (#5) · Sharper answers (#107) · Know what's inside (#163) · Folders and tags (#164) · More file types (#165)

Issue numbers are not shown to users; they are kept as an `issues` field on each entry of the page's data array so the list can be checked against GitHub by hand.

### Sessions and errors

- Any 401 from any API call after sign-in returns the whole UI to the signed-out page (#75), clearing the conversation and closing the viewer.
- Sign-out clears the conversation and the viewer.
- Friendly text for every `ErrorCode`, including `processing` ("This is still being processed. Try again shortly.") (#97), `conflict`, `not_found`, and `unsupported_type` updated to the real list ("Upload a PDF, Word (.docx), text or Markdown file.").

### Visual direction: "the highlighter"

One idea carries the identity: evidence is marked like a highlighter on a contract. Tokens (in `globals.css` via Tailwind theme):

| Token | Hex | Use |
|---|---|---|
| paper | `#EDF0F3` | app background |
| sheet | `#FBFCFD` | panels, viewer |
| ink | `#1B2A41` | text, sidebar, question bubbles, primary buttons, Active/Enabled pills |
| muted | `#5D6B7E` | secondary text |
| rule | `#D3D9E1` | dividers, table rules, inactive pill borders |
| marker | `#EFE45A` | **only** evidence: citation markers, highlighted quotes, the in-flight dot |
| refuse | `#8A5A44` | refusals, Failed pills |
| danger | `#B42318` | Delete menu items |

- Type: one font, **Inter**, via `next/font/google`, everywhere (titles, answers, tables, viewer text, controls). Hierarchy comes from the size scale and weight: titles semibold, names medium, pills semibold at the small size.
- Sentence case everywhere; no all-caps labels; buttons say what they do ("Upload document", "Upload new version", "Mark active", "Delete").
- Visible keyboard focus; menus and dialogs keyboard-operable (Esc closes, focus returns); `prefers-reduced-motion` stops the dot's pulse. The mockup files are reference only (`.superpowers/brainstorm/…/look-v6.html`, `look-v8.html`, local).

## Non-goals

| Not in Track E | Where |
|---|---|
| The file route and any contract change | #162 (Track C lane / shared) |
| Saved conversations, follow-up context | #4 |
| Streaming answers | #9 |
| Folders, summaries, more file types | #163, #164, #165 |
| Inline citation markers | #166 |
| Asking within one document | not planned |
| Drag-and-drop upload | not planned (builder may add if trivial) |

## Anti-goals

- Editing outside `apps/web/**` (plus this spec, the plan, `docs/ai-notes.md`).
- Rendering anything from a document as live HTML/script (rule 3).
- A citation or answer shown without the refusal styling when `refused` is true, or an answer shown without its sources.
- Generic SaaS look (identical cards, gradients, all-caps eyebrows): the highlighter must stay the one accent.

## Approaches

- **Viewer content**: extracted text (`version_pages`) with highlights vs. **original file** (chosen by the user: looks like the real document). Needs #162.
- **Rendering the original**: **per-type in the browser** (chosen: pdf.js for PDF, docx-preview for DOCX, text/Markdown for TXT/MD; highlight works; ~1 MB lazy-loaded) vs. browser's native PDF iframe (no highlight, no DOCX) vs. server-side conversion to PDF (outside lane, heavy).
- **Ask history**: in-tab conversation lost on reload (chosen) vs. last answer only. Persistence is #4.
- **State across tabs**: conversation and viewer in a layout-level context (chosen) vs. per-page state (would lose in-flight answers on navigation).
- **What's coming**: static page (chosen: no token, no external call) vs. live from GitHub issues.
- **Citation markers**: **at the end of the answer** (chosen) vs. guessed inline placement in the browser (wrong placement hurts trust) vs. server-placed markers (outside lane; #166).
- **Upload targets**: separate (chosen: Documents page creates new documents, document page adds versions) vs. a "which document?" choice on every upload.

## Testing

Vitest + Testing Library (jsdom), fake `fetch` as in `apps/web/test/fake-api.ts`; no real API, models or files from the network (rule 7). Every goal above has a component test; the viewer's quote-matching is a pure function with unit tests (whitespace, hyphenation, ligatures, not found); pdf.js and docx-preview are mocked at the module boundary in component tests.

## Delivery

Branch `track-e-frontend`; one PR closing #73, #74, #75, #97, #118 and the issues the plan's Task 0 creates (one per plan task, milestone "Track E - Frontend"). #162 is not closed by this PR.

## Left to the builder

Component and file split inside `apps/web/app`; exact copy for empty states and secondary lines; the date formatting helper (relative "Today, 09:41" / "Yesterday" for recent, full date otherwise, local time); menu/dialog implementation (hand-written, accessible, no UI kit required); poll cadence on the document page; how pdf.js's worker is bundled with this Next version (read `node_modules/next/dist/docs/` first).
