import { z } from 'zod';
import { normalizeIndianPhone } from '../../lib/phone';

export const bookingSchema = z.object({
  quote_id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  phone: z
    .string()
    .trim()
    .transform((val) => normalizeIndianPhone(val))
    .refine((val): val is string => val !== null, {
      message: 'Valid 10 digit Indian phone required',
    }),
});

export type BookingInput = z.infer<typeof bookingSchema>;
