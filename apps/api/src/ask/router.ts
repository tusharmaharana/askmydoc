import { answerQuestion } from '@askmydoc/core';
import { searchChunks } from '@askmydoc/db';
import { AskBody, AskResponse } from '@askmydoc/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';

// Mounted at /api/ask behind requireUser. Model errors reach errorHandler, which answers 503.
export function createAskRouter(deps: AppDeps): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const body = AskBody.safeParse(req.body);
    if (!body.success) {
      const max = AskBody.shape.question.maxLength;
      return sendError(res, 400, 'validation', `question must be 1 to ${max} characters`);
    }
    const response = await answerQuestion(req.userId, body.data.question, {
      embedder: deps.models.embedder,
      chat: deps.models.chat,
      search: searchChunks,
    });
    res.json(AskResponse.parse(response));
  });

  return router;
}
