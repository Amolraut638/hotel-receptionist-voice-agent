import { Router, type RequestHandler } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createBookingsController } from './bookings.controller';
import type { BookingsService } from './bookings.service';

export function createBookingsRouter(
  bookingsService: BookingsService,
  verificationRateLimiter?: RequestHandler,
): Router {
  const router = Router();
  const controller = createBookingsController(bookingsService);
  const guard = verificationRateLimiter ? [verificationRateLimiter] : [];

  router.post('/booking', asyncRoute(controller.createBooking));
  router.post('/booking/lookup', ...guard, asyncRoute(controller.lookupBooking));
  router.post('/booking/change', ...guard, asyncRoute(controller.requestBookingChange));
  router.post('/booking/cancel', ...guard, asyncRoute(controller.requestBookingCancellation));

  return router;
}
