import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDotEnvFiles } from '../src/config/env';
import { hashApiKey, verifyApiKeyHash } from '../src/lib/apiKey';
import {
  assertSeparateTestDatabaseUrl,
  createPrismaClient,
  deriveDirectUrl,
  wakePrismaClient,
  withNeonPoolerParams,
} from '../src/lib/prisma';
import { seedSampleHotels } from '../prisma/seedData';

describe('API key hashing helpers', () => {
  it('hashes raw API keys deterministically and never returns plaintext', () => {
    const rawKey = 'hotel-secret-api-key-example';
    const hashed = hashApiKey(rawKey);

    expect(hashed).not.toBe(rawKey);
    expect(hashed).toMatch(/^[a-f0-9]{64}$/);
    expect(hashApiKey(rawKey)).toBe(hashed);
    expect(verifyApiKeyHash(rawKey, hashed)).toBe(true);
    expect(verifyApiKeyHash('wrong-key', hashed)).toBe(false);
    expect(verifyApiKeyHash(rawKey, 'not-valid-hex')).toBe(false);
  });
});

describe('Neon test branch URL guardrails', () => {
  const mainPooled =
    'postgresql://user:pass@ep-main-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
  const mainDirect =
    'postgresql://user:pass@ep-main-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
  const testPooled =
    'postgresql://user:pass@ep-test-456-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';

  it('rejects missing, localhost, non-SSL, and main-branch URLs', () => {
    expect(() => assertSeparateTestDatabaseUrl(undefined, mainPooled, mainDirect)).toThrow(
      /TEST_DATABASE_URL is not configured/,
    );
    expect(() =>
      assertSeparateTestDatabaseUrl('postgresql://postgres:pw@localhost:5432/db?sslmode=require'),
    ).toThrow(/never localhost/);
    expect(() =>
      assertSeparateTestDatabaseUrl(
        'postgresql://user:pass@ep-test-456-pooler.ap-southeast-1.aws.neon.tech/neondb',
      ),
    ).toThrow(/TLS/);
    expect(() => assertSeparateTestDatabaseUrl(mainPooled, mainPooled, mainDirect)).toThrow(
      /same Neon branch/,
    );
    expect(() => assertSeparateTestDatabaseUrl(mainDirect, mainPooled, mainDirect)).toThrow(
      /same Neon branch/,
    );
  });

  it('accepts a separate Neon test branch URL with TLS', () => {
    expect(assertSeparateTestDatabaseUrl(testPooled, mainPooled, mainDirect)).toBe(testPooled);
  });

  it('derives an unpooled direct URL with Neon cold-start timeout from a pooled URL', () => {
    const pooled =
      'postgresql://user:pass@ep-test-456-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&pgbouncer=true';
    expect(deriveDirectUrl(pooled)).toBe(
      'postgresql://user:pass@ep-test-456.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&connect_timeout=30',
    );
  });

  it('appends pgbouncer=true to Neon -pooler URLs and sets cold-start timeouts', () => {
    const rawPooler =
      'postgresql://user:pass@ep-test-456-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
    const rawDirect =
      'postgresql://user:pass@ep-test-456.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';

    expect(withNeonPoolerParams(rawPooler)).toBe(
      `${rawPooler}&pgbouncer=true&connect_timeout=30&pool_timeout=30`,
    );
    expect(withNeonPoolerParams(rawDirect)).toBe(`${rawDirect}&connect_timeout=30&pool_timeout=30`);
  });
});

describe('Neon PostgreSQL + Prisma multi-hotel schema and seed (test branch)', () => {
  const sunriseKey = 'test-sunrise-isolation-key';
  const himalayanKey = 'test-himalayan-isolation-key';
  let prisma: ReturnType<typeof createPrismaClient> | undefined;

  beforeAll(async () => {
    loadDotEnvFiles();
    const testDatabaseUrl = assertSeparateTestDatabaseUrl(
      process.env.TEST_DATABASE_URL,
      process.env.DATABASE_URL,
      process.env.DIRECT_URL,
    );

    prisma = createPrismaClient(testDatabaseUrl);
    await wakePrismaClient(prisma);

    await seedSampleHotels(prisma, {
      sunriseApiKey: sunriseKey,
      himalayanApiKey: himalayanKey,
      inventoryDays: 7,
    });
    // Run a second time to verify seed idempotency.
    await seedSampleHotels(prisma, {
      sunriseApiKey: sunriseKey,
      himalayanApiKey: himalayanKey,
      inventoryDays: 7,
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  function requirePrisma(): ReturnType<typeof createPrismaClient> {
    if (!prisma) {
      throw new Error('Prisma client was not initialized for the Neon test branch');
    }
    return prisma;
  }

  it('seeds two clearly labelled sample hotels with separate hashed API keys', async () => {
    const db = requirePrisma();
    const hotels = await db.hotel.findMany({
      where: {
        slug: { in: ['sunrise-resort-sample', 'himalayan-pine-lodge-sample'] },
      },
      orderBy: { slug: 'asc' },
    });

    expect(hotels).toHaveLength(2);
    for (const hotel of hotels) {
      expect(hotel.name).toContain('(Sample)');
      expect(hotel.apiKeyHash).not.toBe(sunriseKey);
      expect(hotel.apiKeyHash).not.toBe(himalayanKey);
      expect(hotel.apiKeyHash).toMatch(/^[a-f0-9]{64}$/);
    }

    const sunriseByHash = await db.hotel.findUnique({
      where: { apiKeyHash: hashApiKey(sunriseKey) },
    });
    const himalayanByHash = await db.hotel.findUnique({
      where: { apiKeyHash: hashApiKey(himalayanKey) },
    });

    expect(sunriseByHash?.slug).toBe('sunrise-resort-sample');
    expect(himalayanByHash?.slug).toBe('himalayan-pine-lodge-sample');
  });

  it('stores all money in integer paise and maintains date-wise room inventory', async () => {
    const db = requirePrisma();
    const sunrise = await db.hotel.findUniqueOrThrow({
      where: { slug: 'sunrise-resort-sample' },
      include: {
        roomTypes: true,
        dailyInventory: true,
        quotes: true,
        bookings: true,
      },
    });

    const deluxe = sunrise.roomTypes.find((r) => r.code === 'deluxe');
    expect(deluxe).toBeDefined();
    expect(deluxe?.baseRatePaise).toBe(280000);
    expect(deluxe?.floorRatePaise).toBe(250000);
    expect(deluxe?.bargainStepPaise).toBe(15000);

    for (const room of sunrise.roomTypes) {
      expect(Number.isInteger(room.baseRatePaise)).toBe(true);
      expect(Number.isInteger(room.floorRatePaise)).toBe(true);
      expect(Number.isInteger(room.bargainStepPaise)).toBe(true);
    }

    expect(sunrise.dailyInventory.length).toBeGreaterThanOrEqual(14);
    for (const inv of sunrise.dailyInventory) {
      expect(inv.hotelId).toBe(sunrise.id);
      expect(Number.isInteger(inv.ratePaise)).toBe(true);
      expect(Number.isInteger(inv.floorRatePaise)).toBe(true);
      expect(Number.isInteger(inv.stepPaise)).toBe(true);
    }

    for (const quote of sunrise.quotes) {
      expect(Number.isInteger(quote.quotedRatePaise)).toBe(true);
      expect(Number.isInteger(quote.totalBeforeTaxPaise)).toBe(true);
      expect(Number.isInteger(quote.taxPaise)).toBe(true);
      expect(Number.isInteger(quote.totalAmountPaise)).toBe(true);
    }

    for (const booking of sunrise.bookings) {
      expect(Number.isInteger(booking.ratePerNightPaise)).toBe(true);
      expect(Number.isInteger(booking.totalBeforeTaxPaise)).toBe(true);
      expect(Number.isInteger(booking.taxPaise)).toBe(true);
      expect(Number.isInteger(booking.totalAmountPaise)).toBe(true);
    }
  });

  it('keeps tax settings unconfigured by default and independently configurable per hotel', async () => {
    const db = requirePrisma();
    const sunrise = await db.hotel.findUniqueOrThrow({
      where: { slug: 'sunrise-resort-sample' },
    });
    const himalayan = await db.hotel.findUniqueOrThrow({
      where: { slug: 'himalayan-pine-lodge-sample' },
    });

    expect(sunrise.taxEnabled).toBe(false);
    expect(sunrise.taxLabel).toBeNull();
    expect(sunrise.taxRateBps).toBeNull();
    expect(sunrise.bookingHoldMinutes).toBe(30);
    expect(himalayan.taxEnabled).toBe(false);
    expect(himalayan.taxRateBps).toBeNull();
    expect(himalayan.bookingHoldMinutes).toBe(45);

    try {
      const updated = await db.hotel.update({
        where: { id: sunrise.id },
        data: {
          taxEnabled: true,
          taxLabel: 'Hotel Configured Tax',
          taxRateBps: 1200,
          taxInclusive: false,
        },
      });
      expect(updated.taxEnabled).toBe(true);
      expect(updated.taxLabel).toBe('Hotel Configured Tax');
      expect(updated.taxRateBps).toBe(1200);

      const himalayanAfter = await db.hotel.findUniqueOrThrow({
        where: { id: himalayan.id },
      });
      expect(himalayanAfter.taxEnabled).toBe(false);
      expect(himalayanAfter.taxRateBps).toBeNull();
    } finally {
      await db.hotel.update({
        where: { id: sunrise.id },
        data: {
          taxEnabled: false,
          taxLabel: null,
          taxRateBps: null,
          taxInclusive: false,
        },
      });
    }
  });

  it('isolates guests, rooms, inventory, quotes, bookings, and handoffs strictly per hotel', async () => {
    const db = requirePrisma();
    const sunrise = await db.hotel.findUniqueOrThrow({
      where: { slug: 'sunrise-resort-sample' },
    });
    const himalayan = await db.hotel.findUniqueOrThrow({
      where: { slug: 'himalayan-pine-lodge-sample' },
    });

    const [sunriseRooms, himalayanRooms, sunriseFaqs, himalayanFaqs] = await Promise.all([
      db.roomType.findMany({ where: { hotelId: sunrise.id } }),
      db.roomType.findMany({ where: { hotelId: himalayan.id } }),
      db.hotelFaq.findMany({ where: { hotelId: sunrise.id } }),
      db.hotelFaq.findMany({ where: { hotelId: himalayan.id } }),
    ]);

    expect(sunriseRooms.map((r) => r.code).sort()).toEqual(['deluxe', 'suite']);
    expect(himalayanRooms.map((r) => r.code).sort()).toEqual(['cottage', 'standard']);
    expect(sunriseFaqs.length).toBeGreaterThanOrEqual(2);
    expect(himalayanFaqs.length).toBeGreaterThanOrEqual(2);
    expect(sunriseFaqs.every((f) => f.hotelId === sunrise.id)).toBe(true);
    expect(himalayanFaqs.every((f) => f.hotelId === himalayan.id)).toBe(true);

    const [sunriseGuests, himalayanGuests] = await Promise.all([
      db.guest.findMany({ where: { hotelId: sunrise.id } }),
      db.guest.findMany({ where: { hotelId: himalayan.id } }),
    ]);
    expect(sunriseGuests.every((g) => g.hotelId === sunrise.id)).toBe(true);
    expect(himalayanGuests.every((g) => g.hotelId === himalayan.id)).toBe(true);
    expect(sunriseGuests.map((g) => g.phone)).not.toContain('9123456780');
    expect(himalayanGuests.map((g) => g.phone)).not.toContain('9876543210');

    const [sunriseBookings, himalayanBookings, sunriseHandoffs, himalayanHandoffs] =
      await Promise.all([
        db.booking.findMany({ where: { hotelId: sunrise.id } }),
        db.booking.findMany({ where: { hotelId: himalayan.id } }),
        db.handoff.findMany({ where: { hotelId: sunrise.id } }),
        db.handoff.findMany({ where: { hotelId: himalayan.id } }),
      ]);

    expect(sunriseBookings.every((b) => b.hotelId === sunrise.id)).toBe(true);
    expect(himalayanBookings.every((b) => b.hotelId === himalayan.id)).toBe(true);
    expect(sunriseBookings.map((b) => b.bookingRef)).toContain('SUN-BK-SAMPLE-01');
    expect(sunriseBookings.map((b) => b.bookingRef)).not.toContain('HPL-BK-SAMPLE-01');
    expect(himalayanBookings.map((b) => b.bookingRef)).toContain('HPL-BK-SAMPLE-01');
    expect(himalayanBookings.map((b) => b.bookingRef)).not.toContain('SUN-BK-SAMPLE-01');

    expect(sunriseHandoffs.length).toBeGreaterThanOrEqual(1);
    expect(himalayanHandoffs.length).toBeGreaterThanOrEqual(1);
    expect(sunriseHandoffs.every((h) => h.hotelId === sunrise.id)).toBe(true);
    expect(himalayanHandoffs.every((h) => h.hotelId === himalayan.id)).toBe(true);
  });
});
