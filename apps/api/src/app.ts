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
import { createRateLimitMiddleware } from './middleware/rateLimit';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import { createBookingsService } from './modules/bookings/bookings.service';
import { createFaqsRouter } from './modules/faqs/faqs.routes';
import { createFaqsService } from './modules/faqs/faqs.service';
import { createHandoffsRouter } from './modules/handoffs/handoffs.routes';
import { createHandoffsService } from './modules/handoffs/handoffs.service';
import { createQuotesRouter } from './modules/quotes/quotes.routes';
import { createQuotesService } from './modules/quotes/quotes.service';
import { createRoomsService } from './modules/rooms/rooms.service';
import { createServiceRequestsRouter } from './modules/serviceRequests/serviceRequests.routes';
import { createServiceRequestsService } from './modules/serviceRequests/serviceRequests.service';

export interface CreateAppOptions {
  prisma: PrismaClient;
  logger?: Logger;
  now?: () => Date;
  verificationRateLimitMax?: number;
}

const JSON_TOOL_ROUTES = [
  '/quote',
  '/bargain',
  '/booking',
  '/booking/lookup',
  '/booking/change',
  '/booking/cancel',
  '/handoff',
  '/faq',
  '/requests/housekeeping',
  '/requests/wakeup',
  '/requests/restaurant',
  '/requests/taxi',
  '/requests/complaint',
];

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
  app.post(JSON_TOOL_ROUTES, ...parseJsonObject);

  const verificationRateLimiter = createRateLimitMiddleware({
    windowMs: 15 * 60 * 1000,
    maxRequests: options.verificationRateLimitMax ?? 25,
    now: () => (options.now ? options.now().getTime() : Date.now()),
    body: {
      verified: false,
      rate_limited: true,
      error: 'Too many verification requests; please wait and try again.',
      say: 'Too many verification attempts right now. Please try again shortly or ask for our team.',
    },
  });

  const roomsService = createRoomsService(options.prisma);
  const quotesService = createQuotesService(options.prisma, roomsService, {
    ...(options.now ? { now: options.now } : {}),
  });
  const bookingsService = createBookingsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
  });
  const handoffsService = createHandoffsService(options.prisma);
  const faqsService = createFaqsService(options.prisma);
  const serviceRequestsService = createServiceRequestsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
  });

  app.use(createQuotesRouter(quotesService));
  app.use(createBookingsRouter(bookingsService, verificationRateLimiter));
  app.use(createHandoffsRouter(handoffsService));
  app.use(createFaqsRouter(faqsService));
  app.use(createServiceRequestsRouter(serviceRequestsService));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
