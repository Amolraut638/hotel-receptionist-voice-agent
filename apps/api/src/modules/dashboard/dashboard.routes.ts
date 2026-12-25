import express, { Router, type RequestHandler } from 'express';
import { asyncRoute, requireObjectBody } from '../../middleware/errors';
import { createDashboardController } from './dashboard.controller';
import type { DashboardService } from './dashboard.service';

export interface DashboardRouterOptions {
  dashboardService: DashboardService;
  staffAuthMiddleware: RequestHandler;
  loginRateLimiter: RequestHandler;
  nodeEnv?: string;
}

export function createDashboardRouter(options: DashboardRouterOptions): Router {
  const router = Router();
  const controller = createDashboardController(options.dashboardService, options.nodeEnv);
  const parseLoginJson = [express.json({ limit: '10kb' }), requireObjectBody];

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
