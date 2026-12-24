import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { hashApiKey } from '../src/lib/apiKey';

export interface SampleHotelSeedInput {
  sunriseApiKey?: string;
  himalayanApiKey?: string;
  baseDate?: Date;
  inventoryDays?: number;
}

interface HotelSpec {
  slug: string;
  name: string;
  city: string;
  checkInTime: string;
  checkOutTime: string;
  alertEmail: string;
  bookingHoldMinutes: number;
  rawApiKey: string;
  rooms: Array<{
    code: string;
    name: string;
    baseRatePaise: number;
    floorRatePaise: number;
    bargainStepPaise: number;
    totalRooms: number;
    maxGuests: number;
  }>;
  sampleGuest: {
    name: string;
    phone: string;
  };
  sampleBooking: {
    roomCode: string;
    quoteCode: string;
    bookingRef: string;
    nights: number;
    guestsCount: number;
    roomsCount: number;
  };
  sampleHandoff: {
    category: string;
    details: string;
  };
  faqs: Array<{
    topic: string;
    keywords: string[];
    question: string;
    answer: string;
  }>;
}

export interface SeedResult {
  hotels: Array<{
    id: string;
    slug: string;
    name: string;
  }>;
}

function toUtcDateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function resolveApiKey(explicitKey: string | undefined, envVarName: string): string {
  const candidate = explicitKey ?? process.env[envVarName];
  if (candidate && !candidate.startsWith('replace-with-')) {
    return candidate;
  }
  return crypto.randomBytes(24).toString('hex');
}

function buildHotelSpecs(options: SampleHotelSeedInput): HotelSpec[] {
  return [
    {
      slug: 'sunrise-resort-sample',
      name: 'Sunrise Resort (Sample)',
      city: 'Udaipur',
      checkInTime: '14:00',
      checkOutTime: '11:00',
      alertEmail: 'frontdesk-sample@sunriseresort.invalid',
      bookingHoldMinutes: 30,
      rawApiKey: resolveApiKey(options.sunriseApiKey, 'SEED_SUNRISE_API_KEY'),
      rooms: [
        {
          code: 'deluxe',
          name: 'Deluxe Room',
          baseRatePaise: 280000,
          floorRatePaise: 250000,
          bargainStepPaise: 15000,
          totalRooms: 8,
          maxGuests: 2,
        },
        {
          code: 'suite',
          name: 'Suite',
          baseRatePaise: 450000,
          floorRatePaise: 400000,
          bargainStepPaise: 25000,
          totalRooms: 3,
          maxGuests: 4,
        },
      ],
      sampleGuest: {
        name: 'Aarav Sharma (Sample)',
        phone: '9876543210',
      },
      sampleBooking: {
        roomCode: 'deluxe',
        quoteCode: 'SUN-Q-SAMPLE-01',
        bookingRef: 'SUN-BK-SAMPLE-01',
        nights: 2,
        guestsCount: 2,
        roomsCount: 1,
      },
      sampleHandoff: {
        category: 'housekeeping',
        details: 'Extra pillows requested (sample)',
      },
      faqs: [
        {
          topic: 'breakfast',
          keywords: ['breakfast', 'nashta', 'morning meal', 'buffet'],
          question: 'What are the breakfast timings and is breakfast included?',
          answer:
            'Breakfast at Sunrise Resort (Sample) is 8:00 AM to 10:30 AM and is included with rooms.',
        },
        {
          topic: 'restaurant',
          keywords: ['restaurant', 'dining', 'dinner', 'lunch', 'food', 'khana'],
          question: 'What are the restaurant timings?',
          answer: 'The Sunrise Resort (Sample) restaurant is open daily from 8:00 AM to 10:30 PM.',
        },
        {
          topic: 'parking_wifi',
          keywords: ['parking', 'wifi', 'wi-fi', 'internet', 'car'],
          question: 'Do you have parking and Wi-Fi?',
          answer:
            'Free parking and complimentary Wi-Fi are available for all guests at Sunrise Resort (Sample).',
        },
      ],
    },
    {
      slug: 'himalayan-pine-lodge-sample',
      name: 'Himalayan Pine Lodge (Sample)',
      city: 'Manali',
      checkInTime: '13:00',
      checkOutTime: '10:00',
      alertEmail: 'desk-sample@himalayanpinelodge.invalid',
      bookingHoldMinutes: 45,
      rawApiKey: resolveApiKey(options.himalayanApiKey, 'SEED_HIMALAYAN_API_KEY'),
      rooms: [
        {
          code: 'standard',
          name: 'Standard Room',
          baseRatePaise: 220000,
          floorRatePaise: 190000,
          bargainStepPaise: 10000,
          totalRooms: 6,
          maxGuests: 2,
        },
        {
          code: 'cottage',
          name: 'Pine Cottage',
          baseRatePaise: 520000,
          floorRatePaise: 460000,
          bargainStepPaise: 30000,
          totalRooms: 4,
          maxGuests: 4,
        },
      ],
      sampleGuest: {
        name: 'Meera Nair (Sample)',
        phone: '9123456780',
      },
      sampleBooking: {
        roomCode: 'cottage',
        quoteCode: 'HPL-Q-SAMPLE-01',
        bookingRef: 'HPL-BK-SAMPLE-01',
        nights: 2,
        guestsCount: 3,
        roomsCount: 1,
      },
      sampleHandoff: {
        category: 'taxi',
        details: 'Airport pickup request (sample)',
      },
      faqs: [
        {
          topic: 'breakfast',
          keywords: ['breakfast', 'nashta', 'morning meal'],
          question: 'What are the breakfast timings?',
          answer: 'Breakfast at Himalayan Pine Lodge (Sample) is served 7:30 AM to 10:00 AM.',
        },
        {
          topic: 'heating_wifi',
          keywords: ['heater', 'heating', 'wifi', 'wi-fi', 'parking'],
          question: 'Is room heating, Wi-Fi, or parking available?',
          answer:
            'Complimentary Wi-Fi, on-site parking, and room heaters on request are available at Himalayan Pine Lodge (Sample).',
        },
      ],
    },
  ];
}

async function seedSingleHotel(
  prisma: PrismaClient,
  spec: HotelSpec,
  baseDate: Date,
  inventoryDays: number,
): Promise<{ id: string; slug: string; name: string }> {
  const hotel = await prisma.hotel.upsert({
    where: { slug: spec.slug },
    update: {
      name: spec.name,
      city: spec.city,
      checkInTime: spec.checkInTime,
      checkOutTime: spec.checkOutTime,
      alertEmail: spec.alertEmail,
      bookingHoldMinutes: spec.bookingHoldMinutes,
      apiKeyHash: hashApiKey(spec.rawApiKey),
    },
    create: {
      slug: spec.slug,
      name: spec.name,
      city: spec.city,
      checkInTime: spec.checkInTime,
      checkOutTime: spec.checkOutTime,
      alertEmail: spec.alertEmail,
      bookingHoldMinutes: spec.bookingHoldMinutes,
      apiKeyHash: hashApiKey(spec.rawApiKey),
      // Tax settings remain disabled/unconfigured until supplied by the hotel.
      taxEnabled: false,
      taxLabel: null,
      taxRateBps: null,
      taxInclusive: false,
    },
  });

  const roomTypesByCode = new Map<string, { id: string; baseRatePaise: number }>();
  const inventoryRows: Array<{
    hotelId: string;
    roomTypeId: string;
    date: Date;
    totalRooms: number;
    bookedRooms: number;
    ratePaise: number;
    floorRatePaise: number;
    stepPaise: number;
  }> = [];

  const roomTypes = await Promise.all(
    spec.rooms.map((roomSpec) =>
      prisma.roomType.upsert({
        where: {
          hotelId_code: {
            hotelId: hotel.id,
            code: roomSpec.code,
          },
        },
        update: {
          name: roomSpec.name,
          baseRatePaise: roomSpec.baseRatePaise,
          floorRatePaise: roomSpec.floorRatePaise,
          bargainStepPaise: roomSpec.bargainStepPaise,
          totalRooms: roomSpec.totalRooms,
          maxGuests: roomSpec.maxGuests,
        },
        create: {
          hotelId: hotel.id,
          code: roomSpec.code,
          name: roomSpec.name,
          baseRatePaise: roomSpec.baseRatePaise,
          floorRatePaise: roomSpec.floorRatePaise,
          bargainStepPaise: roomSpec.bargainStepPaise,
          totalRooms: roomSpec.totalRooms,
          maxGuests: roomSpec.maxGuests,
        },
      }),
    ),
  );

  for (let i = 0; i < spec.rooms.length; i += 1) {
    const roomSpec = spec.rooms[i];
    const roomType = roomTypes[i];
    if (!roomSpec || !roomType) continue;

    roomTypesByCode.set(roomSpec.code, {
      id: roomType.id,
      baseRatePaise: roomType.baseRatePaise,
    });

    for (let dayOffset = 0; dayOffset < inventoryDays; dayOffset += 1) {
      const date = addUtcDays(baseDate, dayOffset);
      const isSampleBookedNight =
        roomSpec.code === spec.sampleBooking.roomCode &&
        dayOffset >= 1 &&
        dayOffset < 1 + spec.sampleBooking.nights;

      inventoryRows.push({
        hotelId: hotel.id,
        roomTypeId: roomType.id,
        date,
        totalRooms: roomSpec.totalRooms,
        bookedRooms: isSampleBookedNight ? spec.sampleBooking.roomsCount : 0,
        ratePaise: roomSpec.baseRatePaise,
        floorRatePaise: roomSpec.floorRatePaise,
        stepPaise: roomSpec.bargainStepPaise,
      });
    }
  }

  const [guest] = await Promise.all([
    prisma.guest.upsert({
      where: {
        hotelId_phone: {
          hotelId: hotel.id,
          phone: spec.sampleGuest.phone,
        },
      },
      update: {
        name: spec.sampleGuest.name,
      },
      create: {
        hotelId: hotel.id,
        name: spec.sampleGuest.name,
        phone: spec.sampleGuest.phone,
      },
    }),
    inventoryRows.length > 0
      ? prisma.roomDailyInventory.createMany({
          data: inventoryRows,
          skipDuplicates: true,
        })
      : Promise.resolve(),
    ...spec.faqs.map((faq) =>
      prisma.hotelFaq.upsert({
        where: {
          hotelId_topic: {
            hotelId: hotel.id,
            topic: faq.topic,
          },
        },
        update: {
          keywords: faq.keywords,
          question: faq.question,
          answer: faq.answer,
          isActive: true,
        },
        create: {
          hotelId: hotel.id,
          topic: faq.topic,
          keywords: faq.keywords,
          question: faq.question,
          answer: faq.answer,
          isActive: true,
        },
      }),
    ),
  ]);

  const targetRoom = roomTypesByCode.get(spec.sampleBooking.roomCode);
  if (!targetRoom) {
    throw new Error(`Missing room code ${spec.sampleBooking.roomCode} for ${spec.slug}`);
  }

  const checkInDate = addUtcDays(baseDate, 1);
  const checkOutDate = addUtcDays(checkInDate, spec.sampleBooking.nights);
  const totalBeforeTaxPaise =
    targetRoom.baseRatePaise * spec.sampleBooking.nights * spec.sampleBooking.roomsCount;

  const quote = await prisma.quote.upsert({
    where: { quoteCode: spec.sampleBooking.quoteCode },
    update: {},
    create: {
      quoteCode: spec.sampleBooking.quoteCode,
      hotelId: hotel.id,
      roomTypeId: targetRoom.id,
      checkInDate,
      nights: spec.sampleBooking.nights,
      guestsCount: spec.sampleBooking.guestsCount,
      roomsCount: spec.sampleBooking.roomsCount,
      quotedRatePaise: targetRoom.baseRatePaise,
      totalBeforeTaxPaise,
      taxPaise: 0,
      totalAmountPaise: totalBeforeTaxPaise,
      status: 'USED',
      expiresAt: addUtcDays(baseDate, 2),
    },
  });

  const booking = await prisma.booking.upsert({
    where: { bookingRef: spec.sampleBooking.bookingRef },
    update: {},
    create: {
      bookingRef: spec.sampleBooking.bookingRef,
      hotelId: hotel.id,
      guestId: guest.id,
      quoteId: quote.id,
      roomTypeId: targetRoom.id,
      checkInDate,
      checkOutDate,
      nights: spec.sampleBooking.nights,
      guestsCount: spec.sampleBooking.guestsCount,
      roomsCount: spec.sampleBooking.roomsCount,
      ratePerNightPaise: targetRoom.baseRatePaise,
      totalBeforeTaxPaise,
      taxPaise: 0,
      totalAmountPaise: totalBeforeTaxPaise,
      status: 'REQUESTED',
      holdExpiresAt: addUtcDays(baseDate, 7),
    },
  });

  const existingHandoff = await prisma.handoff.findFirst({
    where: {
      hotelId: hotel.id,
      bookingId: booking.id,
      category: spec.sampleHandoff.category,
    },
  });

  if (!existingHandoff) {
    await prisma.handoff.create({
      data: {
        hotelId: hotel.id,
        guestId: guest.id,
        bookingId: booking.id,
        category: spec.sampleHandoff.category,
        priority: 'NORMAL',
        status: 'OPEN',
        details: spec.sampleHandoff.details,
        callerName: guest.name,
        callerPhone: guest.phone,
      },
    });
  }

  return {
    id: hotel.id,
    slug: hotel.slug,
    name: hotel.name,
  };
}

export async function seedSampleHotels(
  prisma: PrismaClient,
  options: SampleHotelSeedInput = {},
): Promise<SeedResult> {
  const baseDate = toUtcDateOnly(options.baseDate ?? new Date());
  const inventoryDays = options.inventoryDays ?? 30;
  const specs = buildHotelSpecs(options);
  const hotels = await Promise.all(
    specs.map((spec) => seedSingleHotel(prisma, spec, baseDate, inventoryDays)),
  );

  return { hotels };
}
