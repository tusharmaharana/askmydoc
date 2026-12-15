import {
  ApiError,
  AskResponse,
  DocumentDetail,
  DocumentSummary,
  Me,
  type DocumentState,
  type ErrorCode,
  type PasswordCredentials,
} from '@askmydoc/shared';

export class ApiRequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
  ) {
    super(code);
  }
}

const unauthorizedListeners = new Set<() => void>();

/** Calls `listener` whenever a request other than `fetchMe` gets a 401; returns an unsubscribe. */
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

// A body that isn't an ApiError (e.g. the Next proxy failing to reach the api) counts as internal.
async function failure(res: Response): Promise<ApiRequestError> {
  const body: unknown = await res.json().catch(() => null);
  const parsed = ApiError.safeParse(body);
  return new ApiRequestError(parsed.success ? parsed.data.error.code : 'internal', res.status);
}

// fetchMe opts out: its 401 just means "signed out", which is how the session starts.
async function send(path: string, init?: RequestInit, notify = true): Promise<Response> {
  const res = await fetch(path, init);
  if (res.ok) return res;
  if (res.status === 401 && notify) unauthorizedListeners.forEach((listener) => listener());
  throw await failure(res);
}

type Schema<T> = { safeParse(v: unknown): { success: true; data: T } | { success: false } };

async function request<T>(
  path: string,
  schema: Schema<T>,
  init?: RequestInit,
  notify = true,
): Promise<T> {
  const res = await send(path, init, notify);
  const result = schema.safeParse(await res.json().catch(() => null));
  if (!result.success) throw new ApiRequestError('internal', res.status);
  return result.data;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

function fileBody(file: File): RequestInit {
  const form = new FormData();
  form.append('file', file);
  return { method: 'POST', body: form };
}

const documentPath = (id: string) => `/api/documents/${encodeURIComponent(id)}`;
const versionPath = (id: string, vid: string) =>
  `${documentPath(id)}/versions/${encodeURIComponent(vid)}`;

export async function fetchMe(): Promise<Me | null> {
  try {
    return await request('/api/auth/me', Me, undefined, false);
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === 'unauthorized') return null;
    throw err;
  }
}

// A 401 here means wrong credentials, not a lost session, so listeners aren't told.
export async function signUp(credentials: PasswordCredentials): Promise<void> {
  await send('/api/auth/signup', jsonBody('POST', credentials), false);
}

export async function signIn(credentials: PasswordCredentials): Promise<void> {
  await send('/api/auth/login', jsonBody('POST', credentials), false);
}

export async function signOut(): Promise<void> {
  await send('/api/auth/logout', { method: 'POST' });
}

export function listDocuments(): Promise<DocumentSummary[]> {
  return request('/api/documents', DocumentSummary.array());
}

export function getDocument(id: string): Promise<DocumentDetail> {
  return request(documentPath(id), DocumentDetail);
}

export function createDocument(file: File): Promise<DocumentDetail> {
  return request('/api/documents', DocumentDetail, fileBody(file));
}

export function addVersion(id: string, file: File): Promise<DocumentDetail> {
  return request(`${documentPath(id)}/versions`, DocumentDetail, fileBody(file));
}

export function updateDocument(
  id: string,
  patch: { title?: string; state?: DocumentState },
): Promise<DocumentDetail> {
  return request(documentPath(id), DocumentDetail, jsonBody('PATCH', patch));
}

export async function deleteDocument(id: string): Promise<void> {
  await send(documentPath(id), { method: 'DELETE' });
}

export function activateVersion(id: string, vid: string): Promise<DocumentDetail> {
  return request(`${versionPath(id, vid)}/activate`, DocumentDetail, { method: 'POST' });
}

export async function deleteVersion(id: string, vid: string): Promise<void> {
  await send(versionPath(id, vid), { method: 'DELETE' });
}

export async function fetchVersionFile(id: string, vid: string): Promise<Blob> {
  const res = await send(`${versionPath(id, vid)}/file`);
  return res.blob();
}

export function askQuestion(question: string): Promise<AskResponse> {
  return request('/api/ask', AskResponse, jsonBody('POST', { question }));
}

const ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
  unauthorized: 'Your session has ended. Sign in again.',
  not_found: 'That no longer exists. It may have been deleted.',
  conflict: "That can't be done right now. Refresh and try again.",
  processing: 'This is still being processed. Try again shortly.',
  validation: 'That request was not valid. Check your input and try again.',
  payload_too_large: 'That file is too large. The limit is 20 MB.',
  unsupported_type: 'Upload a PDF, Word (.docx), text or Markdown file.',
  models_unavailable: 'The language model is not reachable right now. Try again shortly.',
  queue_unavailable: 'The upload could not be queued for processing. Try again shortly.',
};

export function errorText(err: unknown): string {
  const code = err instanceof ApiRequestError ? err.code : undefined;
  return (code && ERROR_TEXT[code]) || 'Something went wrong. Try again.';
}

const REFUSAL_TEXT: Record<string, string> = {
  no_evidence: "I couldn't find an answer to that in your documents.",
  invalid_model_reply:
    "The model's reply couldn't be checked against your documents, so it isn't shown. Try asking again.",
};

export function refusalText(reason: string | undefined): string {
  return (reason && REFUSAL_TEXT[reason]) || "I can't answer that from your documents.";
}
