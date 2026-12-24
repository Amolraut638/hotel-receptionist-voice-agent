import { z } from 'zod';
import { normalizeIndianPhone } from '../../lib/phone';
import { emptyToUndefined } from '../../lib/validation';

const optionalPhoneField = z
  .string()
  .trim()
  .optional()
  .default('')
  .transform((val) => {
    if (val === '') return '';
    return normalizeIndianPhone(val);
  })
  .refine((val): val is string => val !== null, {
    message: 'Valid 10 digit Indian phone required when phone is provided',
  });

const requiredPhoneField = z
  .string()
  .trim()
  .transform((val) => normalizeIndianPhone(val))
  .refine((val): val is string => val !== null, {
    message: 'Valid 10 digit Indian phone required',
  });

const optionalDateField = emptyToUndefined(
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
    .optional(),
);

export const housekeepingSchema = z
  .object({
    details: z.string().trim().min(2).max(1000),
    room_no: z.string().trim().max(20).optional().default(''),
    name: z.string().trim().max(120).optional().default(''),
    phone: optionalPhoneField,
  })
  .refine((data) => data.room_no.length > 0 || data.phone.length > 0, {
    message: 'Please provide room_no or phone number',
    path: ['room_no'],
  });

export const wakeupCallSchema = z
  .object({
    wake_time: z.string().trim().min(2).max(40),
    date: optionalDateField,
    room_no: z.string().trim().max(20).optional().default(''),
    name: z.string().trim().max(120).optional().default(''),
    phone: optionalPhoneField,
    details: z.string().trim().max(500).optional().default(''),
  })
  .refine((data) => data.room_no.length > 0 || data.phone.length > 0, {
    message: 'Please provide room_no or phone number',
    path: ['room_no'],
  });

export const restaurantSchema = z.object({
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  reservation_time: z.string().trim().min(2).max(40),
  party_size: z.coerce.number().int().min(1).max(50),
  name: z.string().trim().min(1).max(120),
  phone: requiredPhoneField,
  room_no: z.string().trim().max(20).optional().default(''),
  details: z.string().trim().max(500).optional().default(''),
});

export const taxiSchema = z.object({
  pickup_time: z.string().trim().min(2).max(40),
  destination: z.string().trim().min(2).max(200),
  date: optionalDateField,
  pickup_location: emptyToUndefined(z.string().trim().max(120).optional().default('Hotel lobby')),
  passengers: emptyToUndefined(z.coerce.number().int().min(1).max(20).optional().default(1)),
  name: z.string().trim().min(1).max(120),
  phone: requiredPhoneField,
  room_no: z.string().trim().max(20).optional().default(''),
  details: z.string().trim().max(500).optional().default(''),
});

export const complaintSchema = z.object({
  details: z.string().trim().min(3).max(2000),
  category: emptyToUndefined(z.string().trim().max(60).optional().default('general')),
  name: z.string().trim().max(120).optional().default(''),
  phone: optionalPhoneField,
  room_no: z.string().trim().max(20).optional().default(''),
});

export type HousekeepingInput = z.infer<typeof housekeepingSchema>;
export type WakeupCallInput = z.infer<typeof wakeupCallSchema>;
export type RestaurantInput = z.infer<typeof restaurantSchema>;
export type TaxiInput = z.infer<typeof taxiSchema>;
export type ComplaintInput = z.infer<typeof complaintSchema>;
