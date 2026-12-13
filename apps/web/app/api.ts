import {
  ApiError,
  AskResponse,
  DocumentSummary,
  Me,
  type ErrorCode,
  type DocumentSummary as DocumentSummaryType,
} from '@askmydoc/shared';

export class ApiRequestError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

// A body that isn't an ApiError (e.g. the Next proxy failing to reach the api) counts as internal.
async function failure(res: Response): Promise<ApiRequestError> {
  const body: unknown = await res.json().catch(() => null);
  const parsed = ApiError.safeParse(body);
  return new ApiRequestError(parsed.success ? parsed.data.error.code : 'internal');
}

type Schema<T> = { safeParse(v: unknown): { success: true; data: T } | { success: false } };

async function request<T>(path: string, schema: Schema<T>, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw await failure(res);
  const result = schema.safeParse(await res.json().catch(() => null));
  if (!result.success) throw new ApiRequestError('internal');
  return result.data;
}

export async function fetchMe(): Promise<Me | null> {
  try {
    return await request('/api/auth/me', Me);
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === 'unauthorized') return null;
    throw err;
  }
}

export async function signOut(): Promise<void> {
  const res = await fetch('/api/auth/logout', { method: 'POST' });
  if (!res.ok) throw await failure(res);
}

export function listDocuments(): Promise<DocumentSummaryType[]> {
  return request('/api/documents', DocumentSummary.array());
}

export async function uploadDocument(file: File): Promise<void> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/documents', { method: 'POST', body: form });
  if (!res.ok) throw await failure(res);
}

export function askQuestion(question: string): Promise<AskResponse> {
  return request('/api/ask', AskResponse, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  });
}

const ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
  unauthorized: 'Your session has ended. Sign in again.',
  validation: 'That request was not valid. Check your input and try again.',
  payload_too_large: 'That file is too large. The limit is 20 MB.',
  unsupported_type: 'Only .txt files can be uploaded for now.',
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
