import { z } from 'zod';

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

export type StaffLoginInput = z.infer<typeof staffLoginSchema>;
