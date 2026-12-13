import type { Embedder } from '../interfaces';

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Test embedder: a hashed bag of words, normalised to a unit vector. Texts that share
 * words get a higher cosine than unrelated texts, so retrieval tests rank meaningfully.
 */
export class FakeEmbedder implements Embedder {
  readonly model = 'fake-embedder';

  constructor(readonly dim: number) {
    if (!Number.isInteger(dim) || dim < 1) {
      throw new RangeError(`dim must be a positive integer, got ${dim}`);
    }
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => this.vector(text));
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const hash = fnv1a(word);
      // The top bit picks a sign so colliding words tend to cancel rather than look similar.
      v[hash % this.dim]! += hash & 0x80000000 ? -1 : 1;
    }
    const length = Math.hypot(...v);
    // A text with no words still needs a unit vector; any fixed one is fine.
    if (length === 0) return v.map((_, i) => (i === 0 ? 1 : 0));
    return v.map((x) => x / length);
  }
}
