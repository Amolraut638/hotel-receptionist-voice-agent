import express, { type Request, type RequestHandler, Router } from 'express';
import { hashApiKey, verifyApiKeyHash } from '../../lib/apiKey';
import type { Logger } from '../../lib/logger';
import { asyncRoute, requireObjectBody } from '../../middleware/errors';
import { createBolnaWebhookController } from './bolna.controller';
import type { BolnaWebhookService } from './bolna.service';

export interface BolnaWebhookRouterOptions {
  webhookService: BolnaWebhookService;
  logger: Logger;
  webhookSecret?: string;
  allowedIps?: string[];
  rateLimiter?: RequestHandler;
}

function extractWebhookSecret(req: Request): string | null {
  const customHeader = req.headers['x-webhook-secret'];
  if (typeof customHeader === 'string' && customHeader.trim().length > 0) {
    return customHeader.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) {
      return token;
    }
  }

  return null;
}

export function createBolnaWebhookRouter(options: BolnaWebhookRouterOptions): Router {
  const router = Router();
  const controller = createBolnaWebhookController(options.webhookService, options.logger);
  const expectedHash = options.webhookSecret ? hashApiKey(options.webhookSecret) : null;
  const normalizedAllowedIps = new Set(
    (options.allowedIps ?? [])
      .map((ip) => ip.trim().replace(/^::ffff:/, ''))
      .filter((ip) => ip.length > 0),
  );

  const rateLimitGuard = options.rateLimiter ? [options.rateLimiter] : [];

  router.post(
    '/webhooks/bolna',
    ...rateLimitGuard,
    (req, res, next) => {
      if (!expectedHash) {
        res.status(503).json({ error: 'bolna webhook secret not configured' });
        return;
      }

      if (normalizedAllowedIps.size > 0) {
        const clientIp = (req.ip || '').replace(/^::ffff:/, '');
        if (!normalizedAllowedIps.has(clientIp)) {
          options.logger.warn('Rejected Bolna webhook from disallowed IP');
          res.status(401).json({ error: 'unauthorised' });
          return;
        }
      }

      const provided = extractWebhookSecret(req);
      if (!provided || !verifyApiKeyHash(provided, expectedHash)) {
        res.status(401).json({ error: 'unauthorised' });
        return;
      }

      next();
    },
    express.json({ limit: '256kb' }),
    requireObjectBody,
    asyncRoute(controller.ingest),
  );

  return router;
}
