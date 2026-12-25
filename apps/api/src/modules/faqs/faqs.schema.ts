import { z } from 'zod';
import { optionalIndianPhoneField, optionalTextField } from '../../lib/validation';

export const faqSchema = z.object({
  question: z.string().trim().min(2).max(500),
  name: optionalTextField(120),
  phone: optionalIndianPhoneField,
});

export type FaqInput = z.infer<typeof faqSchema>;
