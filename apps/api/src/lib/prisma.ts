import { PrismaClient } from '@prisma/client';
import { loadDotEnvFiles } from '../config/env';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function parseDbTarget(rawUrl: string, label: string): { endpointDbKey: string; parsed: URL } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${label} must be a valid PostgreSQL connection URL`);
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`${label} must use postgresql:// or postgres://`);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(hostname) || hostname.endsWith('.local')) {
    throw new Error(`${label} must point to a cloud Neon Postgres instance, never localhost`);
  }

  // Strip -pooler so pooled and direct URLs from the same Neon branch compare equal.
  const normalizedHost = hostname.replace('-pooler.', '.');
  return {
    endpointDbKey: `${normalizedHost}${parsed.pathname}`,
    parsed,
  };
}

export function assertSeparateTestDatabaseUrl(
  testDatabaseUrl: string | undefined,
  mainDatabaseUrl?: string,
  mainDirectUrl?: string,
): string {
  if (!testDatabaseUrl || testDatabaseUrl.startsWith('replace-with-')) {
    throw new Error(
      'TEST_DATABASE_URL is not configured. Set it to a separate Neon test branch connection string.',
    );
  }

  const testTarget = parseDbTarget(testDatabaseUrl, 'TEST_DATABASE_URL');
  const sslMode = testTarget.parsed.searchParams.get('sslmode');
  if (!sslMode || sslMode === 'disable') {
    throw new Error('TEST_DATABASE_URL must require TLS (e.g. sslmode=require)');
  }

  const mainCandidates = [
    { name: 'DATABASE_URL', value: mainDatabaseUrl },
    { name: 'DIRECT_URL', value: mainDirectUrl },
  ];

  for (const candidate of mainCandidates) {
    if (!candidate.value || candidate.value.startsWith('replace-with-')) continue;
    try {
      const mainTarget = parseDbTarget(candidate.value, candidate.name);
      if (mainTarget.endpointDbKey === testTarget.endpointDbKey) {
        throw new Error(
          `Refusing to run tests: TEST_DATABASE_URL points to the same Neon branch as ${candidate.name}. Use a separate Neon test branch.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Refusing to run tests:')) {
        throw err;
      }
    }
  }

  return testDatabaseUrl;
}

function isNeonHost(hostname: string): boolean {
  return hostname.toLowerCase().endsWith('.neon.tech');
}

export function deriveDirectUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hostname = parsed.hostname.replace('-pooler.', '.');
  parsed.searchParams.delete('pgbouncer');
  parsed.searchParams.delete('pool_timeout');
  if (isNeonHost(parsed.hostname) && !parsed.searchParams.has('connect_timeout')) {
    parsed.searchParams.set('connect_timeout', '30');
  }
  return parsed.toString();
}

export function withNeonPoolerParams(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.hostname.includes('-pooler.') && !parsed.searchParams.has('pgbouncer')) {
    parsed.searchParams.set('pgbouncer', 'true');
  }
  if (isNeonHost(parsed.hostname)) {
    if (!parsed.searchParams.has('connect_timeout')) {
      parsed.searchParams.set('connect_timeout', '30');
    }
    if (!parsed.searchParams.has('pool_timeout')) {
      parsed.searchParams.set('pool_timeout', '30');
    }
  }
  return parsed.toString();
}

export const DEFAULT_TX_OPTIONS = {
  timeout: 45_000,
  maxWait: 20_000,
} as const;

export async function wakePrismaClient(prisma: PrismaClient, maxAttempts = 4): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }
}

export async function wakeDatabaseUrl(rawUrl: string, maxAttempts = 4): Promise<void> {
  const client = new PrismaClient({
    datasources: { db: { url: withNeonPoolerParams(rawUrl) } },
  });
  try {
    await wakePrismaClient(client, maxAttempts);
  } finally {
    await client.$disconnect().catch(() => undefined);
  }
}

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  loadDotEnvFiles();

  const resolvedUrl = databaseUrl ?? process.env.DATABASE_URL;
  if (resolvedUrl) {
    return new PrismaClient({
      datasources: {
        db: { url: withNeonPoolerParams(resolvedUrl) },
      },
    });
  }

  return new PrismaClient();
}
