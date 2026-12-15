import { describe, expect, it } from 'vitest';
import { argon2Hasher } from './password-hasher';

describe('argon2Hasher', () => {
  it('hashes with argon2id and verifies only the original password', async () => {
    const hash = await argon2Hasher.hash('correct horse');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await argon2Hasher.verify(hash, 'correct horse')).toBe(true);
    expect(await argon2Hasher.verify(hash, 'wrong horse')).toBe(false);
  });
});
