import { describe, expect, it } from 'vitest';
import { sameToken } from './session';

describe('sameToken', () => {
  it('is true for equal tokens', () => {
    expect(sameToken('abc', 'abc')).toBe(true);
  });

  it('is false for different tokens of the same length', () => {
    expect(sameToken('abc', 'abd')).toBe(false);
  });

  it('is false, without throwing, for tokens of different lengths', () => {
    expect(sameToken('abc', 'abcd')).toBe(false);
  });

  it('is false for two empty tokens', () => {
    expect(sameToken('', '')).toBe(false);
  });
});
