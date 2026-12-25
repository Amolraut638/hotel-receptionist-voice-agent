import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL environment variable is required'),
  DIRECT_URL: z.string().min(1).optional(),
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  EMAIL_FROM: z.preprocess(
    emptyToUndefined,
    z.string().min(3).default('Hotel Receptionist <onboarding@resend.dev>'),
  ),
  MAINTENANCE_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  BOLNA_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  BOLNA_WEBHOOK_ALLOWED_IPS: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
});

export interface AppConfig {
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
  databaseUrl: string;
  directUrl?: string;
  resendApiKey?: string;
  emailFrom: string;
  maintenanceSecret?: string;
  bolnaWebhookSecret?: string;
  bolnaWebhookAllowedIps: string[];
}

export function loadDotEnvFiles(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../../.env'),
  ];

  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
    }
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppConfig {
  if (source === process.env) {
    loadDotEnvFiles();
  }

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const allowedIps = (parsed.data.BOLNA_WEBHOOK_ALLOWED_IPS ?? '')
    .split(',')
    .map((ip) => ip.trim().replace(/^::ffff:/, ''))
    .filter((ip) => ip.length > 0);

  return {
    port: parsed.data.PORT,
    nodeEnv: parsed.data.NODE_ENV,
    databaseUrl: parsed.data.DATABASE_URL,
    emailFrom: parsed.data.EMAIL_FROM,
    bolnaWebhookAllowedIps: allowedIps,
    ...(parsed.data.DIRECT_URL ? { directUrl: parsed.data.DIRECT_URL } : {}),
    ...(parsed.data.RESEND_API_KEY ? { resendApiKey: parsed.data.RESEND_API_KEY } : {}),
    ...(parsed.data.MAINTENANCE_SECRET
      ? { maintenanceSecret: parsed.data.MAINTENANCE_SECRET }
      : {}),
    ...(parsed.data.BOLNA_WEBHOOK_SECRET
      ? { bolnaWebhookSecret: parsed.data.BOLNA_WEBHOOK_SECRET }
      : {}),
  };
}
