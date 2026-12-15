# Track E — Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace spec 1's single-page web skeleton with the full UI: sidebar (Documents, Ask, What's coming, account), document and version management, an in-tab Ask conversation, and a viewer that opens the original file with the cited quote highlighted.

**Architecture:** Next.js App Router pages under the root layout, which renders one client `AppShell` (session gate + sidebar + viewer panel) and three React contexts that outlive page changes: session, conversation, viewer. All API access goes through `apps/web/app/api.ts`. The viewer lazy-loads one renderer per file type (pdf.js, docx-preview, react-markdown, plain text) and marks the quote with one shared DOM helper.

**Tech Stack:** Next.js 16 (App Router), React 19, Tailwind 4, `next/font/google` (Literata, Public Sans), `pdfjs-dist`, `docx-preview`, `react-markdown`, Vitest + Testing Library (jsdom).

**Spec:** `docs/specs/2026-12-16-track-e-frontend-design.md` (builds on spec 0, spec 1 and the Track A/C/D specs in `docs/specs/`)

## Global Constraints

- Write only `apps/web/**`, this plan, the Track E spec and `docs/ai-notes.md`. Need a change in `packages/shared` or the API? Open an issue and stop.
- Read `apps/web/AGENTS.md` and the relevant guide in `node_modules/next/dist/docs/` before writing Next-specific code (routing, layouts, `redirect`, fonts, client components, bundling workers). This Next version differs from training data.
- Tests use the fake `fetch` (`apps/web/test/fake-api.ts` `stubApi`); never the real API, models or network. Mock `pdfjs-dist` and `docx-preview` at the module boundary in component tests.
- Document text is untrusted (rule 3): no `dangerouslySetInnerHTML` of file content, Markdown without raw HTML, DOCX rendered with scripts off; nothing from a file is executed.
- No version numbers ("v1", "Version 3") anywhere in the UI. Files are named by filename and upload time.
- Copy is sentence case, no all-caps labels. Exact strings fixed by the spec are quoted in tasks; reuse them verbatim.
- Highlighter `#EFE45A` is used only for evidence (citation markers, highlighted quotes, in-flight dot).
- Colour tokens (Tailwind theme in `globals.css`): paper `#EDF0F3`, sheet `#FBFCFD`, ink `#1B2A41`, muted `#5D6B7E`, rule `#D3D9E1`, marker `#EFE45A`, refuse `#8A5A44`, danger `#B42318`.
- Keyboard: every menu and dialog opens/closes from the keyboard, Esc closes, focus returns to the trigger; visible focus rings; `prefers-reduced-motion` disables the pulse.
- One commit per issue, ≤ ~200 production lines (tests excluded); split a task into runnable commits if larger. Conventional subject with the issue number; body says why. Before each commit run `npm test && npm run typecheck && npm run lint` and show the output.
- No `TODO`/`FIXME`/commented-out code; comments only for the why.
- New dependencies go in `apps/web/package.json` only; on lockfile conflict run `npm install`.

## Review Focus

1. **Sign-out or a 401 while a question is in flight:** the late answer must not appear in the next session's conversation → Task 6 test `a reply that arrives after sign-out is dropped`.
2. **Quote text differs from the rendered text** (line breaks, double spaces, `ﬁ` ligature, `exam-\nple` hyphenation): it is still highlighted → Task 7 `findQuote` tests.
3. **Markdown upload from a browser that sends an empty or `application/octet-stream` type:** accepted client-side (extension decides) → Task 1 `checkUpload` test.
4. **Double-click on Delete / Mark active / Upload:** exactly one request → Task 4 and Task 5 tests `confirm sends one request when clicked twice`.
5. **Citation to a file deleted after the answer:** viewer says "This file has been deleted." and does not request the file → Task 7 test.

---

### Task 0: Issues and plan

- [ ] **Step 1:** On branch `track-e-frontend`. Open issues, milestone "Track E - Frontend", labels `track-e` + type, each with goal + acceptance copied from its task:
  - E1 "Web: API client for documents, versions and files" (`feature`) — Task 1
  - E2 "Web: app shell, sidebar, signed-out page and theme" (`feature`) — Task 2
  - E3 "Web: menu, confirm dialog, pills and date formatting" (`feature`) — Task 3
  - E4 "Web: Documents page" (`feature`) — Task 4
  - E5 "Web: document page with files and versions" (`feature`) — Task 5
  - E6 "Web: Ask conversation that survives tab switches" (`feature`) — Task 6
  - E7 "Web: document viewer with text and Markdown files" (`feature`) — Task 7
  - E8 "Web: PDF viewer with highlighted quote" (`feature`) — Task 8
  - E9 "Web: DOCX viewer with highlighted quote" (`feature`) — Task 9
  - E10 "Web: What's coming page" (`feature`) — Task 10
  - Set milestone "Track E - Frontend" on #73, #74, #75, #97, #118. Add `in-progress` to those and E1–E10.
- [ ] **Step 2:** Commit this plan: `docs: Track E implementation plan (#167)`.

### Task 1: API client and upload rules (E1, #97)

**Files:** Modify `apps/web/app/api.ts`; Create `apps/web/app/upload-rules.ts`; Test `apps/web/test/api.test.ts`, create `apps/web/test/upload-rules.test.ts`; extend `apps/web/test/fake-api.ts` with `version(...)` and `detail(...)` builders.

**Interfaces — Produces** (all in `api.ts`; every call throws `ApiRequestError` on non-2xx):
- `class ApiRequestError extends Error { code: ErrorCode; status: number }`
- `onUnauthorized(listener: () => void): () => void` — every request except `fetchMe` calls the listeners on a 401, then throws.
- `listDocuments(): Promise<DocumentSummary[]>`, `getDocument(id: string): Promise<DocumentDetail>`
- `createDocument(file: File): Promise<DocumentDetail>` (`POST /api/documents`), `addVersion(id: string, file: File): Promise<DocumentDetail>` (`POST /api/documents/:id/versions`)
- `updateDocument(id: string, patch: { title?: string; state?: DocumentState }): Promise<DocumentDetail>` (`PATCH`)
- `deleteDocument(id: string): Promise<void>`, `activateVersion(id: string, vid: string): Promise<DocumentDetail>`, `deleteVersion(id: string, vid: string): Promise<void>`
- `fetchVersionFile(id: string, vid: string): Promise<Blob>` — `GET /api/documents/:id/versions/:vid/file` (#162).
- `askQuestion`, `fetchMe`, `signOut`, `errorText`, `refusalText` keep their signatures; `uploadDocument` is removed (replaced by `createDocument`).
- `upload-rules.ts`: `UPLOAD_ACCEPT: string` = `'.pdf,.docx,.txt,.md,' + SUPPORTED_MIME.join(',')`; `checkUpload(file: File): 'payload_too_large' | 'unsupported_type' | null` using `MAX_UPLOAD_BYTES` and `resolveMime(file.type, file.name)`.

- [ ] **Step 1: Failing tests**
  - Each new call hits the right method + path (`stubApi` keys) and parses with the shared schema; a body failing the schema → `ApiRequestError('internal')`.
  - `onUnauthorized`: `listDocuments` 401 → listener called once and the call rejects with code `unauthorized`; `fetchMe` 401 → listener not called, returns `null`; unsubscribe stops calls.
  - `errorText`: `processing` → "This is still being processed. Try again shortly." (#97); `unsupported_type` → "Upload a PDF, Word (.docx), text or Markdown file."; `conflict` and `not_found` → non-generic text (not "Something went wrong. Try again.").
  - `checkUpload`: 20 MB + 1 byte → `payload_too_large`; `notes.md` with type `''` → null; `notes.md` with `application/octet-stream` → null; `a.png` `image/png` → `unsupported_type`; `UPLOAD_ACCEPT` contains every `SUPPORTED_MIME` entry and `.md`.
- [ ] **Step 2:** `npm test -w apps/web -- api upload-rules` → FAIL.
- [ ] **Step 3:** Implement. Existing callers of `uploadDocument` move to `createDocument` (they are replaced in Task 4; keep `documents.tsx` compiling until then).
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web API client for documents, versions and files (#167, #97)`.

### Task 2: App shell, session, sidebar, theme (E2, #75)

**Files:** Modify `apps/web/app/layout.tsx`, `apps/web/app/page.tsx`, `apps/web/app/globals.css`, `apps/web/app/health-status.tsx`; Create `apps/web/app/session.tsx`, `apps/web/app/app-shell.tsx`, `apps/web/app/sidebar.tsx`, `apps/web/app/sign-in.tsx`, placeholder pages `apps/web/app/documents/page.tsx`, `apps/web/app/ask/page.tsx`, `apps/web/app/coming/page.tsx` (one heading each; filled by later tasks); Delete `apps/web/app/workspace.tsx` and its test once replaced (move its still-valid cases into `app-shell.test.tsx`). Test `apps/web/test/app-shell.test.tsx`.

**Interfaces — Produces:**
- `session.tsx`: `SessionProvider({ children })`; `useSession(): { me: Me; signOut(): Promise<void>; onSignedOut(listener: () => void): () => void }` (only usable inside the signed-in shell). Subscribes to `onUnauthorized` → switches to signed out and fires `onSignedOut` listeners; `signOut` also fires them.
- `AppShell({ children })` rendered by the root layout: loading → "Loading…"; `fetchMe` error → "Could not check whether you are signed in."; signed out → `<SignIn />` (no sidebar); signed in → sidebar + `<main>` + viewer slot (`ViewerPanel` arrives in Task 7; leave a right-hand slot).
- `Sidebar`: links **Documents** `/documents`, **Ask** `/ask`, **What's coming** `/coming` (current one marked `aria-current="page"`); foot: avatar (if `avatarUrl`), login, **Sign out** button, then `HealthStatus` reduced to one line shown only when something is down. Accepts `askBusy: boolean` (dot next to Ask, `aria-label="Answer in progress"`) — wired in Task 6.
- `/` → `redirect('/documents')`.
- Fonts via `next/font/google`: Literata → CSS var `--font-reading`, Public Sans → `--font-ui`; tokens from Global Constraints as Tailwind theme colours.

- [ ] **Step 1: Failing tests** (`app-shell.test.tsx`, mock `next/navigation` `usePathname`)
  - Signed out: shows "Sign in with GitHub" link to `/api/auth/github`, no sidebar links; `?signin=failed` shows "Sign-in with GitHub failed. Please try again."
  - Signed in: sidebar has the three links and `octocat`; current path link has `aria-current="page"`.
  - Sign out → signed-out page; sign-out failure shows the error text and stays signed in.
  - #75: any API call made by a child returning 401 → signed-out page appears.
  - Health line hidden when all up, shown when `/api/health` reports a part down.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Keep `layout.tsx` a server component that renders the client `AppShell`.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web app shell, sidebar and sign-in page (#168, #75)`.

### Task 3: UI primitives and formatting (E3)

**Files:** Create `apps/web/app/ui/action-menu.tsx`, `apps/web/app/ui/confirm-dialog.tsx`, `apps/web/app/ui/pill.tsx`, `apps/web/app/format.ts`; Tests `apps/web/test/ui.test.tsx`, `apps/web/test/format.test.ts`.

**Interfaces — Produces:**
- `ActionMenu({ label: string; items: MenuItem[] })`, `MenuItem = { label: string; onSelect(): void; danger?: boolean; disabled?: boolean; hint?: string }`. Trigger is a `⋯` button with `aria-label={label}`, `aria-haspopup="menu"`; items are `role="menuitem"`; `danger` items use the danger colour; disabled items show `hint`. With `items.length === 0` the trigger is disabled.
- `ConfirmDialog({ open: boolean; title: string; body: string; confirmLabel: string; onConfirm(): Promise<void>; onCancel(): void })` — native `<dialog>`; confirm button disabled while `onConfirm` is pending (so a double click sends once).
- `Pill({ tone: 'ink' | 'muted' | 'refuse'; children })`.
- `formatWhen(iso: string, now = new Date()): string` → `Today, 09:41` / `Yesterday, 18:20` / `14 Dec 2026, 16:02` (local time, 24 h). `formatSize(bytes: number): string` → `12 KB`, `1.1 MB`, `340 KB`.

- [ ] **Step 1: Failing tests**: menu opens on click and on Enter, arrow keys move, Esc closes and refocuses the trigger, selecting calls `onSelect` once and closes; disabled item doesn't call and shows its hint; dialog confirm called once on double click; Esc cancels; `formatWhen` for same day / previous day / older (fixed `now`); `formatSize` for 12 288, 1 153 434, 348 160.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web menu, confirm dialog, pills and date formatting (#169)`.

### Task 4: Documents page (E4, #73, #74, #118)

**Files:** Create `apps/web/app/documents/page.tsx` (replace placeholder), `apps/web/app/documents/documents-table.tsx`, `apps/web/app/documents/upload-button.tsx`; Modify `apps/web/app/use-documents.ts`; Delete `apps/web/app/documents.tsx`; Tests `apps/web/test/documents-page.test.tsx`, `apps/web/test/use-documents.test.tsx`.

**Interfaces:**
- Consumes: Task 1 calls, `UPLOAD_ACCEPT`, `checkUpload`; Task 3 primitives, `formatWhen`.
- Produces: `UploadButton({ label: string; onUpload(file: File): Promise<void> })` — hidden file input with `accept={UPLOAD_ACCEPT}`, runs `checkUpload` first (shows `errorText` of the code, no request), resets `input.value` after every attempt (#74), disabled while uploading. Reused in Task 5. `useDocuments()` keeps `{ documents, failed, refresh }`.

- [ ] **Step 1: Failing tests**
  - Table columns Name / File / Last updated / Status; Name links to `/documents/<id>`; File shows `PDF` from `activeVersion.mime` (map: pdf→PDF, docx→Word, txt→Text, md→Markdown) plus "processing…" or "failed" from `latestStatus`; Last updated uses `formatWhen(updatedAt)`.
  - Enabled row: pill "Enabled", menu "Disable", "Delete" (danger); disabled row greyed, pill "Disabled", menu "Enable". Disable → `PATCH {state:'disabled'}` then list refresh.
  - Delete → dialog "Delete *Leave policy* and all its files? This can't be undone." → confirm → one `DELETE`, row gone; double click sends one request; cancel sends none.
  - Line "Only enabled documents are used to answer your questions." shown; empty list shows an invitation with the upload button.
  - #118: the file input's `accept` equals `UPLOAD_ACCEPT`; a `.md` file uploads via `POST /api/documents`.
  - #74: after a successful upload the input's `value` is `''`.
  - Oversized file → "That file is too large. The limit is 20 MB." and no request.
  - #73 (`use-documents.test.tsx`): poll A started before poll B but resolving after it → B's list stays.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. #73: a request counter in `refresh`; only the latest request's reply is applied.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web Documents page (#170, #73, #74, #118)`. Split if over ~200 lines (e.g. `UploadButton` + #74/#118 first).

### Task 5: Document page (E5)

**Files:** Create `apps/web/app/documents/[id]/page.tsx`, `apps/web/app/documents/[id]/files-table.tsx`, `apps/web/app/documents/[id]/title-editor.tsx`, `apps/web/app/use-document.ts`; Test `apps/web/test/document-page.test.tsx`.

**Interfaces:**
- Consumes: Task 1, Task 3, `UploadButton` (Task 4), `useViewer().open` (Task 7 — until then pass an `onOpenFile(versionId)` prop from the page that is a no-op; Task 7 wires it).
- Produces: `useDocument(id: string): { document: DocumentDetail | null; missing: boolean; failed: boolean; refresh(): Promise<void> }` — polls every 2 s while any version is `pending`/`processing`; same stale-reply guard as `useDocuments`.

- [ ] **Step 1: Failing tests**
  - Heading = title; **Rename** → inline input, Enter saves (`PATCH {title}`), Esc cancels, blank title not sent.
  - Line "Answers come from the active file"; **Upload new version** → `POST /api/documents/:id/versions`.
  - Files table columns File / Size / Uploaded / Status in API order; no text matches `/\bv\d+\b|version \d/i` anywhere on the page.
  - Pills: Active, Inactive, Processing…, Failed (failed row shows `error` in friendly words: the raw code is never shown).
  - Menus: active → only "Delete" disabled with hint "The active file can't be deleted"; inactive ready → "Mark active" (`POST …/activate`, one request on double click) and "Delete" (danger, confirm "Delete *leave.txt*? This can't be undone."); processing → trigger disabled; failed → "Delete" only.
  - Clicking a filename calls `onOpenFile(versionId)`.
  - API 404 → "This document doesn't exist" with a link to `/documents`.
  - Polls while a version is processing and stops when none is.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web document page with files and versions (#171)`.

### Task 6: Ask conversation (E6)

**Files:** Create `apps/web/app/ask/conversation.tsx`, `apps/web/app/ask/page.tsx` (replace placeholder), `apps/web/app/ask/answer.tsx`; Modify `apps/web/app/app-shell.tsx` (provider + `askBusy`), Delete `apps/web/app/ask-panel.tsx`; Test `apps/web/test/ask.test.tsx`.

**Interfaces — Produces:**
- `type Turn = { id: string; question: string } & ({ state: 'pending' } | { state: 'answered'; reply: AskResponse } | { state: 'failed'; error: string })`
- `ConversationProvider({ children })` (inside the signed-in shell, so it outlives page changes); `useConversation(): { turns: Turn[]; busy: boolean; ask(question: string): void; clear(): void }`. Clears on `useSession().onSignedOut`; a reply for a turn that no longer exists is dropped (generation counter).
- `Answer({ reply: AskResponse; onCite(c: Citation): void })`: answer text in the reading font, then markers `1`, `2`… at the end (buttons, `aria-label="Source 1: Leave policy, page 4"`), then a source list `1 · Leave policy, page 4`. Refusals: `refusalText(reason)` in refuse style with secondary line "Nothing in your enabled documents answered this, so no answer is given."

- [ ] **Step 1: Failing tests**
  - Question shows as a right-aligned bubble; "Thinking…" while pending; input disabled while busy.
  - Answer with two citations → markers 1 and 2 after the text and two source lines; clicking either calls `onCite` with that citation.
  - Refusal shows `refusalText` and no markers; API error shows `errorText` and keeps the question.
  - Hint "Each question is answered on its own. This conversation clears when you reload." present.
  - Navigate away while pending (unmount the page, keep the provider) → resolve → remount → answer shown; sidebar Ask has the "Answer in progress" dot while pending only.
  - `a reply that arrives after sign-out is dropped`: ask, sign out, sign in again, resolve → no turns shown.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; `onCite` is a no-op until Task 7.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web Ask conversation that survives tab switches (#172)`.

### Task 7: Viewer, quote marking, text and Markdown (E7)

**Files:** Create `apps/web/app/viewer/viewer-context.tsx`, `apps/web/app/viewer/viewer-panel.tsx`, `apps/web/app/viewer/mark-quote.ts`, `apps/web/app/viewer/text-view.tsx`; Modify `app-shell.tsx` (provider + panel), `ask/page.tsx` and `documents/[id]/page.tsx` (wire `open`); add `react-markdown` to `apps/web/package.json`; Tests `apps/web/test/mark-quote.test.ts`, `apps/web/test/viewer.test.tsx`.

**Interfaces — Produces:**
- `type ViewerTarget = { documentId: string; versionId: string; page?: number; quote?: string }`; `ViewerProvider`; `useViewer(): { target: ViewerTarget | null; open(t: ViewerTarget): void; close(): void }`. Closed on `onSignedOut`.
- `findQuote(text: string, quote: string): { start: number; end: number } | null` — indexes into the original `text`; matching collapses whitespace runs to one space, maps ligatures (`ﬁ ﬂ ﬀ ﬃ ﬄ` → letters), drops a hyphen followed by a line break, and treats curly and straight quotes alike.
- `markQuote(root: HTMLElement, quote: string): HTMLElement | null` — concatenates the text nodes under `root`, runs `findQuote`, wraps the matched range (across nodes) in `<mark data-quote>` elements styled with the marker colour; returns the first mark (caller scrolls it into view).
- `RendererProps = { blob: Blob; page?: number; quote?: string; onPageCount?(n: number): void }`; `ViewerPanel` picks a renderer by the version's `mime` with `React.lazy`: `text/plain` and `text/markdown` → `TextView` (this task), PDF → `PdfView` (Task 8), DOCX → `DocxView` (Task 9; until then a "Preview not available yet" placeholder).

**Viewer flow:** `getDocument(documentId)` → document or version missing (404 or not in `versions`) → "This file has been deleted." (no file request). Else header: title, filename, "uploaded <formatWhen(createdAt)>", ✕ (`aria-label="Close viewer"`); then `fetchVersionFile` → 404 → "Preview not available yet"; else render. Under 1024px the panel is a full overlay.

- [ ] **Step 1: Failing tests**
  - `findQuote`: exact; extra spaces and newlines; `ﬁnal` vs `final`; `exam-\nple` vs `example`; curly quotes; not found → null; returned range slices the original text.
  - `markQuote` across two text nodes (`<p>Full-time <b>employees</b> get</p>`) wraps both parts; no match → null and DOM unchanged.
  - Viewer: citation click on Ask opens panel with the document title and filename; TXT blob → text shown, quote inside a `mark`; Markdown blob with `<script>` and `<img onerror>` → rendered as text, no `script` or `img` element; deleted version → "This file has been deleted." and `fetchVersionFile` not called; file route 404 → "Preview not available yet"; ✕ closes; panel stays open after navigating to `/documents`; opening a file row (no quote) shows it with no `mark`; sign-out closes it.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `react-markdown` with no `rehype-raw`; links rendered as plain text spans.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web document viewer with highlighted quotes (#173)`. Split `mark-quote` into its own commit if over ~200 lines.

### Task 8: PDF renderer (E8)

**Files:** Create `apps/web/app/viewer/pdf-view.tsx`; Modify `viewer-panel.tsx`; add `pdfjs-dist` to `apps/web/package.json`; Test `apps/web/test/pdf-view.test.tsx` (mocks `pdfjs-dist`).

**Interfaces:** Consumes `RendererProps`, `markQuote`. Produces `PdfView`.

- Renders one page at a time to a canvas plus pdf.js's text layer; header shows "page N of M"; prev/next buttons.
- Start page = `page` (clamped to 1…M). After rendering the text layer, `markQuote(textLayer, quote)`; if null, search the other pages' text content (`getTextContent`) in order and jump to the first page containing the quote; if none, stay on the cited page and show "Couldn't mark the exact passage on this page".
- Worker setup per the Next docs for this version (the builder decides how; must not load from a CDN).

- [ ] **Step 1: Failing tests** (fake pdf.js document with 3 pages of known text): opens on `page: 2`; quote on page 2 → marked; quote only on page 3 → shows page 3, marked; quote nowhere → page 2 + the note; next/prev change "page N of 3"; no quote → no mark, page 1.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass. Also run `npm run build -w apps/web` once and confirm it succeeds (worker bundling).
- [ ] **Step 5:** Full check; commit `feat: web PDF viewer with highlighted quote (#174)`.

### Task 9: DOCX renderer (E9)

**Files:** Create `apps/web/app/viewer/docx-view.tsx`; Modify `viewer-panel.tsx`; add `docx-preview` to `apps/web/package.json`; Test `apps/web/test/docx-view.test.tsx` (mocks `docx-preview`).

- `renderAsync(blob, container, undefined, { ignoreLastRenderedPageBreak: true, renderComments: false, … })`; then strip any `script` element and `on*` attributes from the container before `markQuote(container, quote)`; scroll to the mark. No page numbers in the header.

- [ ] **Step 1: Failing tests**: mock `renderAsync` writes `<p>Full-time employees get 25 days</p><script>x</script><a onclick="x">l</a>` → quote marked, no `script`, no `onclick` attribute; no quote → no mark.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web DOCX viewer with highlighted quote (#175)`.

### Task 10: What's coming (E10)

**Files:** Create `apps/web/app/coming/page.tsx` (replace placeholder), `apps/web/app/coming/features.ts`; Test `apps/web/test/coming.test.tsx`.

**Interfaces — Produces:** `FEATURES: { group: 'Soon' | 'Later'; title: string; description: string; issues: number[] }[]`.

Content (verbatim):
- Soon: "Conversations that remember" — "Ask follow-up questions that build on earlier ones, and find past conversations again later." [4]; "Answers that appear as they are written" — "See the answer word by word instead of waiting for the whole reply." [9]; "Scanned PDFs" — "Ask questions about scanned paper documents, not only PDFs with selectable text." [136]; "Delete your account" — "Remove your account and everything in it in one step." [3]
- Later: "More ways to sign in" — "Sign in with Google, or with a link sent to your email." [1, 2]; "Run it at home" — "Host AskMyDoc on a home computer for everyone in your household." [5]; "Sharper answers" — "A second check ranks the passages found in your documents, so answers draw on the most relevant ones." [107]; "Know what's inside" — "A short summary and the key points of each document, with citations, right after upload." [163]; "Folders and tags" — "Group documents (Home, Work, Insurance) and ask within a group." [164]; "More file types" — "Upload spreadsheets, slides, emails and photos of documents." [165]

- [ ] **Step 1: Failing tests**: heading "What's coming", line "Features we're planning. Nothing here works yet.", groups Soon (4 items) and Later (6) with the titles above; no `#` issue number rendered.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Pass.
- [ ] **Step 5:** Full check; commit `feat: web What's coming page (#176)`.

### Finish

- [ ] Whole-branch review (Opus, high effort) against the spec and Review Focus; fix or open issues for findings.
- [ ] Run the app (`npm run dev`) and click through sign-in, upload, ask, citation, versions; report what couldn't be checked (the viewer's real file route waits on #162).
- [ ] Push `track-e-frontend`, open the PR: `Closes #73, Closes #74, Closes #75, Closes #97, Closes #118, Closes #167 … Closes #176`. Do not merge.
