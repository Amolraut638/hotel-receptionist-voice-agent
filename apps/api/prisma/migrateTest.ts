import { spawnSync } from 'node:child_process';
import { loadDotEnvFiles } from '../src/config/env';
import { assertSeparateTestDatabaseUrl, deriveDirectUrl } from '../src/lib/prisma';

loadDotEnvFiles();

const testDatabaseUrl = assertSeparateTestDatabaseUrl(
  process.env.TEST_DATABASE_URL,
  process.env.DATABASE_URL,
  process.env.DIRECT_URL,
);

const testDirectUrl = deriveDirectUrl(testDatabaseUrl);

const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    DIRECT_URL: testDirectUrl,
  },
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
