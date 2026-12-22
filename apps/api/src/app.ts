import express, { type Express } from 'express';
import { createLogger, type Logger } from './lib/logger';
import { createAuthMiddleware } from './middleware/auth';
import { createErrorHandler, notFoundHandler, requireObjectBody } from './middleware/errors';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import { createBookingsService } from './modules/bookings/bookings.service';
import { createHandoffsRouter } from './modules/handoffs/handoffs.routes';
import { createHandoffsService } from './modules/handoffs/handoffs.service';
import { createQuotesRouter } from './modules/quotes/quotes.routes';
import { createQuotesService } from './modules/quotes/quotes.service';
import { createRoomsService } from './modules/rooms/rooms.service';

export interface CreateAppOptions {
  apiKey: string;
  requestsLogPath: string;
  logger?: Logger;
}

export function createApp(options: CreateAppOptions): Express {
  const logger = options.logger ?? createLogger();
  const app = express();

  app.disable('x-powered-by');
  app.use(createAuthMiddleware(options.apiKey));

  const parseJsonObject = [express.json({ limit: '10kb' }), requireObjectBody];
  app.post(['/quote', '/bargain', '/booking', '/handoff'], ...parseJsonObject);

  const roomsService = createRoomsService();
  const quotesService = createQuotesService(roomsService);
  const bookingsService = createBookingsService(quotesService, options.requestsLogPath);
  const handoffsService = createHandoffsService(options.requestsLogPath);

  app.use(createQuotesRouter(quotesService));
  app.use(createBookingsRouter(bookingsService));
  app.use(createHandoffsRouter(handoffsService));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
