// Maps the API's listen address (API_HOST) to a host the /api rewrite can connect to.
// Wildcard binds are not connectable, and a Node `::` bind is dual-stack, so both map to
// 127.0.0.1. Next parses rewrite destinations as path patterns, so `[::1]` reads `:1` as a
// route parameter and fails every request: ::1 goes through localhost instead (Node tries
// both address families), and other IPv6 literals can't be expressed at all.
export function proxyHost(apiHost: string | undefined): string {
  const host = apiHost?.trim() ?? '';
  if (host === '' || host === '0.0.0.0' || host === '::') return '127.0.0.1';
  if (host === '::1' || host === '[::1]') return 'localhost';
  if (host.includes(':')) {
    throw new Error(
      `API_HOST=${host}: the web proxy can't target an IPv6 address; use a hostname or 127.0.0.1.`,
    );
  }
  return host;
}
