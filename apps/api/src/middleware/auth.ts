import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function safeEqual(provided: string, expected: string): boolean {
  // Hashing equalizes lengths so timingSafeEqual never leaks key length.
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

export function createAuthMiddleware(apiKey: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const provided = req.headers['x-api-key'];
    if (typeof provided !== 'string' || provided.length === 0 || !safeEqual(provided, apiKey)) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }
    next();
  };
}
