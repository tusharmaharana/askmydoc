import { format } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { documentRoute } from './route-errors';

afterEach(() => vi.restoreAllMocks());

it('passes a clean error on, and logs class and code only, once headers are sent', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const SENTINEL = 'SENTINEL-title-91c2';
  const error = Object.assign(new Error(`params: ${SENTINEL}`), {
    code: '23505',
    params: [SENTINEL],
  });
  const next = vi.fn();
  const route = documentRoute(() => Promise.reject(error));
  await route({} as Request, { headersSent: true } as Response, next as NextFunction);
  expect(next).toHaveBeenCalledOnce();
  const passed: unknown = next.mock.calls[0]?.[0];
  expect(passed).toBeInstanceOf(Error);
  expect(format(passed)).not.toContain(SENTINEL);
  const logged = spy.mock.calls.map((args) => format(...args)).join('\n');
  expect(logged).toContain('Error (code 23505)');
  expect(logged).not.toContain(SENTINEL);
});
