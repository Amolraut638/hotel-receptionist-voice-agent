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

const MAX_BUCKETS = 5000;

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
      if (buckets.size >= MAX_BUCKETS) {
        for (const [entryKey, bucket] of buckets) {
          if (bucket.resetAt <= now) buckets.delete(entryKey);
        }
        while (buckets.size >= MAX_BUCKETS) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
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
