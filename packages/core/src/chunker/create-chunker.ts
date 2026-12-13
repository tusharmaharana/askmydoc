import type { Chunker } from '../interfaces';
import { SimpleChunker } from './simple-chunker';

/**
 * The one chunker for the upload pipeline and `reembed`: both must chunk alike, or a
 * re-embedded document would no longer match what an upload of it produces.
 */
export function createChunker(): Chunker {
  return new SimpleChunker();
}
