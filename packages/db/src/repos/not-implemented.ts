/** Thrown by a repo function whose track has not implemented it yet. */
export class NotImplementedError extends Error {
  constructor(name: string) {
    super(`${name} is not implemented yet`);
    this.name = 'NotImplementedError';
  }
}

// Spec 0 publishes repo signatures before their bodies exist (tracks A, C and D fill
// them in); a typed stub keeps each signature checked without unused parameters.
export function notImplemented<F extends (...args: never[]) => Promise<unknown>>(name: string): F {
  const stub = async () => {
    throw new NotImplementedError(name);
  };
  return stub as unknown as F;
}
