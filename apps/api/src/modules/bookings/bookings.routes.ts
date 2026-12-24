import { Router } from 'express';
import { asyncRoute } from '../../middleware/errors';
import { createBookingsController } from './bookings.controller';
import type { BookingsService } from './bookings.service';

export function createBookingsRouter(bookingsService: BookingsService): Router {
  const router = Router();
  const controller = createBookingsController(bookingsService);

  router.post('/booking', asyncRoute(controller.createBooking));

  return router;
}
