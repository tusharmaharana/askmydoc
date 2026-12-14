import { ModelError, ModelsUnavailableError } from '@askmydoc/core';
import { ApiError } from '@askmydoc/shared';
import { format } from 'node:util';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorHandler, HttpError } from './error-handler';
import { describeError } from './describe-error';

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

  describe('logging (#116)', () => {
    const SENTINEL = 'SENTINEL-user-question-7f3a';

    function loggedText(spy: { mock: { calls: unknown[][] } }): string {
      return spy.mock.calls.map((args) => format(...args)).join('\n');
    }

    class DrizzleQueryError extends Error {
      constructor(
        readonly query: string,
        readonly params: unknown[],
        override cause?: unknown,
      ) {
        super(`Failed query: ${query}\nparams: ${params.join(',')}`);
      }
    }

    it('logs the class and code of an unknown error, never its message', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = Object.assign(new TypeError(`bad ${SENTINEL}`), { code: 'E_SAMPLE' });
      await request(throwingApp(error)).get('/boom');
      const logged = loggedText(spy);
      expect(logged).toContain('TypeError');
      expect(logged).toContain('E_SAMPLE');
      expect(logged).not.toContain(SENTINEL);
    });

    it('does not log the params or cause of a DrizzleQueryError-shaped error', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const cause = Object.assign(new Error(`duplicate key ${SENTINEL}-cause`), { code: '23505' });
      const error = new DrizzleQueryError('insert into documents', [SENTINEL, 'title'], cause);
      await request(throwingApp(error)).get('/async-boom');
      const logged = loggedText(spy);
      expect(logged).toContain('DrizzleQueryError');
      expect(logged).toContain('23505');
      expect(logged).not.toContain(SENTINEL);
      expect(logged).not.toContain('insert into');
    });

    it('passes a clean error on, and logs class and code only, once headers are sent', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const cause = Object.assign(new Error(`${SENTINEL}-cause`), { code: '23505' });
      const error = new DrizzleQueryError('select', [SENTINEL], cause);
      const next = vi.fn();
      const res = { headersSent: true } as Response;
      errorHandler(error, {} as Request, res, next as NextFunction);
      expect(next).toHaveBeenCalledOnce();
      const passed: unknown = next.mock.calls[0]?.[0];
      expect(passed).toBeInstanceOf(Error);
      expect(passed).not.toBe(error);
      expect(format(passed)).not.toContain(SENTINEL);
      expect(loggedText(spy)).toContain('DrizzleQueryError (code 23505)');
      expect(loggedText(spy)).not.toContain(SENTINEL);
    });

    it("prints nothing of the error through Express's own logger after a partial response", async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const app = express();
      // Express's final handler only prints errors outside the test env.
      app.set('env', 'development');
      app.get('/partial', (_req, res) => {
        res.write('partial');
        throw new DrizzleQueryError('select', [SENTINEL]);
      });
      app.use(errorHandler);
      await request(app)
        .get('/partial')
        .catch(() => {});
      const logged = loggedText(spy);
      expect(logged).toContain('DrizzleQueryError');
      expect(logged).not.toContain(SENTINEL);
    });

    it('logs a ModelError by class only, never the prompt text in its message', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = new ModelError(`400 context too long: "${SENTINEL} passage text"`);
      const res = await request(throwingApp(error)).get('/boom');
      expect(res.status).toBe(503);
      const logged = loggedText(spy);
      expect(logged).toContain('ModelError');
      expect(logged).not.toContain(SENTINEL);
    });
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

describe('describeError', () => {
  it('stops on a cyclic cause chain', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(describeError(a)).toBe('Error');
  });

  it('omits a code that is not a short identifier', () => {
    const freeText = Object.assign(new Error('x'), { code: 'user question here' });
    expect(describeError(freeText)).toBe('Error');
    const tooLong = Object.assign(new Error('x'), { code: 'A'.repeat(41) });
    expect(describeError(tooLong)).toBe('Error');
    const sqlState = Object.assign(new Error('x'), { code: '23505' });
    expect(describeError(sqlState)).toBe('Error (code 23505)');
  });
});
