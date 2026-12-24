import { createPrismaClient, wakePrismaClient } from '../src/lib/prisma';
import { seedSampleHotels } from './seedData';

async function main(): Promise<void> {
  const prisma = createPrismaClient();
  try {
    await wakePrismaClient(prisma);
    const result = await seedSampleHotels(prisma);
    console.log(
      JSON.stringify({
        seededHotels: result.hotels.map((hotel) => ({
          id: hotel.id,
          slug: hotel.slug,
          name: hotel.name,
        })),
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
