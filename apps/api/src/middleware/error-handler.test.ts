import { ModelError, ModelsUnavailableError } from '@askmydoc/core';
import { ApiError } from '@askmydoc/shared';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorHandler, HttpError } from './error-handler';

function throwingApp(error: unknown) {
  const app = express();
  app.use(express.json());
  app.get('/boom', () => {
    throw error;
  });
  app.post('/echo', (req, res) => {
    res.json(req.body);
  });
  app.get('/async-boom', async () => {
    await Promise.resolve();
    throw error;
  });
  app.use(errorHandler);
  return app;
}

afterEach(() => vi.restoreAllMocks());

describe('errorHandler', () => {
  it.each(['/boom', '/async-boom'])(
    'turns an unknown error at %s into 500 internal without a stack',
    async (path) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = new Error('secret detail at /Users/me/db.ts:12');
      const res = await request(throwingApp(error)).get(path);
      expect(res.status).toBe(500);
      const body = ApiError.parse(res.body);
      expect(body.error.code).toBe('internal');
      expect(JSON.stringify(res.body)).not.toMatch(/secret|db\.ts|at /);
      expect(console.error).toHaveBeenCalled();
    },
  );

  it('handles a thrown non-Error value', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(throwingApp('a string')).get('/boom');
    expect(res.status).toBe(500);
    expect(ApiError.parse(res.body).error.code).toBe('internal');
  });

  it('sends an HttpError with its status, code and message', async () => {
    const res = await request(
      throwingApp(new HttpError(409, 'conflict', 'The active version cannot be deleted')),
    ).get('/boom');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'conflict', message: 'The active version cannot be deleted' },
    });
  });

  it('maps ModelsUnavailableError to 503 models_unavailable', async () => {
    const res = await request(throwingApp(new ModelsUnavailableError('down'))).get('/boom');
    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('models_unavailable');
  });

  it('maps ModelError to 503 models_unavailable without leaking its message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new ModelError('404 model "qwen3:secret" not found');
    const res = await request(throwingApp(error)).get('/async-boom');
    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('models_unavailable');
    expect(JSON.stringify(res.body)).not.toMatch(/secret/);
  });

  it('answers malformed JSON with 400 validation', async () => {
    const res = await request(throwingApp(null))
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"oops"');
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
  });
});
