import { z } from 'zod';
import { getTodayIsoInTimeZone, parseIsoDateToUtc } from '../../lib/dates';

export const staffLoginSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Valid email is required')
    .max(200)
    .transform((val) => val.toLowerCase()),
  password: z.string().min(1, 'Password is required').max(200),
});

export const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid resource identifier'),
});

const isoDateField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format')
  .refine((val) => parseIsoDateToUtc(val) !== null, {
    message: 'Invalid calendar date',
  });

export const listRatesQuerySchema = z.object({
  start_date: isoDateField.optional(),
  days: z.coerce.number().int().min(1).max(31).default(14),
});

export const updateRatesSchema = z
  .object({
    room_type_id: z.string().uuid('Invalid room_type_id'),
    start_date: isoDateField,
    end_date: isoDateField.optional(),
    rate: z.coerce
      .number()
      .finite()
      .min(0, 'Rate cannot be negative')
      .max(1_000_000, 'Rate is unreasonably high'),
    floor_rate: z.coerce
      .number()
      .finite()
      .min(0, 'Floor price cannot be negative')
      .max(1_000_000, 'Floor price is unreasonably high'),
    bargain_step: z.coerce
      .number()
      .finite()
      .min(0, 'Bargain step cannot be negative')
      .max(500_000, 'Bargain step is unreasonably high'),
    total_rooms: z.coerce
      .number()
      .int('Total rooms must be a whole number')
      .min(0, 'Availability cannot be negative')
      .max(10_000, 'Total rooms is unreasonably high'),
    is_closed: z.boolean().default(false),
  })
  .refine((data) => Math.round(data.floor_rate * 100) <= Math.round(data.rate * 100), {
    message: 'Floor price cannot exceed room rate',
    path: ['floor_rate'],
  })
  .refine(
    (data) => {
      if (!data.end_date) return true;
      const start = parseIsoDateToUtc(data.start_date);
      const end = parseIsoDateToUtc(data.end_date);
      if (!start || !end) return false;
      const diffDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
      return diffDays >= 0 && diffDays < 31;
    },
    {
      message: 'end_date must be on or after start_date and cover at most 31 days',
      path: ['end_date'],
    },
  );

export const upsertFaqSchema = z.object({
  topic: z
    .string()
    .trim()
    .min(2, 'Topic is required')
    .max(80)
    .transform((val) =>
      val
        .toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_-]/g, ''),
    )
    .refine((val) => val.length >= 2, {
      message: 'Topic must contain at least 2 alphanumeric characters',
    }),
  keywords: z
    .array(z.string().trim().min(1).max(60))
    .max(30)
    .default([])
    .transform((items) => Array.from(new Set(items.map((item) => item.toLowerCase())))),
  question: z.string().trim().min(3, 'Question is required').max(300),
  answer: z.string().trim().min(3, 'Answer is required').max(2000),
  is_active: z.boolean().default(true),
});

export function resolveDefaultRateStartDate(timeZone: string, now: Date): string {
  return getTodayIsoInTimeZone(timeZone, now);
}

export type StaffLoginInput = z.infer<typeof staffLoginSchema>;
export type ListRatesQuery = z.infer<typeof listRatesQuerySchema>;
export type UpdateRatesInput = z.infer<typeof updateRatesSchema>;
export type UpsertFaqInput = z.infer<typeof upsertFaqSchema>;
