import { randomUUID } from 'node:crypto';
import { ModelError, ModelsUnavailableError } from '@askmydoc/core';
import { closeConnections } from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { ApiError, HealthResponse } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { checkHealth } from './health';
import { failingEmbedder, testDeps } from './test-deps';

afterAll(closeConnections);
beforeEach(truncateUserData);

describe('GET /api/health', () => {
  it('reports db, models and provider without a user', async () => {
    const res = await request(createApp(testDeps())).get('/api/health');
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(res.body)).toEqual({
      db: 'up',
      models: 'up',
      provider: 'qwen-local',
    });
  });

  it.each([
    ['unreachable', new ModelsUnavailableError('connection refused')],
    ['missing (404)', new ModelError('Model request failed (404): model not found')],
    ['failing unexpectedly', new Error('boom')],
  ])('reports models down with HTTP 200 when the model server is %s', async (_, error) => {
    const res = await request(createApp(testDeps(failingEmbedder(error)))).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ db: 'up', models: 'down' });
  });

  it('reports models down when the probe hangs', async () => {
    const hanging = { dim: 1024, model: 'hang', embed: () => new Promise<number[][]>(() => {}) };
    const health = await checkHealth(testDeps(hanging), { timeoutMs: 10 });
    expect(health.models).toBe('down');
  });

  it('reports db down when the database query fails', async () => {
    const health = await checkHealth(testDeps(), {
      pingDatabase: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    expect(health).toEqual({ db: 'down', models: 'up', provider: 'qwen-local' });
  });
});

describe('route mounting', () => {
  it.each(['/api/documents', '/api/ask'])('%s requires a user', async (path) => {
    const res = await request(createApp(testDeps())).get(path);
    expect(res.status).toBe(401);
    expect(ApiError.parse(res.body).error.code).toBe('unauthorized');
  });

  it('the auth router is reachable without a user', async () => {
    const res = await request(createApp(testDeps())).get('/api/auth/me');
    expect(res.status).toBe(404);
    expect(ApiError.parse(res.body).error.code).toBe('not_found');
  });

  it('an authenticated request to an unknown route is a 404 ApiError', async () => {
    const res = await request(createApp(testDeps()))
      .get('/api/documents/nothing-here')
      .set('x-test-user-id', randomUUID());
    expect(res.status).toBe(404);
    expect(ApiError.parse(res.body).error.code).toBe('not_found');
  });
});
