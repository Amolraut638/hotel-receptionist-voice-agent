import crypto from 'node:crypto';
import { Prisma, type PrismaClient, type QuoteStatus } from '@prisma/client';
import {
  addUtcDays,
  formatUtcDateIso,
  getStayDates,
  getTodayIsoInTimeZone,
  parseIsoDateToUtc,
} from '../../lib/dates';
import { paiseToRupees } from '../../lib/money';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import type { BookingInput } from './bookings.schema';

export type BookingResponse =
  | {
      saved: true;
      booking_ref: string;
      status: 'REQUESTED';
      room: string;
      room_name: string;
      check_in_date: string;
      check_out_date: string;
      nights: number;
      rooms: number;
      guests: number;
      rate_per_night: number;
      subtotal: number;
      tax_configured: boolean;
      tax_label: string | null;
      tax_inclusive: boolean;
      tax_amount: number;
      total_amount: number;
      currency: 'INR';
      say: string;
    }
  | {
      duplicate: true;
      saved: false;
      booking_ref?: string;
      error: string;
      say: string;
    }
  | {
      available: false;
      error: string;
      say: string;
    }
  | { error: string };

export interface BookingsServiceOptions {
  now?: () => Date;
}

interface LockedQuoteRow {
  id: string;
  quoteCode: string;
  hotelId: string;
  roomTypeId: string;
  checkInDate: Date;
  nights: number;
  guestsCount: number;
  roomsCount: number;
  quotedRatePaise: number;
  totalBeforeTaxPaise: number;
  taxPaise: number;
  totalAmountPaise: number;
  status: QuoteStatus;
  expiresAt: Date;
}

interface LockedInventoryRow {
  id: string;
  date: Date;
  totalRooms: number;
  bookedRooms: number;
  isClosed: boolean;
}

export interface BookingsService {
  createBooking: (hotel: AuthenticatedHotel, input: BookingInput) => Promise<BookingResponse>;
}

export function createBookingsService(
  prisma: PrismaClient,
  options: BookingsServiceOptions = {},
): BookingsService {
  const getNow = options.now ?? (() => new Date());

  return {
    async createBooking(hotel: AuthenticatedHotel, input: BookingInput): Promise<BookingResponse> {
      const now = getNow();

      return prisma.$transaction(async (tx) => {
        const lockedQuotes = await tx.$queryRaw<LockedQuoteRow[]>`
          SELECT id, "quoteCode", "hotelId", "roomTypeId", "checkInDate", nights, "guestsCount",
                 "roomsCount", "quotedRatePaise", "totalBeforeTaxPaise", "taxPaise",
                 "totalAmountPaise", status, "expiresAt"
          FROM "Quote"
          WHERE "hotelId" = ${hotel.id}::uuid AND "quoteCode" = ${input.quote_id}
          FOR UPDATE
        `;

        const quote = lockedQuotes[0];
        if (!quote) {
          return { error: 'Need valid quote_id, name and 10 digit Indian phone' };
        }

        if (quote.status === 'USED') {
          const existingForQuote = await tx.booking.findFirst({
            where: { hotelId: hotel.id, quoteId: quote.id },
            select: { bookingRef: true },
          });
          return {
            duplicate: true,
            saved: false,
            ...(existingForQuote ? { booking_ref: existingForQuote.bookingRef } : {}),
            error: 'This quote has already been used for a booking request',
            say: existingForQuote
              ? `Booking request ${existingForQuote.bookingRef} was already noted, NOT confirmed. Staff will send the booking link.`
              : 'This quote has already been used for a booking request, NOT confirmed.',
          };
        }

        if (quote.status === 'EXPIRED' || quote.expiresAt <= now) {
          if (quote.status === 'ACTIVE') {
            await tx.quote.update({
              where: { id: quote.id },
              data: { status: 'EXPIRED' },
            });
          }
          return { error: 'Quote has expired; please get a new quote' };
        }

        const todayIso = getTodayIsoInTimeZone(hotel.timezone, now);
        const todayUtc = parseIsoDateToUtc(todayIso);
        if (todayUtc && quote.checkInDate < todayUtc) {
          return { error: 'Check-in date is now in the past; please request a new quote' };
        }

        const roomType = await tx.roomType.findFirst({
          where: { id: quote.roomTypeId, hotelId: hotel.id, isActive: true },
        });
        if (!roomType) {
          return { error: 'Room type is no longer available' };
        }

        const guest = await tx.guest.upsert({
          where: {
            hotelId_phone: {
              hotelId: hotel.id,
              phone: input.phone,
            },
          },
          update: {
            name: input.name,
          },
          create: {
            hotelId: hotel.id,
            name: input.name,
            phone: input.phone,
          },
        });

        // Lock guest row so concurrent requests from the same caller cannot create duplicate stays.
        await tx.$queryRaw`
          SELECT id FROM "Guest" WHERE id = ${guest.id}::uuid FOR UPDATE
        `;

        const checkOutDate = addUtcDays(quote.checkInDate, quote.nights);
        const overlappingBooking = await tx.booking.findFirst({
          where: {
            hotelId: hotel.id,
            guestId: guest.id,
            roomTypeId: quote.roomTypeId,
            status: { not: 'CANCELLED' },
            checkInDate: { lt: checkOutDate },
            checkOutDate: { gt: quote.checkInDate },
          },
          select: { bookingRef: true },
        });

        if (overlappingBooking) {
          return {
            duplicate: true,
            saved: false,
            booking_ref: overlappingBooking.bookingRef,
            error: 'An active booking request already exists for this guest on overlapping dates',
            say: `You already have booking request ${overlappingBooking.bookingRef} for those dates, NOT confirmed. Staff will send the booking link.`,
          };
        }

        const stayDates = getStayDates(quote.checkInDate, quote.nights);
        await tx.roomDailyInventory.createMany({
          data: stayDates.map((date) => ({
            hotelId: hotel.id,
            roomTypeId: roomType.id,
            date,
            totalRooms: roomType.totalRooms,
            bookedRooms: 0,
            ratePaise: roomType.baseRatePaise,
            floorRatePaise: roomType.floorRatePaise,
            stepPaise: roomType.bargainStepPaise,
          })),
          skipDuplicates: true,
        });

        const dateSqlList = Prisma.join(
          stayDates.map((date) => Prisma.sql`${formatUtcDateIso(date)}::date`),
        );

        const lockedNights = await tx.$queryRaw<LockedInventoryRow[]>`
          SELECT id, date, "totalRooms", "bookedRooms", "isClosed"
          FROM "RoomDailyInventory"
          WHERE "hotelId" = ${hotel.id}::uuid
            AND "roomTypeId" = ${roomType.id}::uuid
            AND date IN (${dateSqlList})
          ORDER BY date ASC
          FOR UPDATE
        `;

        const hasAvailability =
          lockedNights.length === stayDates.length &&
          lockedNights.every(
            (night) => !night.isClosed && night.totalRooms - night.bookedRooms >= quote.roomsCount,
          );

        if (!hasAvailability) {
          return {
            available: false,
            error: 'Selected dates no longer have enough rooms available',
            say: `Sorry, ${String(quote.roomsCount)} ${roomType.name} room(s) are no longer available for those dates.`,
          };
        }

        await tx.roomDailyInventory.updateMany({
          where: {
            id: { in: lockedNights.map((night) => night.id) },
          },
          data: {
            bookedRooms: { increment: quote.roomsCount },
          },
        });

        await tx.quote.update({
          where: { id: quote.id },
          data: { status: 'USED' },
        });

        const bookingRef = `BK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        await tx.booking.create({
          data: {
            bookingRef,
            hotelId: hotel.id,
            guestId: guest.id,
            quoteId: quote.id,
            roomTypeId: roomType.id,
            checkInDate: quote.checkInDate,
            checkOutDate,
            nights: quote.nights,
            guestsCount: quote.guestsCount,
            roomsCount: quote.roomsCount,
            ratePerNightPaise: quote.quotedRatePaise,
            totalBeforeTaxPaise: quote.totalBeforeTaxPaise,
            taxPaise: quote.taxPaise,
            totalAmountPaise: quote.totalAmountPaise,
            status: 'REQUESTED',
          },
        });

        const taxConfigured = hotel.taxEnabled && hotel.taxRateBps !== null && hotel.taxRateBps > 0;

        return {
          saved: true,
          booking_ref: bookingRef,
          status: 'REQUESTED',
          room: roomType.code,
          room_name: roomType.name,
          check_in_date: formatUtcDateIso(quote.checkInDate),
          check_out_date: formatUtcDateIso(checkOutDate),
          nights: quote.nights,
          rooms: quote.roomsCount,
          guests: quote.guestsCount,
          rate_per_night: paiseToRupees(quote.quotedRatePaise),
          subtotal: paiseToRupees(quote.totalBeforeTaxPaise),
          tax_configured: taxConfigured,
          tax_label: taxConfigured ? (hotel.taxLabel ?? 'Tax') : null,
          tax_inclusive: taxConfigured ? hotel.taxInclusive : false,
          tax_amount: paiseToRupees(quote.taxPaise),
          total_amount: paiseToRupees(quote.totalAmountPaise),
          currency: 'INR',
          say: `Booking request ${bookingRef} noted, NOT confirmed. Staff will send the booking link.`,
        };
      }, DEFAULT_TX_OPTIONS);
    },
  };
}
