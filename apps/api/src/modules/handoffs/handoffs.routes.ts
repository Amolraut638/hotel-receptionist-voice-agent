import { Router } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createHandoffsController } from './handoffs.controller';
import type { HandoffsService } from './handoffs.service';

export function createHandoffsRouter(handoffsService: HandoffsService): Router {
  const router = Router();
  const controller = createHandoffsController(handoffsService);

  router.post('/handoff', asyncRoute(controller.createHandoff));

  return router;
}
