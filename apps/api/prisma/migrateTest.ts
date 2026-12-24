import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { loadDotEnvFiles } from '../src/config/env';
import { assertSeparateTestDatabaseUrl, deriveDirectUrl, wakeDatabaseUrl } from '../src/lib/prisma';

async function main(): Promise<void> {
  loadDotEnvFiles();

  const testDatabaseUrl = assertSeparateTestDatabaseUrl(
    process.env.TEST_DATABASE_URL,
    process.env.DATABASE_URL,
    process.env.DIRECT_URL,
  );

  const testDirectUrl = deriveDirectUrl(testDatabaseUrl);
  await wakeDatabaseUrl(testDirectUrl);

  const prismaCli = path.resolve(__dirname, '..', 'node_modules', 'prisma', 'build', 'index.js');

  const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    stdio: 'inherit',
    shell: false,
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
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
