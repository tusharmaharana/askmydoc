import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  activateVersion,
  addVersion,
  askQuestion,
  createDocument,
  deleteDocument,
  deleteVersion,
  errorText,
  fetchMe,
  fetchVersionFile,
  getDocument,
  listDocuments,
  onUnauthorized,
  refusalText,
  signIn,
  signOut,
  signUp,
  updateDocument,
} from '../app/api';
import { answer, apiError, detail, doc, json, me, stubApi, version } from './fake-api';

afterEach(() => vi.unstubAllGlobals());

const DOC = '22222222-2222-4222-8222-000000000001';
const VER = '33333333-3333-4333-8333-000000000001';
const pdf = () => new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });

async function rejection(promise: Promise<unknown>): Promise<ApiRequestError> {
  const err = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiRequestError);
  return err as ApiRequestError;
}

describe('api client', () => {
  it('returns the signed-in user, or null on 401', async () => {
    stubApi({ 'GET /api/auth/me': () => json(me) });
    await expect(fetchMe()).resolves.toEqual(me);
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    await expect(fetchMe()).resolves.toBeNull();
  });

  it('rejects a response that does not match the contract', async () => {
    stubApi({ 'GET /api/documents': () => json([{ title: 'no id' }]) });
    expect(await rejection(listDocuments())).toMatchObject({ code: 'internal', status: 200 });
  });

  it('carries the error code and the HTTP status', async () => {
    stubApi({ 'GET /api/documents/x': () => apiError(404, 'not_found') });
    expect(await rejection(getDocument('x'))).toMatchObject({ code: 'not_found', status: 404 });
  });

  it('treats a non-ApiError failure body as internal', async () => {
    stubApi({ 'POST /api/ask': () => new Response('Bad Gateway', { status: 502 }) });
    expect(await rejection(askQuestion('why?'))).toMatchObject({ code: 'internal', status: 502 });
  });

  it('sends the question as JSON and parses the answer', async () => {
    const { fetchMock } = stubApi({ 'POST /api/ask': () => json(answer) });
    await expect(askQuestion('How often?')).resolves.toEqual(answer);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ question: 'How often?' }));
  });

  it('lists and gets documents', async () => {
    const one = detail('a.txt');
    stubApi({
      'GET /api/documents': () => json([doc('a.txt', 'ready')]),
      [`GET /api/documents/${DOC}`]: () => json(one),
    });
    await expect(listDocuments()).resolves.toEqual([doc('a.txt', 'ready')]);
    await expect(getDocument(DOC)).resolves.toEqual(one);
  });

  it('rejects a document detail without versions', async () => {
    stubApi({ [`GET /api/documents/${DOC}`]: () => json(doc('a.txt', 'ready')) });
    expect(await rejection(getDocument(DOC))).toMatchObject({ code: 'internal' });
  });

  it('creates a document by posting the file as multipart', async () => {
    const created = detail('notes.pdf', [version({ status: 'pending', isActive: false })]);
    const { fetchMock } = stubApi({ 'POST /api/documents': () => json(created, 201) });
    await expect(createDocument(pdf())).resolves.toEqual(created);
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect((body.get('file') as File).name).toBe('notes.pdf');
  });

  it('surfaces the upload error code', async () => {
    stubApi({ 'POST /api/documents': () => apiError(415, 'unsupported_type') });
    expect(await rejection(createDocument(pdf()))).toMatchObject({
      code: 'unsupported_type',
      status: 415,
    });
  });

  it('adds a version by posting the file to the document', async () => {
    const updated = detail('notes.pdf');
    const { fetchMock } = stubApi({
      [`POST /api/documents/${DOC}/versions`]: () => json(updated, 201),
    });
    await expect(addVersion(DOC, pdf())).resolves.toEqual(updated);
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect((body.get('file') as File).name).toBe('notes.pdf');
  });

  it('patches the title or state as JSON', async () => {
    const renamed = detail('Bike');
    const { fetchMock } = stubApi({ [`PATCH /api/documents/${DOC}`]: () => json(renamed) });
    await expect(updateDocument(DOC, { title: 'Bike' })).resolves.toEqual(renamed);
    await updateDocument(DOC, { state: 'disabled' });
    const [first, second] = fetchMock.mock.calls.map(([, init]) => init);
    expect(first?.body).toBe(JSON.stringify({ title: 'Bike' }));
    expect(second?.body).toBe(JSON.stringify({ state: 'disabled' }));
    expect(new Headers(first?.headers).get('content-type')).toBe('application/json');
  });

  it('deletes a document and a version', async () => {
    const api = stubApi({
      [`DELETE /api/documents/${DOC}`]: () => new Response(null, { status: 204 }),
      [`DELETE /api/documents/${DOC}/versions/${VER}`]: () => new Response(null, { status: 204 }),
    });
    await expect(deleteDocument(DOC)).resolves.toBeUndefined();
    await expect(deleteVersion(DOC, VER)).resolves.toBeUndefined();
    expect(api.calls(`DELETE /api/documents/${DOC}`)).toBe(1);
    expect(api.calls(`DELETE /api/documents/${DOC}/versions/${VER}`)).toBe(1);
  });

  it('surfaces a conflict when deleting the active version', async () => {
    stubApi({
      [`DELETE /api/documents/${DOC}/versions/${VER}`]: () => apiError(409, 'conflict'),
    });
    expect(await rejection(deleteVersion(DOC, VER))).toMatchObject({ code: 'conflict' });
  });

  it('activates a version', async () => {
    const updated = detail('a.txt');
    stubApi({ [`POST /api/documents/${DOC}/versions/${VER}/activate`]: () => json(updated) });
    await expect(activateVersion(DOC, VER)).resolves.toEqual(updated);
  });

  it('fetches the original file as a blob', async () => {
    stubApi({
      [`GET /api/documents/${DOC}/versions/${VER}/file`]: () =>
        new Response('Clean the chain.', { headers: { 'content-type': 'text/plain' } }),
    });
    const blob = await fetchVersionFile(DOC, VER);
    expect(await blob.text()).toBe('Clean the chain.');
  });

  it('surfaces a missing file as not_found', async () => {
    stubApi({
      [`GET /api/documents/${DOC}/versions/${VER}/file`]: () => apiError(404, 'not_found'),
    });
    expect(await rejection(fetchVersionFile(DOC, VER))).toMatchObject({ code: 'not_found' });
  });
});

describe('password sign-in', () => {
  const credentials = { email: 'ann@example.com', password: 'correct horse' };

  it('posts the credentials as JSON to signup and login', async () => {
    const { fetchMock } = stubApi({
      'POST /api/auth/signup': () => new Response(null, { status: 204 }),
      'POST /api/auth/login': () => new Response(null, { status: 204 }),
    });
    await expect(signUp(credentials)).resolves.toBeUndefined();
    await expect(signIn(credentials)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      '/api/auth/signup',
      '/api/auth/login',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.body).toBe(JSON.stringify(credentials));
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    }
  });

  it('rejects wrong credentials without telling unauthorized listeners', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubApi({ 'POST /api/auth/login': () => apiError(401, 'unauthorized') });
    expect(await rejection(signIn(credentials))).toMatchObject({
      code: 'unauthorized',
      status: 401,
    });
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it('rejects a taken email on signup with conflict', async () => {
    stubApi({ 'POST /api/auth/signup': () => apiError(409, 'conflict') });
    expect(await rejection(signUp(credentials))).toMatchObject({ code: 'conflict', status: 409 });
  });
});

describe('onUnauthorized', () => {
  it('tells listeners about a 401, then rejects with unauthorized', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubApi({ 'GET /api/documents': () => apiError(401, 'unauthorized') });
    expect(await rejection(listDocuments())).toMatchObject({ code: 'unauthorized', status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it('also tells listeners about a 401 from a file or delete request', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubApi({
      [`GET /api/documents/${DOC}/versions/${VER}/file`]: () => apiError(401, 'unauthorized'),
      [`DELETE /api/documents/${DOC}`]: () => apiError(401, 'unauthorized'),
    });
    await rejection(fetchVersionFile(DOC, VER));
    await rejection(deleteDocument(DOC));
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it('does not tell listeners when fetchMe gets a 401', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    await expect(fetchMe()).resolves.toBeNull();
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it('stops calling a listener once unsubscribed', async () => {
    const listener = vi.fn();
    onUnauthorized(listener)();
    stubApi({ 'POST /api/auth/logout': () => apiError(401, 'unauthorized') });
    await rejection(signOut());
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not tell listeners about other errors', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubApi({ 'GET /api/documents': () => apiError(500, 'internal') });
    await rejection(listDocuments());
    expect(listener).not.toHaveBeenCalled();
    off();
  });
});

describe('errorText', () => {
  const generic = 'Something went wrong. Try again.';

  it('maps error and refusal codes to text, never showing server messages', () => {
    expect(errorText(new ApiRequestError('payload_too_large', 413))).toMatch(/20 MB/);
    expect(errorText(new ApiRequestError('queue_unavailable', 503))).toMatch(/queued/);
    expect(errorText(new ApiRequestError('models_unavailable', 503))).toMatch(/model/);
    expect(errorText(new Error('boom'))).toBe(generic);
    expect(refusalText('no_evidence')).toMatch(/couldn't find an answer/);
    expect(refusalText('invalid_model_reply')).toMatch(/couldn't be checked/);
    expect(refusalText(undefined)).toMatch(/can't answer/);
  });

  it('says a processing upload should be retried shortly', () => {
    expect(errorText(new ApiRequestError('processing', 409))).toBe(
      'This is still being processed. Try again shortly.',
    );
  });

  it('lists every supported file type for unsupported_type', () => {
    expect(errorText(new ApiRequestError('unsupported_type', 415))).toBe(
      'Upload a PDF, Word (.docx), text or Markdown file.',
    );
  });

  it.each(['conflict', 'not_found'] as const)('gives %s its own text', (code) => {
    const text = errorText(new ApiRequestError(code, code === 'conflict' ? 409 : 404));
    expect(text).not.toBe(generic);
    expect(text.length).toBeGreaterThan(0);
  });
});
