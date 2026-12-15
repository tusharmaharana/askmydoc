import type {
  AskResponse,
  DocumentDetail,
  DocumentSummary,
  ErrorCode,
  Me,
  VersionSummary,
} from '@askmydoc/shared';
import { vi } from 'vitest';

export const me: Me = {
  id: '11111111-1111-4111-8111-111111111111',
  login: 'octocat',
  name: null,
  avatarUrl: null,
};

export function doc(title: string, latestStatus: DocumentSummary['latestStatus']): DocumentSummary {
  const n = title.length.toString(16).padStart(12, '0');
  return {
    id: `22222222-2222-4222-8222-${n}`,
    title,
    state: 'active',
    activeVersion: null,
    latestStatus,
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
  };
}

export function version(overrides: Partial<VersionSummary> = {}): VersionSummary {
  return {
    id: '33333333-3333-4333-8333-000000000001',
    versionNo: 1,
    filename: 'bike-maintenance.txt',
    mime: 'text/plain',
    sizeBytes: 42,
    status: 'ready',
    error: null,
    warnings: [],
    isActive: true,
    createdAt: '2026-12-13T10:00:00.000Z',
    ...overrides,
  };
}

export function detail(
  title: string,
  versions: VersionSummary[] = [version({ filename: title })],
  overrides: Partial<DocumentDetail> = {},
): DocumentDetail {
  const summary = doc(title, versions[0]?.status ?? null);
  return {
    ...summary,
    activeVersion: versions.find((v) => v.isActive) ?? null,
    versions,
    ...overrides,
  };
}

export const answer: AskResponse = {
  answer: 'Lubricate the chain every 300 km.',
  refused: false,
  citations: [
    {
      documentId: '22222222-2222-4222-8222-000000000001',
      documentTitle: 'bike-maintenance.txt',
      versionId: '33333333-3333-4333-8333-000000000001',
      versionNo: 1,
      page: 1,
      quote: 'Clean and lubricate the chain every 300 km.',
    },
  ],
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function apiError(status: number, code: ErrorCode): Response {
  return json({ error: { code, message: `server text for ${code}` } }, status);
}

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

/** Stubs global fetch with handlers keyed by "METHOD /path"; unknown routes fail the test. */
export function stubApi(routes: Record<string, Route>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const route = routes[key];
    if (!route) throw new Error(`unexpected request ${key}`);
    return route(init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    calls: (key: string) =>
      fetchMock.mock.calls.filter(
        ([input, init]) => `${init?.method ?? 'GET'} ${String(input)}` === key,
      ).length,
  };
}
