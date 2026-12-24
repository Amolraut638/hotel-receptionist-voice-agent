import type { Request, Response } from 'express';
import { getRequestHotel } from '../../middleware/auth';
import { bookingSchema } from './bookings.schema';
import type { BookingsService } from './bookings.service';

export function createBookingsController(bookingsService: BookingsService) {
  return {
    createBooking: async (req: Request, res: Response): Promise<void> => {
      const parsed = bookingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({ error: 'Need quote_id, name and 10 digit Indian phone' });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await bookingsService.createBooking(hotel, parsed.data);
      res.status(200).json(result);
    },
  };
}
