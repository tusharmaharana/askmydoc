import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  askQuestion,
  errorText,
  fetchMe,
  listDocuments,
  refusalText,
  uploadDocument,
} from '../app/api';
import { answer, apiError, json, me, stubApi } from './fake-api';

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('returns the signed-in user, or null on 401', async () => {
    stubApi({ 'GET /api/auth/me': () => json(me) });
    await expect(fetchMe()).resolves.toEqual(me);
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'unauthorized') });
    await expect(fetchMe()).resolves.toBeNull();
  });

  it('rejects a response that does not match the contract', async () => {
    stubApi({ 'GET /api/documents': () => json([{ title: 'no id' }]) });
    await expect(listDocuments()).rejects.toEqual(new ApiRequestError('internal'));
  });

  it('posts the file as multipart and surfaces the error code', async () => {
    const { fetchMock } = stubApi({
      'POST /api/documents': () => apiError(415, 'unsupported_type'),
    });
    const file = new File(['hi'], 'notes.pdf', { type: 'application/pdf' });
    const err = await uploadDocument(file).catch((e: unknown) => e);
    expect(err).toEqual(new ApiRequestError('unsupported_type'));
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect((body.get('file') as File).name).toBe('notes.pdf');
  });

  it('treats a non-ApiError failure body as internal', async () => {
    stubApi({ 'POST /api/ask': () => new Response('Bad Gateway', { status: 502 }) });
    await expect(askQuestion('why?')).rejects.toEqual(new ApiRequestError('internal'));
  });

  it('sends the question as JSON and parses the answer', async () => {
    const { fetchMock } = stubApi({ 'POST /api/ask': () => json(answer) });
    await expect(askQuestion('How often?')).resolves.toEqual(answer);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ question: 'How often?' }));
  });

  it('maps error and refusal codes to text, never showing server messages', () => {
    expect(errorText(new ApiRequestError('payload_too_large'))).toMatch(/20 MB/);
    expect(errorText(new ApiRequestError('unsupported_type'))).toMatch(/\.txt/);
    expect(errorText(new ApiRequestError('queue_unavailable'))).toMatch(/queued/);
    expect(errorText(new ApiRequestError('models_unavailable'))).toMatch(/model/);
    expect(errorText(new Error('boom'))).toBe('Something went wrong. Try again.');
    expect(refusalText('no_evidence')).toMatch(/couldn't find an answer/);
    expect(refusalText('invalid_model_reply')).toMatch(/couldn't be checked/);
    expect(refusalText(undefined)).toMatch(/can't answer/);
  });
});
