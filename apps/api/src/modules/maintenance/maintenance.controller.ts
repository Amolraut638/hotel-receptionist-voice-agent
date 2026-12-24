import type { Request, Response } from 'express';
import type { MaintenanceService } from './maintenance.service';

export function createMaintenanceController(maintenanceService: MaintenanceService) {
  return {
    run: async (_req: Request, res: Response): Promise<void> => {
      const summary = await maintenanceService.runMaintenance();
      res.status(200).json(summary);
    },
  };
}
