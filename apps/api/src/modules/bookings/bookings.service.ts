import crypto from 'node:crypto';
import { type BookingStatus, Prisma, type PrismaClient, type QuoteStatus } from '@prisma/client';
import { generateSixDigitBookingRef, getBookingRefLookupVariants } from '../../lib/bookingRef';
import {
  addUtcDays,
  formatUtcDateIso,
  getStayDates,
  getTodayIsoInTimeZone,
  parseIsoDateToUtc,
  validateCheckInAndStay,
} from '../../lib/dates';
import { paiseToRupees } from '../../lib/money';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import {
  type AlertsService,
  enqueueBookingAlert,
  enqueueHandoffAlert,
  enqueueServiceRequestAlert,
} from '../alerts/alerts.service';
import { releaseExpiredBookingHolds } from './bookingHolds';
import type {
  BookingCancelInput,
  BookingChangeInput,
  BookingInput,
  BookingLookupInput,
} from './bookings.schema';

const MAX_VERIFY_ATTEMPTS = 5;
const VERIFY_WINDOW_MS = 15 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
      hold_expires_at: string;
      booking_hold_minutes: number;
      say: string;
    }
  | {
      duplicate: true;
      saved: false;
      booking_ref?: string;
      handoff?: true;
      handoff_id?: string;
      error: string;
      say: string;
    }
  | {
      available: false;
      error: string;
      say: string;
    }
  | { error: string };

export type VoiceBookingStatus = Exclude<BookingStatus, 'CONFIRMED'> | 'STAFF_APPROVED';

export type BookingLookupResponse =
  | {
      verified: true;
      booking_ref: string;
      status: VoiceBookingStatus;
      room: string;
      room_name: string;
      check_in_date: string;
      check_out_date: string;
      nights: number;
      rooms: number;
      guests: number;
      rate_per_night: number;
      subtotal: number;
      tax_amount: number;
      total_amount: number;
      currency: 'INR';
      say: string;
    }
  | {
      verified: false;
      rate_limited?: true;
      error: string;
      say: string;
    };

export type BookingRequestMutationResponse =
  | {
      verified: true;
      saved: true;
      request_id: string;
      request_type: 'BOOKING_CHANGE' | 'BOOKING_CANCELLATION';
      booking_ref: string;
      say: string;
    }
  | {
      verified: true;
      saved: false;
      error: string;
      say: string;
    }
  | {
      verified: false;
      rate_limited?: true;
      error: string;
      say: string;
    };

export type StaffConfirmResponse =
  | {
      confirmed: true;
      booking_ref: string;
      status: 'CONFIRMED';
      confirmed_at: string;
    }
  | {
      confirmed: false;
      error: string;
    };

export interface BookingsServiceOptions {
  now?: () => Date;
  alertsService?: AlertsService;
  generateBookingRef?: () => string;
}

interface LockedQuoteWithRoomRow {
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
  roomCode: string;
  roomName: string;
  roomTotalRooms: number;
  roomBaseRatePaise: number;
  roomFloorRatePaise: number;
  roomBargainStepPaise: number;
  roomIsActive: boolean;
}

interface LockedInventoryRow {
  id: string;
  date: Date;
  totalRooms: number;
  bookedRooms: number;
  isClosed: boolean;
}

interface VerifiedBookingRecord {
  id: string;
  bookingRef: string;
  guestId: string;
  status: BookingStatus;
  checkInDate: Date;
  checkOutDate: Date;
  nights: number;
  roomsCount: number;
  guestsCount: number;
  ratePerNightPaise: number;
  totalBeforeTaxPaise: number;
  taxPaise: number;
  totalAmountPaise: number;
  guest: { name: string; phone: string };
  roomType: { code: string; name: string };
}

type VerifyBookingResult =
  | { ok: true; booking: VerifiedBookingRecord }
  | {
      ok: false;
      response: { verified: false; rate_limited?: true; error: string; say: string };
    };

export interface BookingsService {
  createBooking: (hotel: AuthenticatedHotel, input: BookingInput) => Promise<BookingResponse>;
  lookupBooking: (
    hotel: AuthenticatedHotel,
    input: BookingLookupInput,
  ) => Promise<BookingLookupResponse>;
  requestBookingChange: (
    hotel: AuthenticatedHotel,
    input: BookingChangeInput,
  ) => Promise<BookingRequestMutationResponse>;
  requestBookingCancellation: (
    hotel: AuthenticatedHotel,
    input: BookingCancelInput,
  ) => Promise<BookingRequestMutationResponse>;
  // Staff-only action (used by dashboard in Step 8; never exposed to voice-agent routes).
  confirmBookingByStaff: (
    hotelId: string,
    bookingIdOrRef: string,
    confirmedBy?: string,
  ) => Promise<StaffConfirmResponse>;
}

function toVoiceStatus(status: BookingStatus): VoiceBookingStatus {
  return status === 'CONFIRMED' ? 'STAFF_APPROVED' : status;
}

function describeStatusForCaller(bookingRef: string, status: BookingStatus): string {
  switch (status) {
    case 'CONFIRMED':
      return `Your booking ${bookingRef} has been approved and scheduled by our team.`;
    case 'CANCELLED':
      return `Your booking ${bookingRef} is marked cancelled.`;
    case 'EXPIRED':
      return `Your booking request ${bookingRef} hold expired without staff completion; NOT confirmed.`;
    default:
      return `Your booking request ${bookingRef} is pending review and NOT confirmed.`;
  }
}

interface VerifiedBookingSqlRow {
  id: string;
  bookingRef: string;
  guestId: string;
  status: BookingStatus;
  checkInDate: Date;
  checkOutDate: Date;
  nights: number;
  roomsCount: number;
  guestsCount: number;
  ratePerNightPaise: number;
  totalBeforeTaxPaise: number;
  taxPaise: number;
  totalAmountPaise: number;
  guestName: string;
  guestPhone: string;
  roomCode: string;
  roomName: string;
}

const MAX_REF_GEN_ATTEMPTS = 12;
const MAX_BOOKING_TX_ATTEMPTS = 3;

function isBookingRefUniqueConflict(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false;
  }
  const target = err.meta?.target;
  if (Array.isArray(target)) {
    return target.some((entry) => String(entry).includes('bookingRef'));
  }
  return typeof target === 'string' && target.includes('bookingRef');
}

async function allocateUniqueBookingRef(
  tx: Prisma.TransactionClient,
  nextCandidate: () => string,
): Promise<string> {
  for (let attempt = 0; attempt < MAX_REF_GEN_ATTEMPTS; attempt += 1) {
    const candidate = nextCandidate();
    const variants = getBookingRefLookupVariants(candidate).exactCandidates;
    const existing = await tx.booking.findFirst({
      where: { bookingRef: { in: variants } },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
  }
  throw new Error('Failed to generate a unique booking reference');
}

export function createBookingsService(
  prisma: PrismaClient,
  options: BookingsServiceOptions = {},
): BookingsService {
  const getNow = options.now ?? (() => new Date());
  const nextBookingRef = options.generateBookingRef ?? generateSixDigitBookingRef;

  async function verifyBookingAccess(
    tx: Prisma.TransactionClient,
    hotelId: string,
    bookingRefInput: string,
    phone: string,
    now: Date,
  ): Promise<VerifyBookingResult> {
    const refVariants = getBookingRefLookupVariants(bookingRefInput);
    const scopeKeys = [`ref:${refVariants.rateLimitKey}`, `phone:${phone}`];
    const existingAttempts = await tx.verificationAttempt.findMany({
      where: { hotelId, scopeKey: { in: scopeKeys } },
    });

    const isLocked = existingAttempts.some(
      (attempt) => attempt.lockedUntil !== null && attempt.lockedUntil > now,
    );
    if (isLocked) {
      return {
        ok: false,
        response: {
          verified: false,
          rate_limited: true,
          error: 'Too many failed verification attempts. Please try again later or ask for staff.',
          say: 'Too many failed verification attempts. Please try again later or ask to connect with our team.',
        },
      };
    }

    const matchedRows = await tx.$queryRaw<VerifiedBookingSqlRow[]>`
      SELECT b.id, b."bookingRef", b."guestId", b.status, b."checkInDate", b."checkOutDate",
             b.nights, b."roomsCount", b."guestsCount", b."ratePerNightPaise",
             b."totalBeforeTaxPaise", b."taxPaise", b."totalAmountPaise",
             g.name AS "guestName", g.phone AS "guestPhone",
             r.code AS "roomCode", r.name AS "roomName"
      FROM "Booking" b
      JOIN "Guest" g ON g.id = b."guestId"
      JOIN "RoomType" r ON r.id = b."roomTypeId"
      WHERE b."hotelId" = ${hotelId}::uuid
        AND g.phone = ${phone}
        AND (
          b."bookingRef" IN (${Prisma.join(refVariants.exactCandidates)})
          OR UPPER(REPLACE(REPLACE(b."bookingRef", '-', ''), ' ', '')) IN (${Prisma.join(refVariants.compactCandidates)})
        )
      ORDER BY b."createdAt" DESC
      LIMIT 1
    `;

    const match = matchedRows[0];
    if (!match) {
      const windowCutoff = new Date(now.getTime() - VERIFY_WINDOW_MS);
      const lockedUntil = new Date(now.getTime() + VERIFY_WINDOW_MS);

      const attemptRows = scopeKeys.map((scopeKey) => {
        const prev = existingAttempts.find((entry) => entry.scopeKey === scopeKey);
        const inWindow = prev && prev.windowStart > windowCutoff;
        const nextCount = inWindow ? prev.attemptCount + 1 : 1;
        const nextWindowStart = inWindow ? prev.windowStart : now;
        const nextLockedUntil = nextCount >= MAX_VERIFY_ATTEMPTS ? lockedUntil : null;

        return Prisma.sql`(
          ${crypto.randomUUID()}::uuid,
          ${hotelId}::uuid,
          ${scopeKey},
          ${nextCount},
          ${nextWindowStart},
          ${nextLockedUntil},
          ${now},
          ${now}
        )`;
      });

      await tx.$executeRaw`
        INSERT INTO "VerificationAttempt" (
          "id",
          "hotelId",
          "scopeKey",
          "attemptCount",
          "windowStart",
          "lockedUntil",
          "createdAt",
          "updatedAt"
        )
        VALUES ${Prisma.join(attemptRows)}
        ON CONFLICT ("hotelId", "scopeKey")
        DO UPDATE SET
          "attemptCount" = EXCLUDED."attemptCount",
          "windowStart" = EXCLUDED."windowStart",
          "lockedUntil" = EXCLUDED."lockedUntil",
          "updatedAt" = EXCLUDED."updatedAt"
      `;

      // Identical failure response regardless of whether booking_ref exists or phone mismatches.
      return {
        ok: false,
        response: {
          verified: false,
          error: 'Could not verify booking details',
          say: 'I could not verify those booking details. Please double-check your booking reference and 10-digit phone number.',
        },
      };
    }

    if (existingAttempts.length > 0) {
      await tx.verificationAttempt.deleteMany({
        where: { hotelId, scopeKey: { in: scopeKeys } },
      });
    }

    return {
      ok: true,
      booking: {
        id: match.id,
        bookingRef: match.bookingRef,
        guestId: match.guestId,
        status: match.status,
        checkInDate: match.checkInDate,
        checkOutDate: match.checkOutDate,
        nights: match.nights,
        roomsCount: match.roomsCount,
        guestsCount: match.guestsCount,
        ratePerNightPaise: match.ratePerNightPaise,
        totalBeforeTaxPaise: match.totalBeforeTaxPaise,
        taxPaise: match.taxPaise,
        totalAmountPaise: match.totalAmountPaise,
        guest: { name: match.guestName, phone: match.guestPhone },
        roomType: { code: match.roomCode, name: match.roomName },
      },
    };
  }

  return {
    async createBooking(hotel: AuthenticatedHotel, input: BookingInput): Promise<BookingResponse> {
      const now = getNow();
      let alertsToDispatch: string[] = [];
      let response: BookingResponse | undefined;

      for (let txAttempt = 0; txAttempt < MAX_BOOKING_TX_ATTEMPTS; txAttempt += 1) {
        alertsToDispatch = [];
        try {
          response = await prisma.$transaction<BookingResponse>(async (tx) => {
            const lockedQuotes = await tx.$queryRaw<LockedQuoteWithRoomRow[]>`
          SELECT q.id, q."quoteCode", q."hotelId", q."roomTypeId", q."checkInDate", q.nights,
                 q."guestsCount", q."roomsCount", q."quotedRatePaise", q."totalBeforeTaxPaise",
                 q."taxPaise", q."totalAmountPaise", q.status, q."expiresAt",
                 r.code AS "roomCode", r.name AS "roomName", r."totalRooms" AS "roomTotalRooms",
                 r."baseRatePaise" AS "roomBaseRatePaise", r."floorRatePaise" AS "roomFloorRatePaise",
                 r."bargainStepPaise" AS "roomBargainStepPaise", r."isActive" AS "roomIsActive"
          FROM "Quote" q
          JOIN "RoomType" r ON r.id = q."roomTypeId" AND r."hotelId" = q."hotelId"
          WHERE q."hotelId" = ${hotel.id}::uuid AND q."quoteCode" = ${input.quote_id}
          FOR UPDATE OF q
        `;

            const quote = lockedQuotes[0];
            if (!quote) {
              return { error: 'Need valid quote_id, name and 10 digit Indian phone' };
            }

            if (quote.status === 'USED') {
              const existingForQuote = await tx.booking.findFirst({
                where: { hotelId: hotel.id, quoteId: quote.id },
                select: {
                  bookingRef: true,
                  status: true,
                  guest: { select: { phone: true } },
                },
              });

              if (existingForQuote && existingForQuote.guest.phone === input.phone) {
                return {
                  duplicate: true,
                  saved: false,
                  booking_ref: existingForQuote.bookingRef,
                  error: 'This quote has already been used for a booking request',
                  say:
                    existingForQuote.status === 'EXPIRED'
                      ? `Booking request ${existingForQuote.bookingRef} was noted earlier, NOT confirmed, and its hold expired. Please request a fresh quote.`
                      : `Booking request ${existingForQuote.bookingRef} was already noted, NOT confirmed. Staff will send the booking link.`,
                };
              }

              return {
                duplicate: true,
                saved: false,
                error: 'This quote has already been used for a booking request',
                say: 'This quote has already been used, NOT confirmed. Please request a fresh quote.',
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

            if (!quote.roomIsActive) {
              return { error: 'Room type is no longer available' };
            }

            // Atomic upsert also acquires a row lock on this guest for the duration of tx.
            const upsertedGuests = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "Guest" (id, "hotelId", name, phone, "createdAt", "updatedAt")
          VALUES (gen_random_uuid(), ${hotel.id}::uuid, ${input.name}, ${input.phone}, NOW(), NOW())
          ON CONFLICT ("hotelId", phone)
          DO UPDATE SET name = EXCLUDED.name, "updatedAt" = NOW()
          RETURNING id
        `;
            const guest = upsertedGuests[0];
            if (!guest) {
              throw new Error('Failed to upsert guest record');
            }

            // Release any expired holds inside the transaction before checking overlap and inventory.
            const releaseResult = await releaseExpiredBookingHolds(tx, hotel.id, now);
            alertsToDispatch.push(...releaseResult.createdAlertIds);

            const checkOutDate = addUtcDays(quote.checkInDate, quote.nights);
            const overlappingBooking = await tx.booking.findFirst({
              where: {
                hotelId: hotel.id,
                guestId: guest.id,
                roomTypeId: quote.roomTypeId,
                status: { notIn: ['CANCELLED', 'EXPIRED'] },
                checkInDate: { lt: checkOutDate },
                checkOutDate: { gt: quote.checkInDate },
              },
              select: { id: true },
            });

            if (overlappingBooking) {
              const dupDetails = `Duplicate stay request via quote ${quote.quoteCode} for ${String(quote.roomsCount)} ${quote.roomName} room(s) from ${formatUtcDateIso(quote.checkInDate)} for ${String(quote.nights)} night(s).`;
              const handoff = await tx.handoff.create({
                data: {
                  hotelId: hotel.id,
                  guestId: guest.id,
                  bookingId: overlappingBooking.id,
                  category: 'duplicate_booking',
                  priority: 'NORMAL',
                  status: 'OPEN',
                  details: dupDetails,
                  callerName: input.name,
                  callerPhone: input.phone,
                  metadata: {
                    quote_id: quote.quoteCode,
                    room: quote.roomCode,
                    check_in_date: formatUtcDateIso(quote.checkInDate),
                    nights: quote.nights,
                    rooms: quote.roomsCount,
                    guests: quote.guestsCount,
                  },
                },
              });

              const dupAlertId = await enqueueHandoffAlert(
                tx,
                {
                  hotelId: hotel.id,
                  hotelName: hotel.name,
                  recipientEmail: hotel.alertEmail,
                  handoffId: handoff.id,
                  category: 'duplicate_booking',
                  priority: 'NORMAL',
                  details: dupDetails,
                  callerPhone: input.phone,
                },
                now,
              );
              alertsToDispatch.push(dupAlertId);

              // Never return the existing booking_ref or any existing booking details on a separate quote.
              return {
                duplicate: true,
                saved: false,
                handoff: true,
                handoff_id: handoff.id,
                error: 'An active request already exists for these dates; passed to staff',
                say: 'We already have a request under your number for these dates, NOT confirmed. Passed to the team and they will call you back.',
              };
            }

            const stayDates = getStayDates(quote.checkInDate, quote.nights);
            const dateSqlList = Prisma.join(
              stayDates.map((date) => Prisma.sql`${formatUtcDateIso(date)}::date`),
            );

            let lockedNights = await tx.$queryRaw<LockedInventoryRow[]>`
          SELECT id, date, "totalRooms", "bookedRooms", "isClosed"
          FROM "RoomDailyInventory"
          WHERE "hotelId" = ${hotel.id}::uuid
            AND "roomTypeId" = ${quote.roomTypeId}::uuid
            AND date IN (${dateSqlList})
          ORDER BY date ASC
          FOR UPDATE
        `;

            if (lockedNights.length < stayDates.length) {
              const existingIsoSet = new Set(lockedNights.map((row) => formatUtcDateIso(row.date)));
              const missingDates = stayDates.filter(
                (date) => !existingIsoSet.has(formatUtcDateIso(date)),
              );
              if (missingDates.length > 0) {
                await tx.roomDailyInventory.createMany({
                  data: missingDates.map((date) => ({
                    hotelId: hotel.id,
                    roomTypeId: quote.roomTypeId,
                    date,
                    totalRooms: quote.roomTotalRooms,
                    bookedRooms: 0,
                    ratePaise: quote.roomBaseRatePaise,
                    floorRatePaise: quote.roomFloorRatePaise,
                    stepPaise: quote.roomBargainStepPaise,
                  })),
                  skipDuplicates: true,
                });

                lockedNights = await tx.$queryRaw<LockedInventoryRow[]>`
              SELECT id, date, "totalRooms", "bookedRooms", "isClosed"
              FROM "RoomDailyInventory"
              WHERE "hotelId" = ${hotel.id}::uuid
                AND "roomTypeId" = ${quote.roomTypeId}::uuid
                AND date IN (${dateSqlList})
              ORDER BY date ASC
              FOR UPDATE
            `;
              }
            }

            const hasAvailability =
              lockedNights.length === stayDates.length &&
              lockedNights.every(
                (night) =>
                  !night.isClosed && night.totalRooms - night.bookedRooms >= quote.roomsCount,
              );

            if (!hasAvailability) {
              return {
                available: false,
                error: 'Selected dates no longer have enough rooms available',
                say: `Sorry, ${String(quote.roomsCount)} ${quote.roomName} room(s) are no longer available for those dates.`,
              };
            }

            const holdMinutes = Math.max(1, hotel.bookingHoldMinutes);
            const holdExpiresAt = new Date(now.getTime() + holdMinutes * 60_000);
            const bookingRef = await allocateUniqueBookingRef(tx, nextBookingRef);
            const bookingId = crypto.randomUUID();
            const checkInDateIso = formatUtcDateIso(quote.checkInDate);
            const checkOutDateIso = formatUtcDateIso(checkOutDate);

            await Promise.all([
              tx.roomDailyInventory.updateMany({
                where: {
                  id: { in: lockedNights.map((night) => night.id) },
                },
                data: {
                  bookedRooms: { increment: quote.roomsCount },
                },
              }),
              tx.quote.update({
                where: { id: quote.id },
                data: { status: 'USED' },
              }),
              tx.booking.create({
                data: {
                  id: bookingId,
                  bookingRef,
                  hotelId: hotel.id,
                  guestId: guest.id,
                  quoteId: quote.id,
                  roomTypeId: quote.roomTypeId,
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
                  holdExpiresAt,
                },
              }),
            ]);

            const bookingAlertId = await enqueueBookingAlert(
              tx,
              {
                hotelId: hotel.id,
                hotelName: hotel.name,
                hotelTimezone: hotel.timezone,
                recipientEmail: hotel.alertEmail,
                bookingId,
                bookingRef,
                roomName: quote.roomName,
                roomsCount: quote.roomsCount,
                checkInDateIso,
                checkOutDateIso,
                nights: quote.nights,
                holdExpiresAt,
                holdMinutes,
                callerPhone: input.phone,
              },
              now,
            );
            alertsToDispatch.push(bookingAlertId);

            const taxConfigured =
              hotel.taxEnabled && hotel.taxRateBps !== null && hotel.taxRateBps > 0;

            return {
              saved: true,
              booking_ref: bookingRef,
              status: 'REQUESTED',
              room: quote.roomCode,
              room_name: quote.roomName,
              check_in_date: checkInDateIso,
              check_out_date: checkOutDateIso,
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
              hold_expires_at: holdExpiresAt.toISOString(),
              booking_hold_minutes: holdMinutes,
              say: `Booking request ${bookingRef} noted, NOT confirmed. Staff will send the booking link.`,
            };
          }, DEFAULT_TX_OPTIONS);
          break;
        } catch (err) {
          if (txAttempt < MAX_BOOKING_TX_ATTEMPTS - 1 && isBookingRefUniqueConflict(err)) {
            continue;
          }
          throw err;
        }
      }

      if (!response) {
        throw new Error('Booking transaction failed to produce a response');
      }

      options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
      return response;
    },

    async lookupBooking(
      hotel: AuthenticatedHotel,
      input: BookingLookupInput,
    ): Promise<BookingLookupResponse> {
      const now = getNow();
      const alertsToDispatch: string[] = [];

      const response = await prisma.$transaction<BookingLookupResponse>(async (tx) => {
        const releaseResult = await releaseExpiredBookingHolds(tx, hotel.id, now);
        alertsToDispatch.push(...releaseResult.createdAlertIds);
        const verified = await verifyBookingAccess(
          tx,
          hotel.id,
          input.booking_ref,
          input.phone,
          now,
        );
        if (!verified.ok) {
          return verified.response;
        }

        const { booking } = verified;
        return {
          verified: true,
          booking_ref: booking.bookingRef,
          status: toVoiceStatus(booking.status),
          room: booking.roomType.code,
          room_name: booking.roomType.name,
          check_in_date: formatUtcDateIso(booking.checkInDate),
          check_out_date: formatUtcDateIso(booking.checkOutDate),
          nights: booking.nights,
          rooms: booking.roomsCount,
          guests: booking.guestsCount,
          rate_per_night: paiseToRupees(booking.ratePerNightPaise),
          subtotal: paiseToRupees(booking.totalBeforeTaxPaise),
          tax_amount: paiseToRupees(booking.taxPaise),
          total_amount: paiseToRupees(booking.totalAmountPaise),
          currency: 'INR',
          say: describeStatusForCaller(booking.bookingRef, booking.status),
        };
      }, DEFAULT_TX_OPTIONS);

      options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
      return response;
    },

    async requestBookingChange(
      hotel: AuthenticatedHotel,
      input: BookingChangeInput,
    ): Promise<BookingRequestMutationResponse> {
      const now = getNow();
      const alertsToDispatch: string[] = [];

      const response = await prisma.$transaction<BookingRequestMutationResponse>(async (tx) => {
        const releaseResult = await releaseExpiredBookingHolds(tx, hotel.id, now);
        alertsToDispatch.push(...releaseResult.createdAlertIds);
        const verified = await verifyBookingAccess(
          tx,
          hotel.id,
          input.booking_ref,
          input.phone,
          now,
        );
        if (!verified.ok) {
          return verified.response;
        }

        const { booking } = verified;
        if (booking.status === 'CANCELLED' || booking.status === 'EXPIRED') {
          return {
            verified: true,
            saved: false,
            error: 'Booking is no longer active and cannot be changed',
            say: 'That booking is no longer active. Would you like a fresh quote or should I pass a message to our team?',
          };
        }

        if (input.requested_check_in_date) {
          const dateCheck = validateCheckInAndStay(
            input.requested_check_in_date,
            input.requested_nights ?? booking.nights,
            hotel.timezone,
            now,
          );
          if (!dateCheck.valid) {
            return {
              verified: true,
              saved: false,
              error: dateCheck.error,
              say: dateCheck.error,
            };
          }
        }

        // Change requests only log a staff request; they never alter the Booking row.
        const reqRecord = await tx.serviceRequest.create({
          data: {
            hotelId: hotel.id,
            guestId: booking.guestId,
            bookingId: booking.id,
            type: 'BOOKING_CHANGE',
            priority: 'NORMAL',
            status: 'OPEN',
            details: input.details,
            callerName: booking.guest.name,
            callerPhone: booking.guest.phone,
            requestedFor: input.requested_check_in_date ?? null,
            metadata: {
              booking_ref: booking.bookingRef,
              ...(input.requested_check_in_date
                ? { requested_check_in_date: input.requested_check_in_date }
                : {}),
              ...(input.requested_nights !== undefined
                ? { requested_nights: input.requested_nights }
                : {}),
              ...(input.requested_rooms !== undefined
                ? { requested_rooms: input.requested_rooms }
                : {}),
            },
          },
        });

        const alertId = await enqueueServiceRequestAlert(
          tx,
          {
            hotelId: hotel.id,
            hotelName: hotel.name,
            recipientEmail: hotel.alertEmail,
            serviceRequestId: reqRecord.id,
            requestType: 'BOOKING_CHANGE',
            priority: 'NORMAL',
            details: input.details,
            callerPhone: booking.guest.phone,
            requestedFor: input.requested_check_in_date ?? null,
            bookingRef: booking.bookingRef,
          },
          now,
        );
        alertsToDispatch.push(alertId);

        return {
          verified: true,
          saved: true,
          request_id: reqRecord.id,
          request_type: 'BOOKING_CHANGE',
          booking_ref: booking.bookingRef,
          say: 'Change request noted, NOT confirmed. Our team will review it and call you back.',
        };
      }, DEFAULT_TX_OPTIONS);

      options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
      return response;
    },

    async requestBookingCancellation(
      hotel: AuthenticatedHotel,
      input: BookingCancelInput,
    ): Promise<BookingRequestMutationResponse> {
      const now = getNow();
      const alertsToDispatch: string[] = [];

      const response = await prisma.$transaction<BookingRequestMutationResponse>(async (tx) => {
        const releaseResult = await releaseExpiredBookingHolds(tx, hotel.id, now);
        alertsToDispatch.push(...releaseResult.createdAlertIds);
        const verified = await verifyBookingAccess(
          tx,
          hotel.id,
          input.booking_ref,
          input.phone,
          now,
        );
        if (!verified.ok) {
          return verified.response;
        }

        const { booking } = verified;
        if (booking.status === 'CANCELLED' || booking.status === 'EXPIRED') {
          return {
            verified: true,
            saved: false,
            error: 'Booking is already cancelled or expired',
            say: 'That booking is already inactive. Our team can assist if you need a new request.',
          };
        }

        // Cancellation requests only log a staff request; they never alter the Booking row.
        const reqRecord = await tx.serviceRequest.create({
          data: {
            hotelId: hotel.id,
            guestId: booking.guestId,
            bookingId: booking.id,
            type: 'BOOKING_CANCELLATION',
            priority: 'NORMAL',
            status: 'OPEN',
            details: input.reason,
            callerName: booking.guest.name,
            callerPhone: booking.guest.phone,
            metadata: {
              booking_ref: booking.bookingRef,
            },
          },
        });

        const alertId = await enqueueServiceRequestAlert(
          tx,
          {
            hotelId: hotel.id,
            hotelName: hotel.name,
            recipientEmail: hotel.alertEmail,
            serviceRequestId: reqRecord.id,
            requestType: 'BOOKING_CANCELLATION',
            priority: 'NORMAL',
            details: input.reason,
            callerPhone: booking.guest.phone,
            bookingRef: booking.bookingRef,
          },
          now,
        );
        alertsToDispatch.push(alertId);

        return {
          verified: true,
          saved: true,
          request_id: reqRecord.id,
          request_type: 'BOOKING_CANCELLATION',
          booking_ref: booking.bookingRef,
          say: 'Cancellation request noted, NOT confirmed. Our team will review it and follow up with you.',
        };
      }, DEFAULT_TX_OPTIONS);

      options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
      return response;
    },

    async confirmBookingByStaff(
      hotelId: string,
      bookingIdOrRef: string,
      confirmedBy = 'staff',
    ): Promise<StaffConfirmResponse> {
      const now = getNow();
      const trimmed = bookingIdOrRef.trim();
      const isUuid = UUID_RE.test(trimmed);
      const alertsToDispatch: string[] = [];

      const response = await prisma.$transaction<StaffConfirmResponse>(async (tx) => {
        const releaseResult = await releaseExpiredBookingHolds(tx, hotelId, now);
        alertsToDispatch.push(...releaseResult.createdAlertIds);

        const refVariants = getBookingRefLookupVariants(trimmed);
        const rows = isUuid
          ? await tx.$queryRaw<Array<{ id: string; bookingRef: string; status: BookingStatus }>>`
              SELECT id, "bookingRef", status
              FROM "Booking"
              WHERE "hotelId" = ${hotelId}::uuid AND id = ${trimmed}::uuid
              FOR UPDATE
            `
          : await tx.$queryRaw<Array<{ id: string; bookingRef: string; status: BookingStatus }>>`
              SELECT id, "bookingRef", status
              FROM "Booking"
              WHERE "hotelId" = ${hotelId}::uuid
                AND (
                  "bookingRef" IN (${Prisma.join(refVariants.exactCandidates)})
                  OR UPPER(REPLACE(REPLACE("bookingRef", '-', ''), ' ', '')) IN (${Prisma.join(refVariants.compactCandidates)})
                )
              ORDER BY "createdAt" DESC
              LIMIT 1
              FOR UPDATE
            `;

        const booking = rows[0];
        if (!booking) {
          return { confirmed: false, error: 'Booking not found' };
        }

        if (booking.status === 'CANCELLED' || booking.status === 'EXPIRED') {
          return {
            confirmed: false,
            error: 'Cannot confirm a cancelled or expired booking',
          };
        }

        if (booking.status === 'CONFIRMED') {
          const current = await tx.booking.findUnique({
            where: { id: booking.id },
            select: { confirmedAt: true },
          });
          return {
            confirmed: true,
            booking_ref: booking.bookingRef,
            status: 'CONFIRMED',
            confirmed_at: (current?.confirmedAt ?? now).toISOString(),
          };
        }

        await tx.booking.update({
          where: { id: booking.id },
          data: {
            status: 'CONFIRMED',
            holdExpiresAt: null,
            confirmedAt: now,
            confirmedBy,
          },
        });

        return {
          confirmed: true,
          booking_ref: booking.bookingRef,
          status: 'CONFIRMED',
          confirmed_at: now.toISOString(),
        };
      }, DEFAULT_TX_OPTIONS);

      options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
      return response;
    },
  };
}
