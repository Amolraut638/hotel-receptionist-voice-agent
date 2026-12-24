import { z } from 'zod';
import { normalizeIndianPhone } from '../../lib/phone';
import { emptyToUndefined } from '../../lib/validation';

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
  name: z.string().trim().max(120).optional().default(''),
  phone: z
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
    }),
  room_no: z.string().trim().max(20).optional().default(''),
});

export type HandoffInput = z.infer<typeof handoffSchema>;
