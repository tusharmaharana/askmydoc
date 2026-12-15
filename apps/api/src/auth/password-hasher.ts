import { hash, verify } from '@node-rs/argon2';

/** Hashes and checks passwords; injected through `AppDeps` so tests can skip the slow real hash. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

// The library's default algorithm is argon2id (its `Algorithm` is an ambient const enum, which
// isolated transpilation can't inline); the test pins the `$argon2id$` prefix.
export const argon2Hasher: PasswordHasher = {
  hash: (password) => hash(password),
  verify: (hashed, password) => verify(hashed, password),
};
