import { z } from 'zod';

export const bookingSchema = z.object({
  quote_id: z.string().min(1),
  name: z.string().min(1),
  phone: z.string().regex(/^\d{10}$/),
});

export type BookingInput = z.infer<typeof bookingSchema>;
