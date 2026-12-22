import { z } from 'zod';

export const handoffSchema = z.object({
  category: z.string().optional(),
  details: z.string().min(1),
  name: z.string().optional().default(''),
  phone: z.string().optional().default(''),
  room_no: z.string().optional().default(''),
});

export type HandoffInput = z.infer<typeof handoffSchema>;
