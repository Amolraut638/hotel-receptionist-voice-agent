import { loadDotEnvFiles } from '../config/env';
import { hashPassword } from '../lib/password';
import { createPrismaClient, wakePrismaClient } from '../lib/prisma';

function getArgValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1]?.trim();
}

async function main(): Promise<void> {
  loadDotEnvFiles();

  const hotelSlug = getArgValue('--hotel') ?? getArgValue('--hotel-slug');
  const rawEmail = getArgValue('--email');
  const name = getArgValue('--name');
  const password = getArgValue('--password');
  const rawRole = (getArgValue('--role') ?? 'STAFF').toUpperCase();

  if (!hotelSlug || !rawEmail || !name || !password) {
    console.error(
      'Usage: npm run staff:create -- --hotel <slug> --email <email> --name "<Full Name>" --password "<min 8 chars>" [--role STAFF|MANAGER]',
    );
    process.exit(1);
  }

  const email = rawEmail.trim().toLowerCase();
  if (!email.includes('@') || email.length < 5) {
    console.error('Invalid email address');
    process.exit(1);
  }

  if (password.length < 8) {
    console.error('Password must be at least 8 characters');
    process.exit(1);
  }

  const role = rawRole === 'MANAGER' || rawRole === 'ADMIN' ? rawRole : 'STAFF';

  const prisma = createPrismaClient();
  try {
    await wakePrismaClient(prisma);

    const hotel = await prisma.hotel.findUnique({
      where: { slug: hotelSlug },
      select: { id: true, slug: true, name: true, isActive: true },
    });

    if (!hotel || !hotel.isActive) {
      console.error(`Active hotel with slug "${hotelSlug}" not found.`);
      process.exit(1);
    }

    const existing = await prisma.staffUser.findUnique({
      where: { email },
      select: { id: true, hotelId: true },
    });

    if (existing && existing.hotelId !== hotel.id) {
      console.error(
        `A staff account with email "${email}" already belongs to another hotel. Refusing to reassign.`,
      );
      process.exit(1);
    }

    const passwordHash = await hashPassword(password);

    const user = existing
      ? await prisma.staffUser.update({
          where: { id: existing.id },
          data: {
            name,
            role,
            passwordHash,
            isActive: true,
          },
          select: { id: true, email: true, name: true, role: true },
        })
      : await prisma.staffUser.create({
          data: {
            hotelId: hotel.id,
            email,
            name,
            role,
            passwordHash,
            isActive: true,
          },
          select: { id: true, email: true, name: true, role: true },
        });

    console.log(
      JSON.stringify({
        ok: true,
        action: existing ? 'updated' : 'created',
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        hotelSlug: hotel.slug,
        hotelName: hotel.name,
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
