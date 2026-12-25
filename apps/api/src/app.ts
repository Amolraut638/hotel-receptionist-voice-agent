import type { PrismaClient } from '@prisma/client';
import express, { type Express } from 'express';
import { createResendEmailSender, type EmailSender } from './integrations/email/resend';
import { createLogger, type Logger } from './lib/logger';
import { createHotelAuthMiddleware } from './middleware/auth';
import {
  asyncRoute,
  createErrorHandler,
  notFoundHandler,
  requireObjectBody,
} from './middleware/errors';
import { createRateLimitMiddleware } from './middleware/rateLimit';
import { createStaffAuthMiddleware } from './middleware/staffAuth';
import { type AlertsService, createAlertsService } from './modules/alerts/alerts.service';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import { createBookingsService } from './modules/bookings/bookings.service';
import { createDashboardRouter } from './modules/dashboard/dashboard.routes';
import { createDashboardService } from './modules/dashboard/dashboard.service';
import { createFaqsRouter } from './modules/faqs/faqs.routes';
import { createFaqsService } from './modules/faqs/faqs.service';
import { createHandoffsRouter } from './modules/handoffs/handoffs.routes';
import { createHandoffsService } from './modules/handoffs/handoffs.service';
import { createMaintenanceRouter } from './modules/maintenance/maintenance.routes';
import { createMaintenanceService } from './modules/maintenance/maintenance.service';
import { createQuotesRouter } from './modules/quotes/quotes.routes';
import { createQuotesService } from './modules/quotes/quotes.service';
import { createRoomsService } from './modules/rooms/rooms.service';
import { createServiceRequestsRouter } from './modules/serviceRequests/serviceRequests.routes';
import { createServiceRequestsService } from './modules/serviceRequests/serviceRequests.service';
import { createBolnaWebhookRouter } from './modules/webhooks/bolna.routes';
import { createBolnaWebhookService } from './modules/webhooks/bolna.service';

export interface CreateAppOptions {
  prisma: PrismaClient;
  logger?: Logger;
  now?: () => Date;
  verificationRateLimitMax?: number;
  loginRateLimitMax?: number;
  emailSender?: EmailSender;
  alertsService?: AlertsService;
  resendApiKey?: string;
  emailFrom?: string;
  nodeEnv?: string;
  maintenanceSecret?: string;
  bolnaWebhookSecret?: string;
  bolnaWebhookAllowedIps?: string[];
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
  // Render runs behind one reverse proxy hop; needed so rate limiting tracks caller IPs.
  app.set('trust proxy', 1);

  const resolvedNodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';

  const emailSender =
    options.emailSender ??
    createResendEmailSender({
      ...(options.resendApiKey ? { apiKey: options.resendApiKey } : {}),
      from: options.emailFrom ?? 'Hotel Receptionist <onboarding@resend.dev>',
      nodeEnv: resolvedNodeEnv,
    });

  const alertsService =
    options.alertsService ??
    createAlertsService(options.prisma, emailSender, {
      logger,
      ...(options.now ? { now: options.now } : {}),
    });

  const bookingsService = createBookingsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
    alertsService,
  });

  const dashboardService = createDashboardService(options.prisma, bookingsService, {
    ...(options.now ? { now: options.now } : {}),
    alertsService,
  });

  const maintenanceService = createMaintenanceService(options.prisma, alertsService, {
    ...(options.now ? { now: options.now } : {}),
  });

  // Liveness stays DB-free so Render health polling does not prevent Neon 5m auto-suspend.
  app.get('/health', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.get(
    '/health/db',
    asyncRoute(async (_req, res) => {
      await options.prisma.$queryRaw`SELECT 1`;
      res.status(200).json({ ok: true, db: 'ok' });
    }),
  );

  // Protected by MAINTENANCE_SECRET header rather than hotel x-api-key.
  app.use(createMaintenanceRouter(maintenanceService, options.maintenanceSecret));

  // Protected by BOLNA_WEBHOOK_SECRET (+ optional BOLNA_WEBHOOK_ALLOWED_IPS) rather than x-api-key.
  const bolnaWebhookService = createBolnaWebhookService(options.prisma, {
    logger,
    ...(options.now ? { now: options.now } : {}),
  });
  app.use(
    createBolnaWebhookRouter({
      webhookService: bolnaWebhookService,
      logger,
      ...(options.bolnaWebhookSecret ? { webhookSecret: options.bolnaWebhookSecret } : {}),
      ...(options.bolnaWebhookAllowedIps ? { allowedIps: options.bolnaWebhookAllowedIps } : {}),
    }),
  );

  // Mounted before hotel x-api-key auth so dashboard routes rely strictly on staff sessions
  // and cannot be called using a voice-agent API key.
  const loginRateLimiter = createRateLimitMiddleware({
    windowMs: 15 * 60 * 1000,
    maxRequests: options.loginRateLimitMax ?? 15,
    statusCode: 429,
    now: () => (options.now ? options.now().getTime() : Date.now()),
    keyFn: (req) => `login:${req.ip || 'unknown'}`,
    body: {
      error: 'Too many login attempts. Please wait and try again.',
    },
  });
  const staffAuthMiddleware = createStaffAuthMiddleware(options.prisma, options.now);
  app.use(
    createDashboardRouter({
      dashboardService,
      staffAuthMiddleware,
      loginRateLimiter,
      nodeEnv: resolvedNodeEnv,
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
    alertsService,
  });
  const handoffsService = createHandoffsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
    alertsService,
  });
  const faqsService = createFaqsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
    alertsService,
  });
  const serviceRequestsService = createServiceRequestsService(options.prisma, {
    ...(options.now ? { now: options.now } : {}),
    alertsService,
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
