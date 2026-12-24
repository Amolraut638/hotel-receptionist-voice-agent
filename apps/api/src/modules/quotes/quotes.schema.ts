import { z } from 'zod';
import { emptyToUndefined } from '../../lib/validation';

function parseWholeNumber(max: number) {
  return z.union([
    z.number().int().min(1).max(max),
    z
      .string()
      .trim()
      .regex(/^\d+$/)
      .transform((val) => Number(val))
      .refine((val) => Number.isSafeInteger(val) && val >= 1 && val <= max),
  ]);
}

export const quoteSchema = z.object({
  room: z.string().trim().min(1),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/),
  nights: parseWholeNumber(30),
  guests: parseWholeNumber(200),
  rooms: emptyToUndefined(parseWholeNumber(100).optional().default(1)),
  name: emptyToUndefined(z.string().trim().min(1).max(120).optional()),
  phone: emptyToUndefined(z.string().trim().min(1).max(20).optional()),
});

export type QuoteInput = z.infer<typeof quoteSchema>;

export const bargainSchema = z.object({
  quote_id: z.string().trim().min(1).max(40),
});

export type BargainInput = z.infer<typeof bargainSchema>;
