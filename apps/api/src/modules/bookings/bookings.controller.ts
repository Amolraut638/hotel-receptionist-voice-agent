import type { Request, Response } from 'express';
import { getRequestHotel } from '../../middleware/auth';
import {
  bookingCancelSchema,
  bookingChangeSchema,
  bookingLookupSchema,
  bookingSchema,
} from './bookings.schema';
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

    lookupBooking: async (req: Request, res: Response): Promise<void> => {
      const parsed = bookingLookupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({
          verified: false,
          error: 'Could not verify booking details',
          say: 'Please provide both your booking reference and 10-digit phone number.',
        });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await bookingsService.lookupBooking(hotel, parsed.data);
      res.status(200).json(result);
    },

    requestBookingChange: async (req: Request, res: Response): Promise<void> => {
      const parsed = bookingChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        const detailsIssue = parsed.error.issues.some((issue) => issue.path[0] === 'details');
        res.status(200).json({
          verified: false,
          error: detailsIssue
            ? 'Please specify what change you would like'
            : 'Need booking_ref, 10 digit Indian phone, and change details',
          say: detailsIssue
            ? 'Please tell me what change you want to request for your booking.'
            : 'Please share your booking reference, 10-digit phone number, and requested change.',
        });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await bookingsService.requestBookingChange(hotel, parsed.data);
      res.status(200).json(result);
    },

    requestBookingCancellation: async (req: Request, res: Response): Promise<void> => {
      const parsed = bookingCancelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({
          verified: false,
          error: 'Need booking_ref and 10 digit Indian phone',
          say: 'Please provide both your booking reference and 10-digit phone number to request cancellation.',
        });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await bookingsService.requestBookingCancellation(hotel, parsed.data);
      res.status(200).json(result);
    },
  };
}
