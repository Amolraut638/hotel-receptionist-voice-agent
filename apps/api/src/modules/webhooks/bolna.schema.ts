import { z } from 'zod';

const optionalNonNegativeDuration = z.preprocess(
  (val) => (val === null || val === undefined || val === '' ? null : val),
  z.coerce.number().finite().min(0).max(86_400).nullable(),
);

// Only parse fields we actually store; Zod object() strips headers, tool keys, numbers, and recording URLs.
export const bolnaWebhookSchema = z.object({
  id: z.string().trim().min(1, 'Execution id is required').max(128),
  agent_id: z.string().trim().min(1, 'agent_id is required').max(128),
  status: z.string().trim().min(1).max(64).default('unknown'),
  conversation_duration: optionalNonNegativeDuration.optional(),
  transcript: z
    .string()
    .max(200_000)
    .nullable()
    .optional()
    .transform((val) => val ?? ''),
  created_at: z.string().trim().max(64).nullable().optional(),
  updated_at: z.string().trim().max(64).nullable().optional(),
  telephony_data: z
    .object({
      duration: optionalNonNegativeDuration.optional(),
    })
    .nullable()
    .optional(),
});

export type BolnaWebhookInput = z.infer<typeof bolnaWebhookSchema>;
