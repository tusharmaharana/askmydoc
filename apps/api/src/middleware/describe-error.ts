const MAX_CAUSE_DEPTH = 10;
// SQLSTATEs, errnos and library codes all fit; anything else could be free text.
const SAFE_CODE = /^[A-Z0-9_]{1,40}$/i;

function errorCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (
      'code' in current &&
      (typeof current.code === 'string' || typeof current.code === 'number')
    ) {
      const code = String(current.code);
      return SAFE_CODE.test(code) ? code : undefined;
    }
    current = current.cause;
  }
  return undefined;
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The error's class and code only, e.g. `DrizzleQueryError (code 23505)`: messages and
 * attached details (query params, a queue command's job data, a model reply quoting the
 * prompt) can carry user data.
 */
export function describeError(error: unknown): string {
  const code = errorCode(error);
  return `${errorClass(error)}${code === undefined ? '' : ` (code ${code})`}`;
}
