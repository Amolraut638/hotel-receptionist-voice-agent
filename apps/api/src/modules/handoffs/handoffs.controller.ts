import type { Request, Response } from 'express';
import { getRequestHotel } from '../../middleware/auth';
import { handoffSchema } from './handoffs.schema';
import type { HandoffsService } from './handoffs.service';

export function createHandoffsController(handoffsService: HandoffsService) {
  return {
    createHandoff: async (req: Request, res: Response): Promise<void> => {
      const parsed = handoffSchema.safeParse(req.body);
      if (!parsed.success) {
        const phoneIssue = parsed.error.issues.find((issue) => issue.path[0] === 'phone');
        res.status(200).json({
          error: phoneIssue ? phoneIssue.message : 'Need details',
        });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await handoffsService.createHandoff(hotel, parsed.data);
      res.status(200).json(result);
    },
  };
}
