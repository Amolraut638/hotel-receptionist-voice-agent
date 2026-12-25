import { z } from 'zod';
import {
  emptyToUndefined,
  optionalIndianPhoneField,
  optionalTextField,
} from '../../lib/validation';

export const handoffSchema = z.object({
  category: emptyToUndefined(
    z
      .string()
      .trim()
      .min(1)
      .max(60)
      .transform((val) => val.toLowerCase())
      .optional()
      .default('general'),
  ),
  details: z.string().trim().min(1).max(2000),
  name: optionalTextField(120),
  phone: optionalIndianPhoneField,
  room_no: optionalTextField(20),
});

export type HandoffInput = z.infer<typeof handoffSchema>;
