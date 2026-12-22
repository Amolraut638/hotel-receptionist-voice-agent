import { z } from 'zod';

const positiveWholeNumber = z.union([
  z.number().int().positive(),
  z
    .string()
    .trim()
    .regex(/^\d+$/)
    .transform((val) => Number(val))
    .refine((val) => Number.isSafeInteger(val) && val > 0),
]);

export const quoteSchema = z.object({
  room: z
    .string()
    .transform((val) => val.toLowerCase())
    .pipe(z.enum(['deluxe', 'suite'])),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  nights: positiveWholeNumber,
  guests: positiveWholeNumber,
  rooms: positiveWholeNumber.default(1),
});

export type QuoteInput = z.infer<typeof quoteSchema>;

export const bargainSchema = z.object({
  quote_id: z.string().min(1),
});

export type BargainInput = z.infer<typeof bargainSchema>;
