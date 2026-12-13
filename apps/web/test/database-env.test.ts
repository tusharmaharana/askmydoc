import { describe, expect, it } from 'vitest';

// Web tests use the api through @askmydoc/api/testing but never guard, migrate or truncate
// askmydoc_test, so they must not be able to reach it.
describe('web test environment', () => {
  it('blanks both database URLs', () => {
    expect(process.env.DATABASE_URL).toBe('');
    expect(process.env.DATABASE_URL_OWNER).toBe('');
  });
});
