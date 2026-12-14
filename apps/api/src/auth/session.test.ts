import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { readCookie, sameToken } from './session';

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

describe('readCookie', () => {
  const withHeader = (header: string | undefined) =>
    ({ get: () => header }) as unknown as Request;

  it.each([
    ['an empty value', 'sid=', undefined],
    ['an empty value followed by a real one', 'sid=; sid=abc', 'abc'],
    ['no header', undefined, undefined],
    ['a name without =', 'sid', undefined],
    ['two values (first wins)', 'sid=a; sid=b', 'a'],
    ['only similar names', 'xsid=a; sidx=b', undefined],
    ['spaces around name and value', ' sid = abc ', 'abc'],
  ])('reads %s', (_, header, expected) => {
    expect(readCookie(withHeader(header), 'sid')).toBe(expected);
  });
});
