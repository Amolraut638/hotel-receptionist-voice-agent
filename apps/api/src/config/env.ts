import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL environment variable is required'),
  DIRECT_URL: z.string().min(1).optional(),
});

export interface AppConfig {
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
  databaseUrl: string;
  directUrl?: string;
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

  return {
    port: parsed.data.PORT,
    nodeEnv: parsed.data.NODE_ENV,
    databaseUrl: parsed.data.DATABASE_URL,
    ...(parsed.data.DIRECT_URL ? { directUrl: parsed.data.DIRECT_URL } : {}),
  };
}
