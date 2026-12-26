import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
  Router,
} from 'express';
import { asyncRoute, requireObjectBody } from '../../middleware/errors';
import { createDashboardController } from './dashboard.controller';
import type { DashboardService } from './dashboard.service';

export interface DashboardRouterOptions {
  dashboardService: DashboardService;
  staffAuthMiddleware: RequestHandler;
  loginRateLimiter: RequestHandler;
  nodeEnv?: string;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseHostname(rawHeader: string | undefined): string | null {
  if (!rawHeader) return null;
  const first = rawHeader.split(',')[0]?.trim();
  if (!first) return null;
  try {
    return new URL(`http://${first}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function createDashboardCsrfMiddleware(nodeEnv?: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const secFetchSite =
      typeof req.headers['sec-fetch-site'] === 'string'
        ? req.headers['sec-fetch-site'].trim().toLowerCase()
        : '';

    if (secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site request blocked' });
      return;
    }

    // Fallback check when Sec-Fetch-Site is absent in older browsers making cross-origin POSTs.
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!secFetchSite && originHeader && nodeEnv === 'production') {
      let originHost: string | null = null;
      try {
        originHost = new URL(originHeader).hostname.toLowerCase();
      } catch {
        originHost = null;
      }

      const allowedHosts = new Set(
        [
          parseHostname(
            typeof req.headers['x-forwarded-host'] === 'string'
              ? req.headers['x-forwarded-host']
              : undefined,
          ),
          parseHostname(typeof req.headers.host === 'string' ? req.headers.host : undefined),
        ].filter((host): host is string => host !== null),
      );

      if (!originHost || !allowedHosts.has(originHost)) {
        res.status(403).json({ error: 'Cross-origin request blocked' });
        return;
      }
    }

    next();
  };
}

export function createDashboardRouter(options: DashboardRouterOptions): Router {
  const router = Router();
  const controller = createDashboardController(options.dashboardService, options.nodeEnv);
  const parseLoginJson = [express.json({ limit: '10kb' }), requireObjectBody];

  router.use('/dashboard', createDashboardCsrfMiddleware(options.nodeEnv));

  router.post(
    '/dashboard/auth/login',
    options.loginRateLimiter,
    ...parseLoginJson,
    asyncRoute(controller.login),
  );
  router.post('/dashboard/auth/logout', asyncRoute(controller.logout));

  // Every route below strictly authenticates via the staff session cookie and ignores x-api-key.
  router.get('/dashboard/auth/me', options.staffAuthMiddleware, controller.me);
  router.get(
    '/dashboard/bookings',
    options.staffAuthMiddleware,
    asyncRoute(controller.listBookings),
  );
  router.post(
    '/dashboard/bookings/:id/confirm',
    options.staffAuthMiddleware,
    asyncRoute(controller.confirmBooking),
  );
  router.get(
    '/dashboard/handoffs',
    options.staffAuthMiddleware,
    asyncRoute(controller.listHandoffs),
  );
  router.post(
    '/dashboard/handoffs/:id/resolve',
    options.staffAuthMiddleware,
    asyncRoute(controller.resolveHandoff),
  );
  router.get(
    '/dashboard/service-requests',
    options.staffAuthMiddleware,
    asyncRoute(controller.listServiceRequests),
  );
  router.post(
    '/dashboard/service-requests/:id/resolve',
    options.staffAuthMiddleware,
    asyncRoute(controller.resolveServiceRequest),
  );
  router.get('/dashboard/rates', options.staffAuthMiddleware, asyncRoute(controller.listRates));
  router.put(
    '/dashboard/rates',
    options.staffAuthMiddleware,
    ...parseLoginJson,
    asyncRoute(controller.updateRates),
  );
  router.get('/dashboard/faqs', options.staffAuthMiddleware, asyncRoute(controller.listFaqs));
  router.post(
    '/dashboard/faqs',
    options.staffAuthMiddleware,
    ...parseLoginJson,
    asyncRoute(controller.createFaq),
  );
  router.put(
    '/dashboard/faqs/:id',
    options.staffAuthMiddleware,
    ...parseLoginJson,
    asyncRoute(controller.updateFaq),
  );
  router.delete(
    '/dashboard/faqs/:id',
    options.staffAuthMiddleware,
    asyncRoute(controller.deleteFaq),
  );
  router.get('/dashboard/calls', options.staffAuthMiddleware, asyncRoute(controller.listCalls));

  return router;
}
