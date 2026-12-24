import crypto from 'node:crypto';
import type { PrismaClient, QuoteStatus } from '@prisma/client';
import { formatUtcDateIso, getStayDates, validateCheckInAndStay } from '../../lib/dates';
import { calculateStayTotals, paiseToRupees } from '../../lib/money';
import { normalizeIndianPhone } from '../../lib/phone';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import { type AlertsService, enqueueHandoffAlert } from '../alerts/alerts.service';
import { releaseExpiredBookingHolds } from '../bookings/bookingHolds';
import type { RoomsService } from '../rooms/rooms.service';
import type { BargainInput, QuoteInput } from './quotes.schema';

const QUOTE_TTL_MS = 30 * 60 * 1000;
const MAX_BARGAIN_ROUNDS = 5;

export type QuoteResponse =
  | {
      quote_id: string;
      available: true;
      room: string;
      room_name: string;
      check_in_date: string;
      check_out_date: string;
      nights: number;
      guests: number;
      rooms: number;
      rate_per_night: number;
      subtotal: number;
      tax_configured: boolean;
      tax_label: string | null;
      tax_inclusive: boolean;
      tax_amount: number;
      total_amount: number;
      currency: 'INR';
      breakfast: boolean;
      expires_at: string;
      tax_note?: string;
    }
  | { available: false; say: string }
  | { handoff: true; saved: true; handoff_id: string; say: string }
  | { handoff: true; needs_contact: true; saved: false; error: string; say: string }
  | { error: string };

export type BargainResponse =
  | {
      quote_id: string;
      rate_per_night: number;
      subtotal: number;
      tax_configured: boolean;
      tax_label: string | null;
      tax_inclusive: boolean;
      tax_amount: number;
      total_amount: number;
      currency: 'INR';
      final: boolean;
      tax_note?: string;
    }
  | { error: string };

export interface QuotesServiceOptions {
  now?: () => Date;
  alertsService?: AlertsService;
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
  bargainCount: number;
  isFinalRate: boolean;
  status: QuoteStatus;
  expiresAt: Date;
}

export interface QuotesService {
  createQuote: (hotel: AuthenticatedHotel, input: QuoteInput) => Promise<QuoteResponse>;
  bargainQuote: (hotel: AuthenticatedHotel, input: BargainInput) => Promise<BargainResponse>;
}

export function createQuotesService(
  prisma: PrismaClient,
  roomsService: RoomsService,
  options: QuotesServiceOptions = {},
): QuotesService {
  const getNow = options.now ?? (() => new Date());

  return {
    async createQuote(hotel: AuthenticatedHotel, input: QuoteInput): Promise<QuoteResponse> {
      const roomType = await roomsService.getActiveRoomType(hotel.id, input.room);
      if (!roomType) {
        const availableCodes = await roomsService.listActiveRoomCodes(hotel.id);
        return {
          error:
            availableCodes.length > 0
              ? `Room type must be one of: ${availableCodes.join(', ')}`
              : 'No active room types configured for this hotel',
        };
      }

      const now = getNow();
      const dateCheck = validateCheckInAndStay(input.date, input.nights, hotel.timezone, now);
      if (!dateCheck.valid) {
        return { error: dateCheck.error };
      }

      if (input.rooms > roomType.maxGroupRooms) {
        const normalizedPhone = input.phone ? normalizeIndianPhone(input.phone) : null;
        if (!input.name || !normalizedPhone) {
          return {
            handoff: true,
            needs_contact: true,
            saved: false,
            error:
              'Group booking requires caller name and 10 digit Indian phone to notify the manager',
            say: `For more than ${String(roomType.maxGroupRooms)} rooms, please share your name and 10-digit phone number so the manager can call you back.`,
          };
        }

        const callerName = input.name;
        const details = `Group booking request: ${String(input.rooms)} ${roomType.name} room(s) from ${input.date} for ${String(input.nights)} night(s), ${String(input.guests)} guest(s).`;
        const { handoff, alertId } = await prisma.$transaction(async (tx) => {
          const guest = await tx.guest.upsert({
            where: { hotelId_phone: { hotelId: hotel.id, phone: normalizedPhone } },
            update: { name: callerName },
            create: { hotelId: hotel.id, name: callerName, phone: normalizedPhone },
          });

          const createdHandoff = await tx.handoff.create({
            data: {
              hotelId: hotel.id,
              guestId: guest.id,
              category: 'group_booking',
              priority: 'HIGH',
              status: 'OPEN',
              details,
              callerName,
              callerPhone: normalizedPhone,
              metadata: {
                room: roomType.code,
                date: input.date,
                nights: input.nights,
                guests: input.guests,
                rooms: input.rooms,
              },
            },
          });

          const createdAlertId = await enqueueHandoffAlert(
            tx,
            {
              hotelId: hotel.id,
              hotelName: hotel.name,
              recipientEmail: hotel.alertEmail,
              handoffId: createdHandoff.id,
              category: 'group_booking',
              priority: 'HIGH',
              details,
              callerPhone: normalizedPhone,
            },
            now,
          );

          return { handoff: createdHandoff, alertId: createdAlertId };
        }, DEFAULT_TX_OPTIONS);

        options.alertsService?.dispatchAlertsBestEffort([alertId]);

        return {
          handoff: true,
          saved: true,
          handoff_id: handoff.id,
          say: 'Group booking request noted, NOT confirmed. The manager will call back.',
        };
      }

      if (input.guests > roomType.maxGuests * input.rooms) {
        return { error: `Max ${String(roomType.maxGuests)} guests per room` };
      }

      // Lazy release ensures expired holds free rooms even after server sleep.
      const releaseResult = await releaseExpiredBookingHolds(prisma, hotel.id, now);
      options.alertsService?.dispatchAlertsBestEffort(releaseResult.createdAlertIds);

      const availability = await roomsService.evaluateStayAvailability(
        hotel.id,
        roomType,
        dateCheck.stayDates,
        input.rooms,
      );

      if (!availability.allAvailable) {
        return {
          available: false,
          say: `Sorry, ${String(input.rooms)} ${roomType.name} room(s) are not available for those dates.`,
        };
      }

      const totals = calculateStayTotals(
        availability.rackPerNightPaise,
        input.nights,
        input.rooms,
        hotel,
      );
      const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS);
      const quoteCode = `Q-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

      await prisma.quote.create({
        data: {
          quoteCode,
          hotelId: hotel.id,
          roomTypeId: roomType.id,
          checkInDate: dateCheck.checkInDate,
          nights: input.nights,
          guestsCount: input.guests,
          roomsCount: input.rooms,
          quotedRatePaise: availability.rackPerNightPaise,
          totalBeforeTaxPaise: totals.totalBeforeTaxPaise,
          taxPaise: totals.taxPaise,
          totalAmountPaise: totals.totalAmountPaise,
          bargainCount: 0,
          isFinalRate: availability.rackPerNightPaise <= availability.floorPerNightPaise,
          status: 'ACTIVE',
          expiresAt,
        },
      });

      return {
        quote_id: quoteCode,
        available: true,
        room: roomType.code,
        room_name: roomType.name,
        check_in_date: formatUtcDateIso(dateCheck.checkInDate),
        check_out_date: formatUtcDateIso(dateCheck.checkOutDate),
        nights: input.nights,
        guests: input.guests,
        rooms: input.rooms,
        rate_per_night: paiseToRupees(availability.rackPerNightPaise),
        subtotal: paiseToRupees(totals.totalBeforeTaxPaise),
        tax_configured: totals.taxConfigured,
        tax_label: totals.taxLabel,
        tax_inclusive: totals.taxInclusive,
        tax_amount: paiseToRupees(totals.taxPaise),
        total_amount: paiseToRupees(totals.totalAmountPaise),
        currency: 'INR',
        breakfast: roomType.breakfastIncluded,
        expires_at: expiresAt.toISOString(),
        ...(!totals.taxConfigured
          ? { tax_note: 'Hotel tax settings are not configured; staff will confirm taxes.' }
          : {}),
      };
    },

    async bargainQuote(hotel: AuthenticatedHotel, input: BargainInput): Promise<BargainResponse> {
      const now = getNow();

      return prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedQuoteRow[]>`
          SELECT id, "quoteCode", "hotelId", "roomTypeId", "checkInDate", nights, "guestsCount",
                 "roomsCount", "quotedRatePaise", "bargainCount", "isFinalRate", status, "expiresAt"
          FROM "Quote"
          WHERE "hotelId" = ${hotel.id}::uuid AND "quoteCode" = ${input.quote_id}
          FOR UPDATE
        `;

        const quote = lockedRows[0];
        if (!quote) {
          return { error: 'Get a quote first' };
        }

        if (quote.status === 'USED') {
          return { error: 'Quote has already been used for a booking request' };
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

        const roomType = await tx.roomType.findFirst({
          where: { id: quote.roomTypeId, hotelId: hotel.id },
        });
        if (!roomType) {
          return { error: 'Get a quote first' };
        }

        const stayDates = getStayDates(quote.checkInDate, quote.nights);
        const pricing = await roomsService.evaluateStayAvailability(
          hotel.id,
          roomType,
          stayDates,
          quote.roomsCount,
          tx,
        );

        let nextRatePaise = quote.quotedRatePaise;
        let nextBargainCount = quote.bargainCount;
        let isFinal =
          quote.isFinalRate ||
          quote.quotedRatePaise <= pricing.floorPerNightPaise ||
          quote.bargainCount >= MAX_BARGAIN_ROUNDS;

        if (!isFinal) {
          nextRatePaise = Math.max(
            pricing.floorPerNightPaise,
            quote.quotedRatePaise - pricing.stepPerNightPaise,
          );
          nextBargainCount = quote.bargainCount + 1;
          isFinal =
            nextRatePaise <= pricing.floorPerNightPaise || nextBargainCount >= MAX_BARGAIN_ROUNDS;
        }

        const totals = calculateStayTotals(nextRatePaise, quote.nights, quote.roomsCount, hotel);

        if (nextRatePaise !== quote.quotedRatePaise || isFinal !== quote.isFinalRate) {
          await tx.quote.update({
            where: { id: quote.id },
            data: {
              quotedRatePaise: nextRatePaise,
              totalBeforeTaxPaise: totals.totalBeforeTaxPaise,
              taxPaise: totals.taxPaise,
              totalAmountPaise: totals.totalAmountPaise,
              bargainCount: nextBargainCount,
              isFinalRate: isFinal,
            },
          });
        }

        return {
          quote_id: quote.quoteCode,
          rate_per_night: paiseToRupees(nextRatePaise),
          subtotal: paiseToRupees(totals.totalBeforeTaxPaise),
          tax_configured: totals.taxConfigured,
          tax_label: totals.taxLabel,
          tax_inclusive: totals.taxInclusive,
          tax_amount: paiseToRupees(totals.taxPaise),
          total_amount: paiseToRupees(totals.totalAmountPaise),
          currency: 'INR',
          final: isFinal,
          ...(!totals.taxConfigured
            ? { tax_note: 'Hotel tax settings are not configured; staff will confirm taxes.' }
            : {}),
        };
      }, DEFAULT_TX_OPTIONS);
    },
  };
}
