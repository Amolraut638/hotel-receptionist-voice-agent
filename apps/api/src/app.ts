import type { PrismaClient } from '@prisma/client';
import express, { type Express } from 'express';
import { createLogger, type Logger } from './lib/logger';
import { createHotelAuthMiddleware } from './middleware/auth';
import {
  asyncRoute,
  createErrorHandler,
  notFoundHandler,
  requireObjectBody,
} from './middleware/errors';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import { createBookingsService } from './modules/bookings/bookings.service';
import { createHandoffsRouter } from './modules/handoffs/handoffs.routes';
import { createHandoffsService } from './modules/handoffs/handoffs.service';
import { createQuotesRouter } from './modules/quotes/quotes.routes';
import { createQuotesService } from './modules/quotes/quotes.service';
import { createRoomsService } from './modules/rooms/rooms.service';

export interface CreateAppOptions {
  prisma: PrismaClient;
  logger?: Logger;
  now?: () => Date;
}

export function createApp(options: CreateAppOptions): Express {
  const logger = options.logger ?? createLogger();
  const app = express();

  app.disable('x-powered-by');

  app.get(
    '/health',
    asyncRoute(async (_req, res) => {
      await options.prisma.$queryRaw`SELECT 1`;
      res.status(200).json({ ok: true });
    }),
  );

  app.use(createHotelAuthMiddleware(options.prisma));

  const parseJsonObject = [express.json({ limit: '10kb' }), requireObjectBody];
  app.post(['/quote', '/bargain', '/booking', '/handoff'], ...parseJsonObject);

  const roomsService = createRoomsService(options.prisma);
  const quotesService = createQuotesService(options.prisma, roomsService, {
    ...(options.now ? { now: options.now } : {}),
  });
  const bookingsService = createBookingsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
  });
  const handoffsService = createHandoffsService(options.prisma);

  app.use(createQuotesRouter(quotesService));
  app.use(createBookingsRouter(bookingsService));
  app.use(createHandoffsRouter(handoffsService));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
