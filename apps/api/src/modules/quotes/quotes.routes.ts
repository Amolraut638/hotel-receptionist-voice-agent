import { Router } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createQuotesController } from './quotes.controller';
import type { QuotesService } from './quotes.service';

export function createQuotesRouter(quotesService: QuotesService): Router {
  const router = Router();
  const controller = createQuotesController(quotesService);

  router.post('/quote', asyncRoute(controller.createQuote));
  router.post('/bargain', asyncRoute(controller.bargainQuote));

  return router;
}
