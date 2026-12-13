import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

describe('next config', () => {
  it('lets proxied requests outlive a slow embed plus chat call', () => {
    expect(nextConfig.experimental?.proxyTimeout).toBe(300_000);
  });
});
