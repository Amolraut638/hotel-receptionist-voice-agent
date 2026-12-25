import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashApiKey } from '../lib/apiKey';
import { loadDotEnvFiles } from '../config/env';
import { createPrismaClient, wakePrismaClient } from '../lib/prisma';

interface BolnaToolDefinition {
  name: string;
  description: string;
  pre_call_message?: string;
  parameters: Record<string, unknown>;
  key: string;
  value: {
    method: string;
    url: string;
    headers: Record<string, string>;
    param: Record<string, string>;
  };
}

export function renderBolnaToolDefinition(
  rawJson: string,
  baseUrl: string,
  hotelApiKey: string,
): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const parsed = JSON.parse(rawJson) as BolnaToolDefinition;
  const updated: BolnaToolDefinition = {
    ...parsed,
    value: {
      ...parsed.value,
      url: parsed.value.url.replace('https://<YOUR_API_BASE_URL>', normalizedBase),
      headers: {
        ...parsed.value.headers,
        'x-api-key': hotelApiKey,
      },
    },
  };
  return `${JSON.stringify(updated, null, 2)}\n`;
}

function getArgValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1]?.trim();
}

async function main(): Promise<void> {
  loadDotEnvFiles();
  const baseUrl = getArgValue('--base-url') ?? 'https://hotel-receptionist-api.onrender.com';
  const slug = getArgValue('--slug') ?? 'sunrise-resort-sample';
  const alertEmail = getArgValue('--alert-email');

  if (!baseUrl.startsWith('https://')) {
    console.error('--base-url must start with https://');
    process.exit(1);
  }

  const envSeedKey = process.env.SEED_SUNRISE_API_KEY?.trim();
  const rawApiKey =
    envSeedKey && envSeedKey.length >= 16 && !envSeedKey.startsWith('replace-with-')
      ? envSeedKey
      : `sunrise-${crypto.randomBytes(16).toString('hex')}`;

  const prisma = createPrismaClient();
  try {
    await wakePrismaClient(prisma);
    const existing = await prisma.hotel.findUnique({
      where: { slug },
      select: { id: true, name: true },
    });

    if (!existing) {
      console.error(`Hotel with slug "${slug}" not found. Run prisma db seed first.`);
      process.exit(1);
    }

    await prisma.hotel.update({
      where: { id: existing.id },
      data: {
        apiKeyHash: hashApiKey(rawApiKey),
        ...(alertEmail && alertEmail.includes('@') ? { alertEmail } : {}),
      },
    });

    const repoRoot = path.resolve(__dirname, '../../../..');
    const sourceDir = path.join(repoRoot, 'agent', 'tools');
    const outDir = path.join(repoRoot, 'apps', 'api', 'dist', 'bolna-tools');
    fs.mkdirSync(outDir, { recursive: true });

    const files = fs
      .readdirSync(sourceDir)
      .filter((name) => name.endsWith('.json'))
      .sort();

    for (const file of files) {
      const raw = fs.readFileSync(path.join(sourceDir, file), 'utf8');
      const rendered = renderBolnaToolDefinition(raw, baseUrl, rawApiKey);
      fs.writeFileSync(path.join(outDir, file), rendered, 'utf8');
    }

    console.log(
      JSON.stringify({
        ok: true,
        hotelSlug: slug,
        hotelName: existing.name,
        baseUrl: baseUrl.replace(/\/+$/, ''),
        toolsWritten: files.length,
        outputDir: 'apps/api/dist/bolna-tools',
        note: 'Files in dist/bolna-tools are gitignored and contain the rotated hotel API key.',
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
