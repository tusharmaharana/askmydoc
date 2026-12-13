import OpenAI, { APIConnectionError, APIError } from 'openai';
import type { Preset } from '../config/presets';
import type { ChatMessage, ChatModel, Embedder } from '../interfaces';

/** The model server answered, but not usefully: a non-retryable error, retries exhausted, or a malformed reply. The API maps it to `models_unavailable` / 503 too. */
export class ModelError extends Error {
  override name = 'ModelError';
}

/** The model server could not be reached (connection refused or timeout). The API maps it to `models_unavailable` / 503. */
export class ModelsUnavailableError extends Error {
  override name = 'ModelsUnavailableError';
}

/** Tuning knobs; the defaults suit production, tests shrink them. */
export interface ModelClientOptions {
  /** Delay before the first retry; doubles on each further retry. */
  retryBaseMs?: number;
  /** Per-request timeout. */
  timeoutMs?: number;
}

const EMBED_BATCH_SIZE = 64;
const MAX_TRIES = 3;
// A 9B model on a desktop GPU can take a while on a long prompt; anything slower is treated as down.
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_RETRY_BASE_MS = 500;

function isRetryable(err: unknown): boolean {
  return (
    err instanceof APIError && err.status !== undefined && (err.status === 429 || err.status >= 500)
  );
}

async function withRetry<T>(retryBaseMs: number, request: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (err) {
      if (attempt < MAX_TRIES && isRetryable(err)) {
        await new Promise((resolve) => setTimeout(resolve, retryBaseMs * 2 ** (attempt - 1)));
        continue;
      }
      throw toModelError(err);
    }
  }
}

function toModelError(err: unknown): Error {
  // APIConnectionTimeoutError extends APIConnectionError, so this covers timeouts too.
  if (err instanceof APIConnectionError) {
    return new ModelsUnavailableError(`Model server unreachable: ${err.message}`, { cause: err });
  }
  if (err instanceof APIError) {
    return new ModelError(`Model request failed (${err.status ?? 'no status'}): ${err.message}`, {
      cause: err,
    });
  }
  return err instanceof Error ? err : new ModelError(String(err));
}

class OpenAICompatibleChat implements ChatModel {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
    private readonly retryBaseMs: number,
  ) {}

  async complete(
    messages: ChatMessage[],
    opts: { temperature?: number; json?: boolean } = {},
  ): Promise<string> {
    const response = await withRetry(this.retryBaseMs, () =>
      this.client.chat.completions.create({
        model: this.model,
        messages,
        ...(opts.temperature !== undefined && { temperature: opts.temperature }),
        ...(opts.json && { response_format: { type: 'json_object' as const } }),
      }),
    );
    const content = response.choices[0]?.message.content;
    if (typeof content !== 'string') throw new ModelError('Chat reply had no message content');
    return content;
  }
}

class OpenAICompatibleEmbedder implements Embedder {
  readonly model: string;
  readonly dim: number;

  constructor(
    private readonly client: OpenAI,
    private readonly preset: Preset,
    private readonly retryBaseMs: number,
  ) {
    this.model = preset.embedModel;
    this.dim = preset.embedDim;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
      vectors.push(...(await this.embedBatch(texts.slice(start, start + EMBED_BATCH_SIZE))));
    }
    return vectors;
  }

  private async embedBatch(batch: string[]): Promise<number[][]> {
    const response = await withRetry(this.retryBaseMs, () =>
      this.client.embeddings.create({
        model: this.model,
        input: batch,
        // The SDK defaults to base64, which Ollama's compatibility layer does not support.
        encoding_format: 'float',
        // Only OpenAI's text-embedding-3 models accept `dimensions`; Ollama has a fixed size.
        ...(this.preset.name === 'openai' && { dimensions: this.dim }),
      }),
    );
    if (response.data.length !== batch.length) {
      throw new ModelError(`Expected ${batch.length} embeddings, got ${response.data.length}`);
    }
    const ordered = [...response.data].sort((a, b) => a.index - b.index);
    return ordered.map(({ embedding }) => {
      if (embedding.length !== this.dim) {
        throw new ModelError(
          `${this.model} returned a ${embedding.length}-dimensional embedding; preset ${this.preset.name} expects ${this.dim}`,
        );
      }
      return embedding;
    });
  }
}

/**
 * Builds the chat model and embedder for `preset`, both talking to its OpenAI-compatible
 * `baseUrl`. Requests are retried on 429 and 5xx (3 tries, exponential backoff); an
 * unreachable server raises {@link ModelsUnavailableError}, anything else {@link ModelError}.
 */
export function createModels(
  preset: Preset,
  options: ModelClientOptions = {},
): { chat: ChatModel; embedder: Embedder } {
  const retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const client = new OpenAI({
    baseURL: preset.baseUrl,
    apiKey: preset.apiKey,
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    // Retries are ours: the SDK would also retry 408/409 and connection errors, which the spec does not.
    maxRetries: 0,
  });
  return {
    chat: new OpenAICompatibleChat(client, preset.chatModel, retryBaseMs),
    embedder: new OpenAICompatibleEmbedder(client, preset, retryBaseMs),
  };
}
