import { Router } from 'express';
import { hashApiKey, verifyApiKeyHash } from '../../lib/apiKey';
import { asyncRoute } from '../../middleware/errors';
import { createMaintenanceController } from './maintenance.controller';
import type { MaintenanceService } from './maintenance.service';

export function createMaintenanceRouter(
  maintenanceService: MaintenanceService,
  maintenanceSecret?: string,
): Router {
  const router = Router();
  const controller = createMaintenanceController(maintenanceService);
  const expectedHash = maintenanceSecret ? hashApiKey(maintenanceSecret) : null;

  router.post(
    '/internal/maintenance',
    (req, res, next) => {
      if (!expectedHash) {
        res.status(503).json({ error: 'maintenance secret not configured' });
        return;
      }

      const provided = req.headers['x-maintenance-secret'];
      if (
        typeof provided !== 'string' ||
        provided.length === 0 ||
        !verifyApiKeyHash(provided, expectedHash)
      ) {
        res.status(401).json({ error: 'unauthorised' });
        return;
      }
      next();
    },
    asyncRoute(controller.run),
  );

  return router;
}
