/** One message in a chat conversation sent to a {@link ChatModel}. */
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** A chat-completion model. Implementations: the OpenAI-compatible client, and `FakeChatModel` in tests. */
export interface ChatModel {
  /**
   * Returns the assistant's reply to `messages`.
   * @param opts.temperature sampling temperature; the provider default when omitted.
   * @param opts.json ask the model for a JSON object; callers must still validate the reply.
   */
  complete(
    messages: ChatMessage[],
    opts?: { temperature?: number; json?: boolean },
  ): Promise<string>;
}

/** A text-embedding model. Implementations: the OpenAI-compatible client, and `FakeEmbedder` in tests. */
export interface Embedder {
  /** Returns one vector per text, in input order, each of length {@link Embedder.dim}. */
  embed(texts: string[]): Promise<number[][]>;
  /** Vector length; must equal the active preset's dim and the database's `embedding_config`. */
  readonly dim: number;
  /** Model name, recorded in `embedding_config` so a database embedded with another model is detected. */
  readonly model: string;
}

/** One page of a parsed document, as markdown (tables as markdown tables). Pages are numbered from 1. */
export type ParsedPage = { page: number; markdown: string };

/**
 * Something the parser could only do in a reduced way, stored on the version so the user can be told.
 * `tables_degraded`: the PDF was read without LlamaParse, so its tables may have lost their structure.
 */
export type VersionWarning = 'tables_degraded';

/** A parsed file: its markdown pages and any warnings about how it was read. */
export type ParsedDocument = { pages: ParsedPage[]; warnings: VersionWarning[] };

/** Turns an uploaded file into markdown pages. Implementations: spec B's parser, and `FakeParser` in tests. */
export interface DocumentParser {
  /**
   * Parses `file` into pages, with warnings when it could only be read in a reduced way.
   * @param mime the type the browser sent; may be empty or unknown, in which case `filename`'s extension decides.
   */
  parse(file: Buffer, mime: string, filename: string): Promise<ParsedDocument>;
}

/** A chunk ready to embed. `ordinal` orders chunks within a version, from 0; `page` is the source page. */
export type ChunkDraft = { page: number; isTable: boolean; ordinal: number; text: string };

/** Splits parsed pages into chunks. Contract: a markdown table is never split across chunks. */
export interface Chunker {
  chunk(pages: ParsedPage[]): ChunkDraft[];
}

/** Stores the original bytes of uploaded versions. Implementation: `LocalFileStore`. */
export interface FileStore {
  /**
   * Stores `buf` for one version, replacing any earlier file for it.
   * @returns an opaque, store-relative path (not a filesystem path) to persist and pass to
   *   {@link FileStore.get} and {@link FileStore.delete}.
   * @throws if `userId` or `versionId` is not a safe single path segment.
   */
  put(userId: string, versionId: string, buf: Buffer): Promise<string>;
  /** Reads a file stored by {@link FileStore.put}. Throws for a path `put` could not have returned. */
  get(path: string): Promise<Buffer>;
  /** Removes a stored file; a file already gone counts as deleted. Throws for a path `put` could not have returned. */
  delete(path: string): Promise<void>;
}
