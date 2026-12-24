import { Router } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createFaqsController } from './faqs.controller';
import type { FaqsService } from './faqs.service';

export function createFaqsRouter(faqsService: FaqsService): Router {
  const router = Router();
  const controller = createFaqsController(faqsService);

  router.post('/faq', asyncRoute(controller.queryFaq));

  return router;
}
