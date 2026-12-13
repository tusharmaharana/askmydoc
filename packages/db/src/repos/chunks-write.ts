import type { ChunkDraft, ParsedPage } from '@askmydoc/core';
import { notImplemented } from './not-implemented';

// Track C implements these, inside withUser(userId, …). Both replace what the version
// already has, so a retried job doesn't duplicate rows.

/** A chunk with its embedding, whose length must equal `embedding_config.dim`. */
export type EmbeddedChunk = ChunkDraft & { embedding: number[] };

/** Stores a version's extracted pages, replacing any it had; re-embedding reads them back. */
export const savePages =
  notImplemented<(userId: string, versionId: string, pages: ParsedPage[]) => Promise<void>>(
    'savePages',
  );

/** Stores a version's embedded chunks, replacing any it had. */
export const saveChunks =
  notImplemented<(userId: string, versionId: string, chunks: EmbeddedChunk[]) => Promise<void>>(
    'saveChunks',
  );
