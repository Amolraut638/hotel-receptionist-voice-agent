import type { Request, Response } from 'express';
import { bookingSchema } from './bookings.schema';
import type { BookingsService } from './bookings.service';

export function createBookingsController(bookingsService: BookingsService) {
  return {
    createBooking: (req: Request, res: Response): void => {
      const parsed = bookingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({ error: 'Need quote_id, name and 10 digit phone' });
        return;
      }

      const result = bookingsService.createBooking(parsed.data);
      res.status(200).json(result);
    },
  };
}
