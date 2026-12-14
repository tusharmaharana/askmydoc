import { closeConnections, createSession } from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { ApiError, DocumentDetail, DocumentSummary } from '@askmydoc/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { newToken, SESSION_TTL_MS, sessionIdFor } from '../auth/session';
import { testDeps } from '../test-deps';
import { aSnapshot, seedIsolationWorld, type ASnapshot, type IsolationWorld } from './setup';

// R2 with real session cookies: the fake-header suite proves the routes scope by userId; this
// proves the cookie path hands them the right one. startServer forces fake auth on under
// NODE_ENV=test, so the cookie app is built with createApp over the seeded server's store and queue.

let world: IsolationWorld;
let initial: ASnapshot;
let cookieApp: Express;
let aCookie: string;
let bCookie: string;

async function sessionCookie(userId: string): Promise<string> {
  const token = newToken();
  await createSession(sessionIdFor(token), userId, new Date(Date.now() + SESSION_TTL_MS));
  return `sid=${token}`;
}

beforeAll(async () => {
  await truncateUserData();
  world = await seedIsolationWorld();
  initial = await aSnapshot(world);
  cookieApp = createApp({
    ...testDeps(),
    fakeAuth: false,
    fileStore: world.fileStore,
    queue: world.queue,
  });
  aCookie = await sessionCookie(world.userA);
  bCookie = await sessionCookie(world.userB);
});
afterAll(async () => {
  await truncateUserData();
  if (world) await world.started.close();
  else await closeConnections();
});

const aDoc = () => `/api/documents/${world.a.documentId}`;

function expectNotFound(res: request.Response) {
  expect(res.status).toBe(404);
  expect(ApiError.parse(res.body).error.code).toBe('not_found');
}

describe("R2 with session cookies: B can't reach A's document", () => {
  it("GET /:id of A's document answers B 404", async () => {
    expectNotFound(await request(cookieApp).get(aDoc()).set('Cookie', bCookie));
  });

  it("DELETE /:id of A's document answers B 404 and changes nothing of A's", async () => {
    const res = await request(cookieApp).delete(aDoc()).set('Cookie', bCookie);
    await world.queue.drain();
    expectNotFound(res);
    expect(await aSnapshot(world)).toEqual(initial);
  });

  it("GET /api/documents lists only B's document", async () => {
    const res = await request(cookieApp).get('/api/documents').set('Cookie', bCookie);
    expect(res.status).toBe(200);
    const list = DocumentSummary.array().parse(res.body);
    expect(list.map((d) => d.id)).toEqual([world.b.documentId]);
  });

  it("GET /:id answers A 200 with A's document", async () => {
    const res = await request(cookieApp).get(aDoc()).set('Cookie', aCookie);
    expect(res.status).toBe(200);
    expect(DocumentDetail.parse(res.body).id).toBe(world.a.documentId);
  });
});

describe('the fake auth header is ignored when fake auth is off', () => {
  it("B's cookie with A's x-test-user-id still gets B's view", async () => {
    const asBClaimingA = (path: string) =>
      request(cookieApp).get(path).set('Cookie', bCookie).set('x-test-user-id', world.userA);

    expectNotFound(await asBClaimingA(aDoc()));
    const res = await asBClaimingA('/api/documents');
    expect(res.status).toBe(200);
    const list = DocumentSummary.array().parse(res.body);
    expect(list.map((d) => d.id)).toEqual([world.b.documentId]);
  });

  it('x-test-user-id alone, without a cookie, answers 401', async () => {
    for (const path of [aDoc(), '/api/documents']) {
      const res = await request(cookieApp).get(path).set('x-test-user-id', world.userA);
      expect(res.status).toBe(401);
      expect(ApiError.parse(res.body).error.code).toBe('unauthorized');
    }
  });
});
