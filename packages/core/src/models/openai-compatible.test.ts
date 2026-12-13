import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/env';
import { openaiPreset, qwenLocalPreset } from '../config/presets';
import { createModels, ModelError, ModelsUnavailableError } from './openai-compatible';

type Recorded = { method: string; url: string; body: Record<string, unknown> };
type Reply = { status: number; json: unknown };
type Handler = (req: Recorded) => Reply;

const fast = { retryBaseMs: 1 };
let server: Server | undefined;

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function startFakeServer(handler: Handler): Promise<{ url: string; requests: Recorded[] }> {
  const requests: Recorded[] = [];
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void readBody(req).then((body) => {
      const recorded = { method: req.method ?? '', url: req.url ?? '', body };
      requests.push(recorded);
      const reply = handler(recorded);
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, requests };
}

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** Each text "t<n>" embeds to a vector whose first element is n, so order is checkable. */
function embeddingsReply(body: Record<string, unknown>, dim: number): Reply {
  const input = body.input as string[];
  return {
    status: 200,
    json: {
      object: 'list',
      model: body.model,
      data: input.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: [Number(text.slice(1)), ...new Array<number>(dim - 1).fill(0)],
      })),
      usage: { prompt_tokens: 0, total_tokens: 0 },
    },
  };
}

const error = (status: number): Reply => ({
  status,
  json: { error: { message: `status ${status}`, type: 'test' } },
});

describe('createModels embedder', () => {
  it('sends 130 texts as 3 batched requests and returns vectors in input order', async () => {
    const fake = await startFakeServer((req) => embeddingsReply(req.body, 1024));
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);
    const texts = Array.from({ length: 130 }, (_, i) => `t${i}`);

    const vectors = await embedder.embed(texts);

    expect(fake.requests.map((r) => (r.body.input as string[]).length)).toEqual([64, 64, 2]);
    expect(vectors).toHaveLength(130);
    expect(vectors.map((v) => v[0])).toEqual(texts.map((_, i) => i));
    expect(vectors.every((v) => v.length === 1024)).toBe(true);
  });

  it('retries a 429 and then succeeds', async () => {
    let calls = 0;
    const fake = await startFakeServer((req) =>
      ++calls === 1 ? error(429) : embeddingsReply(req.body, 1024),
    );
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);

    await expect(embedder.embed(['t7'])).resolves.toHaveLength(1);
    expect(fake.requests).toHaveLength(2);
  });

  it('gives up after 3 tries on a persistent 5xx', async () => {
    const fake = await startFakeServer(() => error(503));
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);

    await expect(embedder.embed(['t1'])).rejects.toBeInstanceOf(ModelError);
    expect(fake.requests).toHaveLength(3);
  });

  it('does not retry a 400', async () => {
    const fake = await startFakeServer(() => error(400));
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);

    await expect(embedder.embed(['t1'])).rejects.toBeInstanceOf(ModelError);
    expect(fake.requests).toHaveLength(1);
  });

  it('openai preset: requests text-embedding-3-small at 1536 dimensions', async () => {
    const fake = await startFakeServer((req) => embeddingsReply(req.body, 1536));
    const { embedder } = createModels({ ...openaiPreset('k'), baseUrl: fake.url }, fast);

    await embedder.embed(['t1']);

    expect(embedder.model).toBe('text-embedding-3-small');
    expect(embedder.dim).toBe(1536);
    expect(fake.requests[0]!.body).toMatchObject({
      model: 'text-embedding-3-small',
      dimensions: 1536,
      encoding_format: 'float',
    });
  });

  it('openai preset: a vector of the wrong length throws ModelError', async () => {
    const fake = await startFakeServer((req) => embeddingsReply(req.body, 1024));
    const { embedder } = createModels({ ...openaiPreset('k'), baseUrl: fake.url }, fast);

    await expect(embedder.embed(['t1'])).rejects.toThrow(ModelError);
  });

  it('qwen-local preset: does not send dimensions and rejects a wrong-length vector', async () => {
    const fake = await startFakeServer((req) => embeddingsReply(req.body, 768));
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);

    await expect(embedder.embed(['t1'])).rejects.toThrow(ModelError);
    expect(fake.requests[0]!.body).not.toHaveProperty('dimensions');
  });

  it('returns no vectors and sends no request for no texts', async () => {
    const fake = await startFakeServer((req) => embeddingsReply(req.body, 1024));
    const { embedder } = createModels(qwenLocalPreset(fake.url), fast);

    await expect(embedder.embed([])).resolves.toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('createModels chat', () => {
  it('qwen-local preset: sends requests to OLLAMA_BASE_URL with the preset chat model', async () => {
    const fake = await startFakeServer(() => ({
      status: 200,
      json: {
        id: 'c1',
        object: 'chat.completion',
        created: 0,
        model: 'qwen3.5:9b',
        choices: [
          { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"a":1}' } },
        ],
      },
    }));
    const { preset } = loadConfig({ MODEL_PROVIDER: 'qwen-local', OLLAMA_BASE_URL: fake.url });
    const { chat } = createModels(preset, fast);

    const reply = await chat.complete([{ role: 'user', content: 'hi' }], {
      temperature: 0,
      json: true,
    });

    expect(reply).toBe('{"a":1}');
    expect(fake.requests[0]!.url).toBe('/v1/chat/completions');
    expect(fake.requests[0]!.body).toMatchObject({
      model: 'qwen3.5:9b',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      response_format: { type: 'json_object' },
    });
  });

  it('qwen-local preset: a refused connection becomes ModelsUnavailableError', async () => {
    const fake = await startFakeServer(() => error(500));
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    const { preset } = loadConfig({ MODEL_PROVIDER: 'qwen-local', OLLAMA_BASE_URL: fake.url });
    const { chat, embedder } = createModels(preset, fast);

    await expect(chat.complete([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(
      ModelsUnavailableError,
    );
    await expect(embedder.embed(['t1'])).rejects.toBeInstanceOf(ModelsUnavailableError);
  });

  it('a request that outlives the timeout becomes ModelsUnavailableError', async () => {
    server = createServer(() => {
      // Never respond, so the client's timeout fires.
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const { chat } = createModels(qwenLocalPreset(`http://127.0.0.1:${port}/v1`), {
      ...fast,
      timeoutMs: 50,
    });

    await expect(chat.complete([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(
      ModelsUnavailableError,
    );
  });
});
