import { describe, expect, it } from 'vitest';
import { proxyHost } from '../proxy-host';

describe('proxyHost', () => {
  it.each([
    [undefined, '127.0.0.1'],
    ['', '127.0.0.1'],
    ['   ', '127.0.0.1'],
    ['0.0.0.0', '127.0.0.1'],
    [' 0.0.0.0 ', '127.0.0.1'],
    ['::', '127.0.0.1'],
    ['::1', 'localhost'],
    [' ::1 ', 'localhost'],
    ['[::1]', 'localhost'],
    ['localhost', 'localhost'],
    ['127.0.0.2', '127.0.0.2'],
    [' 127.0.0.1 ', '127.0.0.1'],
    ['api.internal', 'api.internal'],
  ])('maps API_HOST %j to %s', (apiHost, expected) => {
    expect(proxyHost(apiHost)).toBe(expected);
  });

  it.each(['fe80::1', '[fe80::1]', '2001:db8::5'])('refuses the IPv6 address %s', (apiHost) => {
    expect(() => proxyHost(apiHost)).toThrow(
      `API_HOST=${apiHost}: the web proxy can't target an IPv6 address; use a hostname or 127.0.0.1.`,
    );
  });
});
