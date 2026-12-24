import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import type { Logger } from '../lib/logger';

interface BodyParserError extends Error {
  status?: number;
  type?: string;
}

export function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

export function requireObjectBody(req: Request, res: Response, next: NextFunction): void {
  if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
    res.status(400).json({ error: 'bad request' });
    return;
  }
  next();
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'not found' });
}

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const parserErr = err as BodyParserError;

    if (parserErr.type === 'entity.too.large' || parserErr.status === 413) {
      res.status(413).json({ error: 'payload too large' });
      return;
    }

    if (parserErr instanceof SyntaxError || parserErr.status === 400) {
      res.status(400).json({ error: 'bad request' });
      return;
    }

    logger.error('Unhandled request error', {
      message: err instanceof Error ? err.message : 'Unknown error',
    });
    res.status(500).json({ error: 'internal server error' });
  };
}
