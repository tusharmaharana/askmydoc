import { readFileSync } from 'node:fs';
import * as db from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { ApiError, AskResponse, DocumentSummary } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  A_TITLE,
  aSnapshot,
  QUESTION,
  seedIsolationWorld,
  storedFiles,
  type ASnapshot,
  type IsolationWorld,
} from './setup';

// R2 over HTTP with the fake auth header: user B gets 404 for every one of A's ids, changes
// nothing of A's, and gets no answer from A's documents. RLS itself is proven in packages/db.

let world: IsolationWorld;
let initial: ASnapshot;

beforeAll(async () => {
  await truncateUserData();
  world = await seedIsolationWorld();
  initial = await aSnapshot(world);
});
afterAll(async () => {
  await truncateUserData();
  if (world) await world.started.close();
  else await db.closeConnections();
});

type Method = 'get' | 'post' | 'patch' | 'delete';
interface Attempt {
  method: Method;
  path: (w: IsolationWorld) => string;
  body?: object;
  file?: boolean;
}

function asB({ method, path, body, file }: Attempt) {
  const req = request(world.started.server)[method](path(world)).set('x-test-user-id', world.userB);
  if (file) {
    return req.attach('file', Buffer.from('Injected by B.'), {
      filename: 'b.txt',
      contentType: 'text/plain',
    });
  }
  return body ? req.send(body) : req;
}

async function expectNotFoundAndAUnchanged(attempt: Attempt) {
  const res = await asB(attempt);
  await world.queue.drain();
  expect(res.status).toBe(404);
  expect(ApiError.parse(res.body).error.code).toBe('not_found');
  expect(await aSnapshot(world)).toEqual(initial);
}

const doc = (w: IsolationWorld) => `/api/documents/${w.a.documentId}`;

// DELETE of the document comes last: if it leaked, every later case would see a changed snapshot.
const idRoutes: [string, Attempt][] = [
  ['GET /:id', { method: 'get', path: doc }],
  ['PATCH /:id (title)', { method: 'patch', path: doc, body: { title: 'x' } }],
  ['PATCH /:id (state)', { method: 'patch', path: doc, body: { state: 'disabled' } }],
  ['DELETE /:id/versions/:vid', { method: 'delete', path: (w) => `${doc(w)}/versions/${w.a.v1}` }],
  [
    'POST /:id/versions/:vid/activate',
    { method: 'post', path: (w) => `${doc(w)}/versions/${w.a.v1}/activate` },
  ],
  [
    'GET /:id/versions/:vid/file',
    { method: 'get', path: (w) => `${doc(w)}/versions/${w.a.v1}/file` },
  ],
  ['POST /:id/versions', { method: 'post', path: (w) => `${doc(w)}/versions`, file: true }],
  ['DELETE /:id', { method: 'delete', path: doc }],
];

describe("R2: B gets 404 for A's ids and changes nothing", () => {
  it.each(idRoutes)('%s with A ids', async (_name, attempt) => {
    await expectNotFoundAndAUnchanged(attempt);
  });

  it.each<[string, Attempt]>([
    [
      'POST /:id/versions/:vid/activate',
      {
        method: 'post',
        path: (w) => `/api/documents/${w.b.documentId}/versions/${w.a.v1}/activate`,
      },
    ],
    [
      'DELETE /:id/versions/:vid',
      { method: 'delete', path: (w) => `/api/documents/${w.b.documentId}/versions/${w.a.v1}` },
    ],
    [
      'GET /:id/versions/:vid/file',
      { method: 'get', path: (w) => `/api/documents/${w.b.documentId}/versions/${w.a.v1}/file` },
    ],
  ])("%s with B's document and A's version", async (_name, attempt) => {
    await expectNotFoundAndAUnchanged(attempt);
  });

  it("POST /:id/versions to A's document stores no file (rule 5)", async () => {
    const before = storedFiles(world);
    const res = await asB({ method: 'post', path: (w) => `${doc(w)}/versions`, file: true });
    await world.queue.drain();
    expect(res.status).toBe(404);
    expect(storedFiles(world)).toEqual(before);
  });
});

describe("R2: B's list and answers hold nothing of A's", () => {
  it("GET /api/documents lists only B's document", async () => {
    const res = await request(world.started.server)
      .get('/api/documents')
      .set('x-test-user-id', world.userB);
    expect(res.status).toBe(200);
    const list = DocumentSummary.array().parse(res.body);
    expect(list.map((d) => d.id)).toEqual([world.b.documentId]);
    const text = JSON.stringify(res.body);
    for (const leaked of [world.a.documentId, world.a.v1, world.a.v2, A_TITLE]) {
      expect(text).not.toContain(leaked);
    }
  });

  async function ask(userId: string, question = QUESTION) {
    const res = await request(world.started.server)
      .post('/api/ask')
      .set('x-test-user-id', userId)
      .send({ question });
    expect(res.status).toBe(200);
    return AskResponse.parse(res.body);
  }

  it("refuses B a question only A's document answers, without asking the model", async () => {
    const seen = world.prompts.length;
    const answer = await ask(world.userB);
    expect(answer.refused).toBe(true);
    expect(answer.citations).toEqual([]);
    // Only a leaked passage of A's could clear the similarity gate for this question.
    expect(world.prompts.slice(seen)).toEqual([]);
  });

  it("shows the model only B's passages when B's own document matches", async () => {
    const seen = world.prompts.length;
    const res = await request(world.started.server)
      .post('/api/ask')
      .set('x-test-user-id', world.userB)
      .send({ question: 'Do tomatoes need full sun?' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('4417');
    const added = world.prompts.slice(seen);
    expect(added.length).toBeGreaterThan(0);
    for (const prompt of added) {
      expect(prompt).not.toContain('4417');
      expect(prompt).not.toContain(A_TITLE);
    }
  });

  it("answers A the same question from A's active version", async () => {
    const answer = await ask(world.userA);
    expect(answer.refused).toBe(false);
    expect(answer.citations[0]).toMatchObject({
      documentId: world.a.documentId,
      versionId: world.a.v2,
    });
  });
});

// The cases above list every id-taking route by hand; these fail when a router gains one, when
// app.ts mounts a new router with one, or when a case's label stops matching its request.
describe('route-list guard', () => {
  const routeLabel = (name: string) => name.replace(/ \(.*\)$/, '');

  const routesWithParams = (file: URL) => {
    const source = readFileSync(file, 'utf8');
    // router.route('/x').get(...) would hide its methods from the scan below.
    expect(source).not.toMatch(/\.route\(/);
    return [...source.matchAll(/router\.(get|post|put|patch|delete|all)\(\s*(['"`])(.*?)\2/g)]
      .filter(([, , , path]) => path!.includes(':'))
      .map(([, method, , path]) => `${method!.toUpperCase()} ${path}`)
      .sort();
  };

  const appFile = new URL('../app.ts', import.meta.url);

  // Matches whole calls rather than lines, because Prettier wraps long mounts across lines.
  function appCalls() {
    const source = readFileSync(appFile, 'utf8');
    const routerImports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(.+?)';/g)].flatMap(
      ([, names, from]) =>
        [...names!.matchAll(/create\w+Router/g)].map(([name]) => [name, from!] as const),
    );
    const calls = [...source.matchAll(/\bapp\.(\w+)\(([\s\S]*?)\);/g)].map(([, method, args]) => ({
      method: method!,
      args: args!,
      path: /^\s*(['"`])(.*?)\1/.exec(args!)?.[2] ?? '',
      router: /(create\w+Router)\(/.exec(args!)?.[1],
    }));
    return { routerImports: new Map(routerImports), calls };
  }

  function mountedRouters() {
    const { routerImports, calls } = appCalls();
    return calls.flatMap(({ path, router }) =>
      router ? [{ path, router, file: new URL(`${routerImports.get(router)}.ts`, appFile) }] : [],
    );
  }

  it.each(idRoutes)("%s names its case's method and path", (name, attempt) => {
    const placeholders = {
      a: { documentId: ':id', v1: ':vid', v2: ':vid' },
      b: { documentId: ':id', v1: ':vid' },
    } as IsolationWorld;
    const [method, path] = routeLabel(name).split(' ');
    expect(attempt.method.toUpperCase()).toBe(method);
    expect(attempt.path(placeholders)).toBe(`/api/documents${path}`);
  });

  it('the documents router has exactly the id routes covered above', () => {
    const covered = new Set(idRoutes.map(([name]) => routeLabel(name)));
    expect(routesWithParams(new URL('../documents/router.ts', import.meta.url))).toEqual(
      [...covered].sort(),
    );
    expect(covered.size).toBe(7);
  });

  it('app.ts mounts every router it imports', () => {
    const { routerImports } = appCalls();
    expect(routerImports.size).toBeGreaterThan(0);
    expect(
      mountedRouters()
        .map((m) => m.router)
        .sort(),
    ).toEqual([...routerImports.keys()].sort());
  });

  // Catches id routes on a router built inline, in a variable, or in a direct app route.
  it('app.ts has no id path literals', () => {
    const source = readFileSync(appFile, 'utf8');
    expect(source.match(/(['"`])[^'"`\n]*\/:[^'"`\n]*\1/g) ?? []).toEqual([]);
  });

  it('app.ts direct routes have literal paths', () => {
    const verbs = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
    const unscanned = appCalls().calls.filter(({ method, path }) => verbs.has(method) && !path);
    expect(unscanned.map(({ method, args }) => `${method}(${args})`)).toEqual([]);
  });

  // A mount takes a path plus a router; only create*Router mounts are scanned for id routes.
  it('app.ts mounts only create*Router routers under a path', () => {
    const unscanned = appCalls().calls.filter(
      ({ method, args, router }) => method === 'use' && !router && args.includes(','),
    );
    expect(unscanned.map(({ args }) => `use(${args})`)).toEqual([]);
  });

  it('app.ts mounts no other router with id routes', () => {
    const mounted = mountedRouters();
    expect(mounted.map((m) => m.path)).toEqual(
      expect.arrayContaining(['/api/ask', '/api/auth', '/api/documents']),
    );
    for (const { path, file } of mounted) {
      if (path !== '/api/documents') expect(routesWithParams(file), path).toEqual([]);
    }
  });
});
