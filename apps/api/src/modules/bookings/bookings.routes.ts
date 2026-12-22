import { Router } from 'express';
import { createBookingsController } from './bookings.controller';
import type { BookingsService } from './bookings.service';

export function createBookingsRouter(bookingsService: BookingsService): Router {
  const router = Router();
  const controller = createBookingsController(bookingsService);

  router.post('/booking', controller.createBooking);

  return router;
}
