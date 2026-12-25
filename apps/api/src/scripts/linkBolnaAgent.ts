import { loadDotEnvFiles } from '../config/env';
import { createPrismaClient, wakePrismaClient } from '../lib/prisma';

function getArgValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1]?.trim();
}

async function main(): Promise<void> {
  loadDotEnvFiles();

  const hotelSlug = getArgValue('--hotel') ?? getArgValue('--hotel-slug');
  const agentId = getArgValue('--agent-id');

  if (!hotelSlug || !agentId) {
    console.error('Usage: npm run bolna:link -- --hotel <slug> --agent-id <bolna_agent_id>');
    process.exit(1);
  }

  const prisma = createPrismaClient();
  try {
    await wakePrismaClient(prisma);

    const [hotel, existingOwner] = await Promise.all([
      prisma.hotel.findUnique({
        where: { slug: hotelSlug },
        select: { id: true, slug: true, name: true, isActive: true },
      }),
      prisma.hotel.findFirst({
        where: { bolnaAgentId: agentId },
        select: { id: true, slug: true },
      }),
    ]);

    if (!hotel || !hotel.isActive) {
      console.error(`Active hotel with slug "${hotelSlug}" not found.`);
      process.exit(1);
    }

    if (existingOwner && existingOwner.id !== hotel.id) {
      console.error(
        `Bolna agent_id "${agentId}" is already linked to hotel "${existingOwner.slug}". Refusing to reassign.`,
      );
      process.exit(1);
    }

    await prisma.hotel.update({
      where: { id: hotel.id },
      data: { bolnaAgentId: agentId },
    });

    console.log(
      JSON.stringify({
        ok: true,
        hotelSlug: hotel.slug,
        hotelName: hotel.name,
        bolnaAgentId: agentId,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
