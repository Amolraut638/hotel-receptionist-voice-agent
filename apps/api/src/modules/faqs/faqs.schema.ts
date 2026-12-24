import { z } from 'zod';
import { normalizeIndianPhone } from '../../lib/phone';

export const faqSchema = z.object({
  question: z.string().trim().min(2).max(500),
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
});

export type FaqInput = z.infer<typeof faqSchema>;
