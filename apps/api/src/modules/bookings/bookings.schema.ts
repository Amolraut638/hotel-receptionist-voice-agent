import { z } from 'zod';
import { compactBookingRef } from '../../lib/bookingRef';
import { normalizeIndianPhone } from '../../lib/phone';
import { emptyToUndefined } from '../../lib/validation';

const normalizedPhoneField = z
  .string()
  .trim()
  .transform((val) => normalizeIndianPhone(val))
  .refine((val): val is string => val !== null, {
    message: 'Valid 10 digit Indian phone required',
  });

const bookingRefField = z
  .string()
  .trim()
  .max(60)
  .refine((val) => {
    const compact = compactBookingRef(val);
    return compact.length >= 3 && compact.length <= 40;
  }, 'Valid booking reference required')
  .transform((val) => val.trim().toUpperCase());

export const bookingSchema = z.object({
  quote_id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  phone: normalizedPhoneField,
});

export type BookingInput = z.infer<typeof bookingSchema>;

export const bookingLookupSchema = z.object({
  booking_ref: bookingRefField,
  phone: normalizedPhoneField,
});

export type BookingLookupInput = z.infer<typeof bookingLookupSchema>;

export const bookingChangeSchema = z.object({
  booking_ref: bookingRefField,
  phone: normalizedPhoneField,
  details: z.string().trim().min(3).max(1500),
  requested_check_in_date: emptyToUndefined(
    z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  ),
  requested_nights: emptyToUndefined(z.coerce.number().int().min(1).max(30).optional()),
  requested_rooms: emptyToUndefined(z.coerce.number().int().min(1).max(20).optional()),
});

export type BookingChangeInput = z.infer<typeof bookingChangeSchema>;

export const bookingCancelSchema = z.object({
  booking_ref: bookingRefField,
  phone: normalizedPhoneField,
  reason: emptyToUndefined(
    z.string().trim().min(1).max(1000).optional().default('Caller requested cancellation'),
  ),
});

export type BookingCancelInput = z.infer<typeof bookingCancelSchema>;
