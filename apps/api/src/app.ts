import type { AppConfig, ChatModel, Embedder, FileStore, JobQueue } from '@askmydoc/core';
import express, { type Express } from 'express';
import { createAskRouter } from './ask/router';
import type { GithubClient } from './auth/github-client';
import type { PasswordHasher } from './auth/password-hasher';
import { requireUser } from './auth/require-user';
import { createAuthRouter } from './auth/router';
import { createDocumentsRouter } from './documents/router';
import { healthHandler } from './health';
import { errorHandler, notFound } from './middleware/error-handler';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by `requireUser`; only routes mounted behind it may read it. */
    userId: string;
  }
}

/** Everything the routes need from outside, injected so tests pass fakes. */
export interface AppDeps {
  config: AppConfig;
  models: { chat: ChatModel; embedder: Embedder };
  queue: JobQueue;
  fileStore: FileStore;
  /**
   * Whether `requireUser` accepts the `x-test-user-id` header. Decided once at boot by
   * `resolveFakeAuth`, which also refuses to start when it isn't allowed.
   */
  fakeAuth: boolean;
  github: GithubClient;
  passwords: PasswordHasher;
  /** Where the browser runs (`WEB_ORIGIN`); every auth redirect and cookie targets it. */
  webOrigin: string;
}

// Spec 0 owns this file: tracks fill their routers, so none of them edits it before spec F.
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/api/health', healthHandler(deps));
  app.use('/api/auth', createAuthRouter(deps));
  const authenticated = requireUser({ fakeAuth: deps.fakeAuth });
  app.use('/api/documents', authenticated, createDocumentsRouter(deps));
  app.use('/api/ask', authenticated, createAskRouter(deps));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
