import { appendRequestRecord } from '../../lib/requestStore';
import type { QuotesService } from '../quotes/quotes.service';
import type { BookingInput } from './bookings.schema';

export type BookingResponse = { saved: true; say: string } | { error: string };

export interface BookingsService {
  createBooking: (input: BookingInput) => BookingResponse;
}

export function createBookingsService(
  quotesService: QuotesService,
  requestsLogPath: string,
): BookingsService {
  return {
    createBooking(input: BookingInput): BookingResponse {
      const quote = quotesService.getQuote(input.quote_id);
      if (!quote) {
        return { error: 'Need quote_id, name and 10 digit phone' };
      }

      appendRequestRecord(requestsLogPath, 'booking_request', {
        ...quote,
        name: input.name,
        phone: input.phone,
      });

      return {
        saved: true,
        say: 'Request noted, NOT confirmed. Staff will send the booking link.',
      };
    },
  };
}
