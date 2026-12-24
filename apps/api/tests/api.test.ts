import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadDotEnvFiles, loadEnv } from '../src/config/env';
import { hashApiKey } from '../src/lib/apiKey';
import {
  formatUtcDateIso,
  getTodayIsoInTimeZone,
  parseIsoDateToUtc,
  validateCheckInAndStay,
} from '../src/lib/dates';
import { createLogger } from '../src/lib/logger';
import { calculateStayTotals, paiseToRupees } from '../src/lib/money';
import { maskPhone, normalizeIndianPhone } from '../src/lib/phone';
import { assertSeparateTestDatabaseUrl, createPrismaClient } from '../src/lib/prisma';

describe('Unit helpers: dates, money/tax, phone, and env', () => {
  it('validates real calendar dates and IST boundaries without allowing past dates', () => {
    // 2026-12-23T19:00:00Z is 2026-12-24 00:30:00 IST.
    const fixedNow = new Date('2026-12-23T19:00:00.000Z');
    expect(getTodayIsoInTimeZone('Asia/Kolkata', fixedNow)).toBe('2026-12-24');

    expect(parseIsoDateToUtc('2026-02-29')).toBeNull();
    expect(parseIsoDateToUtc('2026-02-31')).toBeNull();
    expect(parseIsoDateToUtc('2026-13-01')).toBeNull();
    expect(parseIsoDateToUtc('2028-02-29')).not.toBeNull();

    const pastInIst = validateCheckInAndStay('2026-12-23', 1, 'Asia/Kolkata', fixedNow);
    expect(pastInIst).toEqual({ valid: false, error: 'Check-in date cannot be in the past' });

    const todayInIst = validateCheckInAndStay('2026-12-24', 2, 'Asia/Kolkata', fixedNow);
    expect(todayInIst.valid).toBe(true);
    if (todayInIst.valid) {
      expect(todayInIst.stayDates.map(formatUtcDateIso)).toEqual(['2026-12-24', '2026-12-25']);
      expect(formatUtcDateIso(todayInIst.checkOutDate)).toBe('2026-12-26');
    }

    const tooFar = validateCheckInAndStay('2028-01-10', 1, 'Asia/Kolkata', fixedNow);
    expect(tooFar.valid).toBe(false);
  });

  it('calculates stay totals in integer paise using only hotel-configured tax settings', () => {
    const noTax = calculateStayTotals(280000, 2, 1, {
      taxEnabled: false,
      taxLabel: null,
      taxRateBps: null,
      taxInclusive: false,
    });
    expect(noTax).toEqual({
      totalBeforeTaxPaise: 560000,
      taxPaise: 0,
      totalAmountPaise: 560000,
      taxConfigured: false,
      taxLabel: null,
      taxInclusive: false,
    });

    const exclusiveTax = calculateStayTotals(280000, 2, 1, {
      taxEnabled: true,
      taxLabel: 'Hotel Tax',
      taxRateBps: 1200,
      taxInclusive: false,
    });
    expect(exclusiveTax).toEqual({
      totalBeforeTaxPaise: 560000,
      taxPaise: 67200,
      totalAmountPaise: 627200,
      taxConfigured: true,
      taxLabel: 'Hotel Tax',
      taxInclusive: false,
    });
    expect(paiseToRupees(exclusiveTax.totalAmountPaise)).toBe(6272);

    const inclusiveTax = calculateStayTotals(280000, 1, 1, {
      taxEnabled: true,
      taxLabel: 'Configured Tax',
      taxRateBps: 1200,
      taxInclusive: true,
    });
    expect(inclusiveTax.totalBeforeTaxPaise + inclusiveTax.taxPaise).toBe(280000);
    expect(inclusiveTax.totalAmountPaise).toBe(280000);
    expect(inclusiveTax.taxConfigured).toBe(true);
  });

  it('normalizes and masks Indian mobile numbers strictly', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('9876543210');
    expect(normalizeIndianPhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizeIndianPhone('09876543210')).toBe('9876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('9876543210');

    expect(normalizeIndianPhone('1234567890')).toBeNull();
    expect(normalizeIndianPhone('0000000000')).toBeNull();
    expect(normalizeIndianPhone('98765')).toBeNull();

    expect(maskPhone('9876543210')).toBe('******3210');
  });

  it('validates DATABASE_URL at startup without requiring legacy API_KEY or disk path', () => {
    expect(() => loadEnv({ PORT: '3000' })).toThrow(/DATABASE_URL/);

    const config = loadEnv({
      DATABASE_URL: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb',
    });
    expect(config).toEqual({
      port: 3000,
      nodeEnv: 'development',
      databaseUrl: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb',
    });
  });
});

describe('Step 4 HTTP API on Neon test branch', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  const hotelAKey = `step4-hotel-a-${runSuffix}`;
  const hotelBKey = `step4-hotel-b-${runSuffix}`;
  const fixedNow = new Date('2026-12-23T12:00:00.000Z');
  let clockNow = fixedNow;

  let prisma: ReturnType<typeof createPrismaClient> | undefined;
  let app: ReturnType<typeof createApp> | undefined;
  let hotelAId = '';
  let hotelBId = '';
  let hotelADeluxeId = '';

  beforeAll(async () => {
    loadDotEnvFiles();
    const testDatabaseUrl = assertSeparateTestDatabaseUrl(
      process.env.TEST_DATABASE_URL,
      process.env.DATABASE_URL,
      process.env.DIRECT_URL,
    );

    prisma = createPrismaClient(testDatabaseUrl);
    await prisma.$connect();

    const hotelA = await prisma.hotel.create({
      data: {
        slug: `step4-sunrise-${runSuffix}`,
        name: 'Step 4 Test Hotel A',
        city: 'Udaipur',
        timezone: 'Asia/Kolkata',
        checkInTime: '14:00',
        checkOutTime: '11:00',
        apiKeyHash: hashApiKey(hotelAKey),
        taxEnabled: false,
      },
    });
    hotelAId = hotelA.id;

    const hotelB = await prisma.hotel.create({
      data: {
        slug: `step4-pine-${runSuffix}`,
        name: 'Step 4 Test Hotel B',
        city: 'Manali',
        timezone: 'Asia/Kolkata',
        checkInTime: '13:00',
        checkOutTime: '10:00',
        apiKeyHash: hashApiKey(hotelBKey),
        taxEnabled: true,
        taxLabel: 'Hotel Tax',
        taxRateBps: 1200,
        taxInclusive: false,
      },
    });
    hotelBId = hotelB.id;

    const deluxe = await prisma.roomType.create({
      data: {
        hotelId: hotelA.id,
        code: 'deluxe',
        name: 'Deluxe Room',
        baseRatePaise: 280000,
        floorRatePaise: 250000,
        bargainStepPaise: 15000,
        totalRooms: 4,
        maxGuests: 2,
      },
    });
    hotelADeluxeId = deluxe.id;

    await prisma.roomType.create({
      data: {
        hotelId: hotelA.id,
        code: 'suite',
        name: 'Suite',
        baseRatePaise: 450000,
        floorRatePaise: 400000,
        bargainStepPaise: 25000,
        totalRooms: 2,
        maxGuests: 4,
      },
    });

    await prisma.roomType.create({
      data: {
        hotelId: hotelB.id,
        code: 'cottage',
        name: 'Pine Cottage',
        baseRatePaise: 500000,
        floorRatePaise: 450000,
        bargainStepPaise: 25000,
        totalRooms: 3,
        maxGuests: 4,
      },
    });

    // Peak override on 2026-12-28 (rate 3400, floor 3000) and closed inventory on 2026-12-31.
    await prisma.roomDailyInventory.createMany({
      data: [
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2026-12-28T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 0,
          ratePaise: 340000,
          floorRatePaise: 300000,
          stepPaise: 20000,
          isClosed: false,
        },
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2026-12-31T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 0,
          ratePaise: 280000,
          floorRatePaise: 250000,
          stepPaise: 15000,
          isClosed: true,
        },
        // Single remaining room on 2027-01-15 for concurrency race test.
        {
          hotelId: hotelA.id,
          roomTypeId: deluxe.id,
          date: new Date('2027-01-15T00:00:00.000Z'),
          totalRooms: 4,
          bookedRooms: 3,
          ratePaise: 280000,
          floorRatePaise: 250000,
          stepPaise: 15000,
          isClosed: false,
        },
      ],
    });

    app = createApp({
      prisma,
      logger: createLogger(true),
      now: () => clockNow,
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.hotel.deleteMany({
        where: { id: { in: [hotelAId, hotelBId].filter((id) => id.length > 0) } },
      });
      await prisma.$disconnect();
    }
  });

  function requireApp() {
    if (!app || !prisma) {
      throw new Error('Test app was not initialized');
    }
    return { app, prisma };
  }

  describe('Health, auth, routing, and tenant isolation', () => {
    it('serves GET /health without auth and rejects missing/wrong API keys', async () => {
      const { app: testApp } = requireApp();

      const health = await request(testApp).get('/health');
      expect(health.status).toBe(200);
      expect(health.body).toEqual({ ok: true });

      const missing = await request(testApp).post('/quote').send({});
      expect(missing.status).toBe(401);
      expect(missing.body).toEqual({ error: 'unauthorised' });

      const wrong = await request(testApp).post('/quote').set('x-api-key', 'bad-key').send({});
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual({ error: 'unauthorised' });
    });

    it('isolates rooms and quotes strictly per hotel', async () => {
      const { app: testApp } = requireApp();

      const wrongRoom = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'cottage', date: '2026-12-26', nights: 1, guests: 2 });
      expect(wrongRoom.status).toBe(200);
      expect(wrongRoom.body).toEqual({ error: 'Room type must be one of: deluxe, suite' });

      const quoteA = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-26', nights: 1, guests: 2 });
      expect(quoteA.status).toBe(200);
      const { quote_id: quoteAId } = quoteA.body as { quote_id: string };

      // Hotel B cannot bargain or book Hotel A's quote.
      const crossBargain = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id: quoteAId });
      expect(crossBargain.status).toBe(200);
      expect(crossBargain.body).toEqual({ error: 'Get a quote first' });

      const crossBook = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelBKey)
        .send({ quote_id: quoteAId, name: 'Cross Tenant', phone: '9876543210' });
      expect(crossBook.status).toBe(200);
      expect(crossBook.body).toEqual({
        error: 'Need valid quote_id, name and 10 digit Indian phone',
      });
    });

    it('handles unknown routes, malformed JSON, and oversized payloads', async () => {
      const { app: testApp } = requireApp();

      const notFound = await request(testApp).post('/nope').set('x-api-key', hotelAKey).send({});
      expect(notFound.status).toBe(404);

      const badJson = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .set('Content-Type', 'application/json')
        .send('{invalid');
      expect(badJson.status).toBe(400);

      const arrayBody = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .set('Content-Type', 'application/json')
        .send('[]');
      expect(arrayBody.status).toBe(400);

      const tooLarge = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({ details: 'x'.repeat(12_000) });
      expect(tooLarge.status).toBe(413);
    });
  });

  describe('Quotes, date validation, date-wise inventory, group handoffs, and hotel tax', () => {
    it('rejects impossible calendar dates, past dates, and invalid numbers', async () => {
      const { app: testApp } = requireApp();

      const feb31 = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-02-31', nights: 1, guests: 1 });
      expect(feb31.body).toEqual({ error: 'Invalid calendar date; use YYYY-MM-DD' });

      const past = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-20', nights: 1, guests: 1 });
      expect(past.body).toEqual({ error: 'Check-in date cannot be in the past' });

      const boolNights = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-25', nights: true, guests: 1 });
      expect(boolNights.body).toEqual({
        error: 'Need valid date (YYYY-MM-DD), nights (1-30), guests and rooms',
      });
    });

    it('uses date-wise rates and respects closed inventory dates', async () => {
      const { app: testApp } = requireApp();

      // 2026-12-28 has peak rate 3400, 2026-12-29 uses base rate 2800 -> average 3100/night.
      const peakQuote = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-28', nights: 2, guests: 2, rooms: 1 });
      expect(peakQuote.status).toBe(200);
      expect(peakQuote.body).toMatchObject({
        available: true,
        rate_per_night: 3100,
        subtotal: 6200,
        tax_configured: false,
        tax_amount: 0,
        total_amount: 6200,
      });
      expect(peakQuote.body).not.toHaveProperty('floor');
      expect(peakQuote.body).not.toHaveProperty('floorRatePaise');

      // Span including closed date 2026-12-31 must report unavailable.
      const closedSpan = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-30', nights: 2, guests: 2, rooms: 1 });
      expect(closedSpan.status).toBe(200);
      expect(closedSpan.body).toMatchObject({ available: false });
    });

    it('requires name and phone for >5 rooms and saves a group_booking handoff in Postgres', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const missingContact = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2026-12-26', nights: 2, guests: 12, rooms: 6 });
      expect(missingContact.status).toBe(200);
      expect(missingContact.body).toMatchObject({
        handoff: true,
        needs_contact: true,
        saved: false,
      });

      const withContact = await request(testApp).post('/quote').set('x-api-key', hotelAKey).send({
        room: 'deluxe',
        date: '2026-12-26',
        nights: 2,
        guests: 12,
        rooms: 6,
        name: 'Rohan Mehta',
        phone: '+91 98765 01234',
      });
      expect(withContact.status).toBe(200);
      expect(withContact.body).toMatchObject({
        handoff: true,
        saved: true,
      });
      expect((withContact.body as { say: string }).say).toContain('NOT confirmed');

      const handoffId = (withContact.body as { handoff_id: string }).handoff_id;
      const savedHandoff = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
      expect(savedHandoff.hotelId).toBe(hotelAId);
      expect(savedHandoff.category).toBe('group_booking');
      expect(savedHandoff.priority).toBe('HIGH');
      expect(savedHandoff.callerPhone).toBe('9876501234');
    });

    it('applies hotel-configured tax on quotes and updates totals during bargaining', async () => {
      const { app: testApp } = requireApp();

      // Hotel B: cottage base 5000, floor 4500, step 250, taxRateBps 1200 (12% exclusive).
      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelBKey)
        .send({ room: 'cottage', date: '2026-12-26', nights: 2, guests: 2, rooms: 1 });
      expect(quoteRes.body).toMatchObject({
        available: true,
        rate_per_night: 5000,
        subtotal: 10000,
        tax_configured: true,
        tax_label: 'Hotel Tax',
        tax_amount: 1200,
        total_amount: 11200,
      });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const bargain1 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain1.body).toMatchObject({
        rate_per_night: 4750,
        subtotal: 9500,
        tax_amount: 1140,
        total_amount: 10640,
        final: false,
      });

      const bargain2 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain2.body).toMatchObject({
        rate_per_night: 4500,
        subtotal: 9000,
        tax_amount: 1080,
        total_amount: 10080,
        final: true,
      });

      // Floor protection: never drops below 4500.
      const bargain3 = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelBKey)
        .send({ quote_id });
      expect(bargain3.body).toMatchObject({
        rate_per_night: 4500,
        final: true,
      });
      expect(bargain3.body).not.toHaveProperty('floor');
    });

    it('rejects expired quotes on bargain and booking', async () => {
      const { app: testApp } = requireApp();

      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'suite', date: '2027-01-05', nights: 1, guests: 2 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      try {
        // Advance virtual clock by 31 minutes past the 30-minute quote TTL.
        clockNow = new Date(fixedNow.getTime() + 31 * 60 * 1000);

        const expiredBargain = await request(testApp)
          .post('/bargain')
          .set('x-api-key', hotelAKey)
          .send({ quote_id });
        expect(expiredBargain.body).toEqual({
          error: 'Quote has expired; please get a new quote',
        });

        const expiredBooking = await request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id, name: 'Late Caller', phone: '9876543211' });
        expect(expiredBooking.body).toEqual({
          error: 'Quote has expired; please get a new quote',
        });
      } finally {
        clockNow = fixedNow;
      }
    });
  });

  describe('Bookings: persistence, no duplicates, no overbooking, and DB handoffs', () => {
    it('creates a booking request in Postgres without disk files, blocks duplicates, and blocks post-booking bargain', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const quoteRes = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-01-10', nights: 2, guests: 2, rooms: 1 });
      const { quote_id } = quoteRes.body as { quote_id: string };

      const book1 = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id, name: 'Kavita Rao', phone: '+91 98111 22334' });
      expect(book1.status).toBe(200);
      expect(book1.body).toMatchObject({
        saved: true,
        status: 'REQUESTED',
        room: 'deluxe',
        check_in_date: '2027-01-10',
        check_out_date: '2027-01-12',
        rate_per_night: 2800,
        total_amount: 5600,
      });
      const bookingRef = (book1.body as { booking_ref: string }).booking_ref;
      expect(bookingRef).toMatch(/^BK-[A-F0-9]{8}$/);
      expect((book1.body as { say: string }).say).toContain('NOT confirmed');
      expect((book1.body as { say: string }).say.toLowerCase()).not.toMatch(/(?<!not )confirmed/);

      // Ensure no requests.jsonl file was created on disk.
      expect(fs.existsSync(path.resolve(process.cwd(), 'requests.jsonl'))).toBe(false);
      expect(fs.existsSync(path.resolve(process.cwd(), '../../requests.jsonl'))).toBe(false);

      // Post-booking bargain on the used quote must fail.
      const bargainAfterBook = await request(testApp)
        .post('/bargain')
        .set('x-api-key', hotelAKey)
        .send({ quote_id });
      expect(bargainAfterBook.body).toEqual({
        error: 'Quote has already been used for a booking request',
      });

      // Duplicate #1: retrying the same quote_id must not create a second booking or double-book inventory.
      const duplicateQuoteBook = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id, name: 'Kavita Rao', phone: '9811122334' });
      expect(duplicateQuoteBook.body).toMatchObject({
        duplicate: true,
        saved: false,
        booking_ref: bookingRef,
      });

      // Duplicate #2: a new quote for the same guest and overlapping dates must be rejected as duplicate.
      const quote2Res = await request(testApp)
        .post('/quote')
        .set('x-api-key', hotelAKey)
        .send({ room: 'deluxe', date: '2027-01-11', nights: 1, guests: 2, rooms: 1 });
      const { quote_id: quote2Id } = quote2Res.body as { quote_id: string };

      const duplicateStayBook = await request(testApp)
        .post('/booking')
        .set('x-api-key', hotelAKey)
        .send({ quote_id: quote2Id, name: 'Kavita Rao', phone: '9811122334' });
      expect(duplicateStayBook.body).toMatchObject({
        duplicate: true,
        saved: false,
        booking_ref: bookingRef,
      });

      // Inventory on 2027-01-10 and 2027-01-11 must have bookedRooms === 1 (not 2 or 3).
      const invRows = await db.roomDailyInventory.findMany({
        where: {
          hotelId: hotelAId,
          roomTypeId: hotelADeluxeId,
          date: {
            in: [new Date('2027-01-10T00:00:00.000Z'), new Date('2027-01-11T00:00:00.000Z')],
          },
        },
      });
      expect(invRows).toHaveLength(2);
      for (const row of invRows) {
        expect(row.bookedRooms).toBe(1);
      }
    });

    it('prevents overbooking when two callers concurrently book the last remaining room', async () => {
      const { app: testApp, prisma: db } = requireApp();

      // 2027-01-15 has totalRooms=4 and bookedRooms=3 (only 1 room left).
      const [q1, q2] = await Promise.all([
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-01-15', nights: 1, guests: 2, rooms: 1 }),
        request(testApp)
          .post('/quote')
          .set('x-api-key', hotelAKey)
          .send({ room: 'deluxe', date: '2027-01-15', nights: 1, guests: 2, rooms: 1 }),
      ]);

      const quoteId1 = (q1.body as { quote_id: string }).quote_id;
      const quoteId2 = (q2.body as { quote_id: string }).quote_id;

      const [res1, res2] = await Promise.all([
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id: quoteId1, name: 'Caller One', phone: '9822000001' }),
        request(testApp)
          .post('/booking')
          .set('x-api-key', hotelAKey)
          .send({ quote_id: quoteId2, name: 'Caller Two', phone: '9822000002' }),
      ]);

      const results = [
        res1.body as { saved?: boolean; available?: boolean },
        res2.body as { saved?: boolean; available?: boolean },
      ];
      const successes = results.filter((r) => r.saved === true);
      const unavailable = results.filter((r) => r.available === false);

      expect(successes).toHaveLength(1);
      expect(unavailable).toHaveLength(1);

      const inv = await db.roomDailyInventory.findUniqueOrThrow({
        where: {
          roomTypeId_date: {
            roomTypeId: hotelADeluxeId,
            date: new Date('2027-01-15T00:00:00.000Z'),
          },
        },
      });
      expect(inv.bookedRooms).toBe(4);
      expect(inv.bookedRooms).toBeLessThanOrEqual(inv.totalRooms);
    });

    it('persists handoffs in Postgres with emergency 112 instructions and priority levels', async () => {
      const { app: testApp, prisma: db } = requireApp();

      const emergencyRes = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({
          category: 'emergency',
          details: 'Guest fainted near pool',
          name: 'Vikram',
          phone: '9833001122',
          room_no: '104',
        });
      expect(emergencyRes.status).toBe(200);
      expect(emergencyRes.body).toMatchObject({
        saved: true,
        category: 'emergency',
        priority: 'URGENT',
      });
      expect((emergencyRes.body as { say: string }).say).toContain('112');

      const handoffId = (emergencyRes.body as { handoff_id: string }).handoff_id;
      const saved = await db.handoff.findUniqueOrThrow({ where: { id: handoffId } });
      expect(saved.hotelId).toBe(hotelAId);
      expect(saved.priority).toBe('URGENT');
      expect(saved.roomNumber).toBe('104');

      const badDetails = await request(testApp)
        .post('/handoff')
        .set('x-api-key', hotelAKey)
        .send({ category: 'taxi', details: '   ' });
      expect(badDetails.status).toBe(200);
      expect(badDetails.body).toEqual({ error: 'Need details' });
    });
  });
});
