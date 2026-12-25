import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  statusCode?: number;
  keyFn?: (req: Request) => string;
  body?: Record<string, unknown>;
  now?: () => number;
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const getNow = options.now ?? (() => Date.now());

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = getNow();
    const authReq = req as AuthenticatedRequest;
    const hotelKey = authReq.hotel?.id ?? 'anon';
    const clientIp = req.ip || 'unknown';
    const key = options.keyFn ? options.keyFn(req) : `${hotelKey}:${req.path}:${clientIp}`;

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (buckets.size > 5000) {
        for (const [entryKey, bucket] of buckets) {
          if (bucket.resetAt <= now) buckets.delete(entryKey);
        }
      }
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      res.status(options.statusCode ?? 200).json(
        options.body ?? {
          rate_limited: true,
          error: 'Too many requests; please try again shortly.',
          say: 'Too many requests right now. Please wait a moment or ask for our team.',
        },
      );
      return;
    }

    existing.count += 1;
    next();
  };
}
