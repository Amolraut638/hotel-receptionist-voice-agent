import type { Request, Response } from 'express';
import type { Logger } from '../../lib/logger';
import { bolnaWebhookSchema } from './bolna.schema';
import type { BolnaWebhookService } from './bolna.service';

export function createBolnaWebhookController(service: BolnaWebhookService, logger: Logger) {
  return {
    ingest: async (req: Request, res: Response): Promise<void> => {
      const parsed = bolnaWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        logger.warn('Rejected invalid Bolna webhook payload', {
          issueCount: parsed.error.issues.length,
        });
        res.status(400).json({ error: 'invalid webhook payload' });
        return;
      }

      const result = await service.ingestCallWebhook(parsed.data);
      res.status(result.status).json(result.body);
    },
  };
}
