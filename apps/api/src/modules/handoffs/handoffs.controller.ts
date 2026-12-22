import type { Request, Response } from 'express';
import { handoffSchema } from './handoffs.schema';
import type { HandoffsService } from './handoffs.service';

export function createHandoffsController(handoffsService: HandoffsService) {
  return {
    createHandoff: (req: Request, res: Response): void => {
      const parsed = handoffSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({ error: 'Need details' });
        return;
      }

      const result = handoffsService.createHandoff(parsed.data);
      res.status(200).json(result);
    },
  };
}
