import { Router } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createServiceRequestsController } from './serviceRequests.controller';
import type { ServiceRequestsService } from './serviceRequests.service';

export function createServiceRequestsRouter(service: ServiceRequestsService): Router {
  const router = Router();
  const controller = createServiceRequestsController(service);

  router.post('/requests/housekeeping', asyncRoute(controller.housekeeping));
  router.post('/requests/wakeup', asyncRoute(controller.wakeup));
  router.post('/requests/restaurant', asyncRoute(controller.restaurant));
  router.post('/requests/taxi', asyncRoute(controller.taxi));
  router.post('/requests/complaint', asyncRoute(controller.complaint));

  return router;
}
