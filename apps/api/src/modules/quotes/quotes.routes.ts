import { Router } from 'express';
import { createQuotesController } from './quotes.controller';
import type { QuotesService } from './quotes.service';

export function createQuotesRouter(quotesService: QuotesService): Router {
  const router = Router();
  const controller = createQuotesController(quotesService);

  router.post('/quote', controller.createQuote);
  router.post('/bargain', controller.bargainQuote);

  return router;
}
