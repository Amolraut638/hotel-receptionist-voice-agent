import crypto from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { hashApiKey } from '../../lib/apiKey';
import {
  formatUtcDateIso,
  getStayDates,
  getTodayIsoInTimeZone,
  parseIsoDateToUtc,
} from '../../lib/dates';
import { paiseToRupees, rupeesToPaise } from '../../lib/money';
import { consumeDummyPasswordVerify, verifyPassword } from '../../lib/password';
import { maskPhonesInText } from '../../lib/phone';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import { SESSION_TTL_MS, type StaffSessionContext } from '../../middleware/staffAuth';
import type { AlertsService } from '../alerts/alerts.service';
import { releaseExpiredBookingHolds } from '../bookings/bookingHolds';
import type { BookingsService } from '../bookings/bookings.service';
import type { UpdateRatesInput, UpsertFaqInput } from './dashboard.schema';

const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export type LoginResult =
  | {
      ok: true;
      rawToken: string;
      expiresAt: Date;
      user: {
        id: string;
        email: string;
        name: string;
        role: string;
      };
      hotel: StaffSessionContext['hotel'];
    }
  | {
      ok: false;
      status: 401 | 429;
      error: string;
    };

export interface DashboardBookingItem {
  id: string;
  booking_ref: string;
  status: string;
  guest_name: string;
  guest_phone: string;
  room_code: string;
  room_name: string;
  check_in_date: string;
  check_out_date: string;
  nights: number;
  rooms: number;
  guests: number;
  rate_per_night: number;
  total_before_tax: number;
  tax_amount: number;
  total_amount: number;
  currency: 'INR';
  hold_expires_at: string | null;
  hold_released_at: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_at: string;
}

export interface DashboardHandoffItem {
  id: string;
  category: string;
  priority: string;
  status: string;
  details: string;
  caller_name: string | null;
  caller_phone: string | null;
  room_number: string | null;
  booking_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardServiceRequestItem {
  id: string;
  type: string;
  priority: string;
  status: string;
  details: string;
  caller_name: string | null;
  caller_phone: string | null;
  room_number: string | null;
  requested_for: string | null;
  booking_ref: string | null;
  created_at: string;
  updated_at: string;
}

export type ConfirmBookingResult =
  | {
      status: 200;
      body: {
        confirmed: true;
        booking_ref: string;
        status: 'CONFIRMED';
        confirmed_at: string;
      };
    }
  | {
      status: 404 | 409;
      body: {
        confirmed: false;
        error: string;
      };
    };

export type ResolveItemResult<T> =
  | { status: 200; body: { resolved: true; item: T } }
  | { status: 404 | 409; body: { resolved: false; error: string } };

export interface DashboardRoomTypeSummary {
  id: string;
  code: string;
  name: string;
  base_rate: number;
  floor_rate: number;
  bargain_step: number;
  total_rooms: number;
  max_guests: number;
}

export interface DashboardDailyRateItem {
  room_type_id: string;
  room_code: string;
  room_name: string;
  date: string;
  rate: number;
  floor_rate: number;
  bargain_step: number;
  total_rooms: number;
  booked_rooms: number;
  available_rooms: number;
  is_closed: boolean;
  has_override: boolean;
}

export interface DashboardRatesPayload {
  start_date: string;
  days: number;
  room_types: DashboardRoomTypeSummary[];
  rates: DashboardDailyRateItem[];
}

export type UpdateRatesResult =
  | { status: 200; body: { updated: true; rates: DashboardDailyRateItem[] } }
  | { status: 400 | 404 | 409; body: { updated: false; error: string } };

export interface DashboardFaqItem {
  id: string;
  topic: string;
  keywords: string[];
  question: string;
  answer: string;
  is_active: boolean;
  updated_at: string;
}

export interface DashboardFaqsPayload {
  hotel_facts: {
    name: string;
    city: string;
    timezone: string;
    check_in_time: string;
    check_out_time: string;
  };
  faqs: DashboardFaqItem[];
}

export type SaveFaqResult =
  | { status: 200 | 201; body: { saved: true; faq: DashboardFaqItem } }
  | { status: 404 | 409; body: { saved: false; error: string } };

export type DeleteFaqResult =
  | { status: 200; body: { deleted: true } }
  | { status: 404; body: { deleted: false; error: string } };

export interface DashboardCallTranscriptItem {
  id: string;
  bolna_call_id: string;
  status: string;
  call_time: string;
  duration_seconds: number | null;
  transcript: string;
  updated_at: string;
}

class RateUpdateConflictError extends Error {
  readonly httpStatus: 400 | 404 | 409;

  constructor(httpStatus: 400 | 404 | 409, message: string) {
    super(message);
    this.httpStatus = httpStatus;
  }
}

export interface DashboardServiceOptions {
  now?: () => Date;
  alertsService?: AlertsService;
}

export interface DashboardService {
  login: (email: string, password: string) => Promise<LoginResult>;
  logout: (rawToken: string | null) => Promise<void>;
  listBookings: (hotelId: string) => Promise<DashboardBookingItem[]>;
  confirmBooking: (
    hotelId: string,
    bookingId: string,
    confirmedBy: string,
  ) => Promise<ConfirmBookingResult>;
  listHandoffs: (hotelId: string) => Promise<DashboardHandoffItem[]>;
  resolveHandoff: (
    hotelId: string,
    handoffId: string,
  ) => Promise<ResolveItemResult<DashboardHandoffItem>>;
  listServiceRequests: (hotelId: string) => Promise<DashboardServiceRequestItem[]>;
  resolveServiceRequest: (
    hotelId: string,
    requestId: string,
  ) => Promise<ResolveItemResult<DashboardServiceRequestItem>>;
  listRates: (
    hotelId: string,
    timeZone: string,
    startDate?: string,
    days?: number,
  ) => Promise<DashboardRatesPayload>;
  updateRates: (hotelId: string, input: UpdateRatesInput) => Promise<UpdateRatesResult>;
  listFaqs: (hotelId: string) => Promise<DashboardFaqsPayload>;
  createFaq: (hotelId: string, input: UpsertFaqInput) => Promise<SaveFaqResult>;
  updateFaq: (hotelId: string, faqId: string, input: UpsertFaqInput) => Promise<SaveFaqResult>;
  deleteFaq: (hotelId: string, faqId: string) => Promise<DeleteFaqResult>;
  listCalls: (hotelId: string) => Promise<DashboardCallTranscriptItem[]>;
}

export function createDashboardService(
  prisma: PrismaClient,
  bookingsService: BookingsService,
  options: DashboardServiceOptions = {},
): DashboardService {
  const getNow = options.now ?? (() => new Date());

  async function releaseHoldsAndDispatch(hotelId: string, now: Date): Promise<void> {
    const result = await releaseExpiredBookingHolds(prisma, hotelId, now);
    options.alertsService?.dispatchAlertsBestEffort(result.createdAlertIds);
  }

  return {
    async login(email: string, password: string): Promise<LoginResult> {
      const now = getNow();
      const scopeKey = `email:${email.trim().toLowerCase()}`;

      const existingAttempt = await prisma.loginAttempt.findUnique({
        where: { scopeKey },
      });

      if (existingAttempt?.lockedUntil && existingAttempt.lockedUntil > now) {
        return {
          ok: false,
          status: 429,
          error: 'Too many failed login attempts. Please try again later.',
        };
      }

      const staffUser = await prisma.staffUser.findUnique({
        where: { email: email.trim().toLowerCase() },
        include: {
          hotel: {
            select: {
              id: true,
              slug: true,
              name: true,
              city: true,
              timezone: true,
              bookingHoldMinutes: true,
              isActive: true,
            },
          },
        },
      });

      let passwordValid = false;
      if (staffUser) {
        passwordValid = await verifyPassword(password, staffUser.passwordHash);
      } else {
        await consumeDummyPasswordVerify(password);
      }

      if (!staffUser || !passwordValid || !staffUser.isActive || !staffUser.hotel.isActive) {
        const windowCutoff = new Date(now.getTime() - LOGIN_WINDOW_MS);
        const lockedUntil = new Date(now.getTime() + LOGIN_WINDOW_MS);
        const inWindow = existingAttempt && existingAttempt.windowStart > windowCutoff;
        const nextCount = inWindow ? existingAttempt.attemptCount + 1 : 1;
        const nextWindowStart = inWindow ? existingAttempt.windowStart : now;
        const nextLockedUntil = nextCount >= MAX_LOGIN_ATTEMPTS ? lockedUntil : null;

        await prisma.loginAttempt.upsert({
          where: { scopeKey },
          update: {
            attemptCount: nextCount,
            windowStart: nextWindowStart,
            lockedUntil: nextLockedUntil,
          },
          create: {
            scopeKey,
            attemptCount: 1,
            windowStart: now,
            lockedUntil: null,
          },
        });

        if (nextLockedUntil !== null) {
          return {
            ok: false,
            status: 429,
            error: 'Too many failed login attempts. Please try again later.',
          };
        }

        return {
          ok: false,
          status: 401,
          error: 'Invalid email or password',
        };
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashApiKey(rawToken);
      const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

      await prisma.$transaction(async (tx) => {
        if (existingAttempt) {
          await tx.loginAttempt.deleteMany({ where: { scopeKey } });
        }

        await tx.staffSession.deleteMany({
          where: {
            staffUserId: staffUser.id,
            expiresAt: { lt: now },
          },
        });

        await Promise.all([
          tx.staffUser.update({
            where: { id: staffUser.id },
            data: { lastLoginAt: now },
          }),
          tx.staffSession.create({
            data: {
              staffUserId: staffUser.id,
              hotelId: staffUser.hotel.id,
              tokenHash,
              expiresAt,
            },
          }),
        ]);
      }, DEFAULT_TX_OPTIONS);

      return {
        ok: true,
        rawToken,
        expiresAt,
        user: {
          id: staffUser.id,
          email: staffUser.email,
          name: staffUser.name,
          role: staffUser.role,
        },
        hotel: {
          id: staffUser.hotel.id,
          slug: staffUser.hotel.slug,
          name: staffUser.hotel.name,
          city: staffUser.hotel.city,
          timezone: staffUser.hotel.timezone,
          bookingHoldMinutes: staffUser.hotel.bookingHoldMinutes,
        },
      };
    },

    async logout(rawToken: string | null): Promise<void> {
      if (!rawToken) return;
      const tokenHash = hashApiKey(rawToken);
      await prisma.staffSession.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: getNow() },
      });
    },

    async listBookings(hotelId: string): Promise<DashboardBookingItem[]> {
      await releaseHoldsAndDispatch(hotelId, getNow());

      const rows = await prisma.booking.findMany({
        where: { hotelId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          guest: { select: { name: true, phone: true } },
          roomType: { select: { code: true, name: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        booking_ref: row.bookingRef,
        status: row.status,
        guest_name: row.guest.name,
        guest_phone: row.guest.phone,
        room_code: row.roomType.code,
        room_name: row.roomType.name,
        check_in_date: formatUtcDateIso(row.checkInDate),
        check_out_date: formatUtcDateIso(row.checkOutDate),
        nights: row.nights,
        rooms: row.roomsCount,
        guests: row.guestsCount,
        rate_per_night: paiseToRupees(row.ratePerNightPaise),
        total_before_tax: paiseToRupees(row.totalBeforeTaxPaise),
        tax_amount: paiseToRupees(row.taxPaise),
        total_amount: paiseToRupees(row.totalAmountPaise),
        currency: 'INR',
        hold_expires_at: row.holdExpiresAt ? row.holdExpiresAt.toISOString() : null,
        hold_released_at: row.holdReleasedAt ? row.holdReleasedAt.toISOString() : null,
        confirmed_at: row.confirmedAt ? row.confirmedAt.toISOString() : null,
        confirmed_by: row.confirmedBy,
        created_at: row.createdAt.toISOString(),
      }));
    },

    async confirmBooking(
      hotelId: string,
      bookingId: string,
      confirmedBy: string,
    ): Promise<ConfirmBookingResult> {
      const result = await bookingsService.confirmBookingByStaff(hotelId, bookingId, confirmedBy);
      if (!result.confirmed) {
        if (result.error === 'Booking not found') {
          return { status: 404, body: result };
        }
        return { status: 409, body: result };
      }
      return { status: 200, body: result };
    },

    async listHandoffs(hotelId: string): Promise<DashboardHandoffItem[]> {
      await releaseHoldsAndDispatch(hotelId, getNow());

      const rows = await prisma.handoff.findMany({
        where: { hotelId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          guest: { select: { name: true, phone: true } },
          booking: { select: { bookingRef: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        category: row.category,
        priority: row.priority,
        status: row.status,
        details: row.details,
        caller_name: row.callerName ?? row.guest?.name ?? null,
        caller_phone: row.callerPhone ?? row.guest?.phone ?? null,
        room_number: row.roomNumber,
        booking_ref: row.booking?.bookingRef ?? null,
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
      }));
    },

    async resolveHandoff(
      hotelId: string,
      handoffId: string,
    ): Promise<ResolveItemResult<DashboardHandoffItem>> {
      const existing = await prisma.handoff.findFirst({
        where: { id: handoffId, hotelId },
        include: {
          guest: { select: { name: true, phone: true } },
          booking: { select: { bookingRef: true } },
        },
      });

      if (!existing) {
        return { status: 404, body: { resolved: false, error: 'Handoff not found' } };
      }

      const updated =
        existing.status === 'RESOLVED'
          ? existing
          : await prisma.handoff.update({
              where: { id: existing.id },
              data: { status: 'RESOLVED' },
              include: {
                guest: { select: { name: true, phone: true } },
                booking: { select: { bookingRef: true } },
              },
            });

      return {
        status: 200,
        body: {
          resolved: true,
          item: {
            id: updated.id,
            category: updated.category,
            priority: updated.priority,
            status: updated.status,
            details: updated.details,
            caller_name: updated.callerName ?? updated.guest?.name ?? null,
            caller_phone: updated.callerPhone ?? updated.guest?.phone ?? null,
            room_number: updated.roomNumber,
            booking_ref: updated.booking?.bookingRef ?? null,
            created_at: updated.createdAt.toISOString(),
            updated_at: updated.updatedAt.toISOString(),
          },
        },
      };
    },

    async listServiceRequests(hotelId: string): Promise<DashboardServiceRequestItem[]> {
      const rows = await prisma.serviceRequest.findMany({
        where: { hotelId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          guest: { select: { name: true, phone: true } },
          booking: { select: { bookingRef: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        type: row.type,
        priority: row.priority,
        status: row.status,
        details: row.details,
        caller_name: row.callerName ?? row.guest?.name ?? null,
        caller_phone: row.callerPhone ?? row.guest?.phone ?? null,
        room_number: row.roomNumber,
        requested_for: row.requestedFor,
        booking_ref: row.booking?.bookingRef ?? null,
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
      }));
    },

    async resolveServiceRequest(
      hotelId: string,
      requestId: string,
    ): Promise<ResolveItemResult<DashboardServiceRequestItem>> {
      const existing = await prisma.serviceRequest.findFirst({
        where: { id: requestId, hotelId },
        include: {
          guest: { select: { name: true, phone: true } },
          booking: { select: { bookingRef: true } },
        },
      });

      if (!existing) {
        return { status: 404, body: { resolved: false, error: 'Service request not found' } };
      }

      if (existing.status === 'CANCELLED') {
        return {
          status: 409,
          body: { resolved: false, error: 'Cancelled service request cannot be resolved' },
        };
      }

      const updated =
        existing.status === 'COMPLETED'
          ? existing
          : await prisma.serviceRequest.update({
              where: { id: existing.id },
              data: { status: 'COMPLETED' },
              include: {
                guest: { select: { name: true, phone: true } },
                booking: { select: { bookingRef: true } },
              },
            });

      return {
        status: 200,
        body: {
          resolved: true,
          item: {
            id: updated.id,
            type: updated.type,
            priority: updated.priority,
            status: updated.status,
            details: updated.details,
            caller_name: updated.callerName ?? updated.guest?.name ?? null,
            caller_phone: updated.callerPhone ?? updated.guest?.phone ?? null,
            room_number: updated.roomNumber,
            requested_for: updated.requestedFor,
            booking_ref: updated.booking?.bookingRef ?? null,
            created_at: updated.createdAt.toISOString(),
            updated_at: updated.updatedAt.toISOString(),
          },
        },
      };
    },

    async listRates(
      hotelId: string,
      timeZone: string,
      startDate?: string,
      days = 14,
    ): Promise<DashboardRatesPayload> {
      const now = getNow();
      await releaseHoldsAndDispatch(hotelId, now);

      const resolvedStartIso = startDate ?? getTodayIsoInTimeZone(timeZone, now);
      const startUtc = parseIsoDateToUtc(resolvedStartIso);
      if (!startUtc) {
        throw new Error('Invalid start date for rates schedule');
      }

      const safeDays = Math.min(31, Math.max(1, days));
      const stayDates = getStayDates(startUtc, safeDays);

      const [roomTypes, dailyRows] = await Promise.all([
        prisma.roomType.findMany({
          where: { hotelId, isActive: true },
          orderBy: { code: 'asc' },
        }),
        prisma.roomDailyInventory.findMany({
          where: {
            hotelId,
            date: { in: stayDates },
          },
        }),
      ]);

      const byRoomAndIso = new Map(
        dailyRows.map((row) => [`${row.roomTypeId}:${formatUtcDateIso(row.date)}`, row]),
      );

      const rates: DashboardDailyRateItem[] = [];
      for (const date of stayDates) {
        const dateIso = formatUtcDateIso(date);
        for (const room of roomTypes) {
          const override = byRoomAndIso.get(`${room.id}:${dateIso}`);
          const totalRooms = override ? override.totalRooms : room.totalRooms;
          const bookedRooms = override ? override.bookedRooms : 0;

          rates.push({
            room_type_id: room.id,
            room_code: room.code,
            room_name: room.name,
            date: dateIso,
            rate: paiseToRupees(override ? override.ratePaise : room.baseRatePaise),
            floor_rate: paiseToRupees(override ? override.floorRatePaise : room.floorRatePaise),
            bargain_step: paiseToRupees(override ? override.stepPaise : room.bargainStepPaise),
            total_rooms: totalRooms,
            booked_rooms: bookedRooms,
            available_rooms: Math.max(0, totalRooms - bookedRooms),
            is_closed: override ? override.isClosed : false,
            has_override: Boolean(override),
          });
        }
      }

      return {
        start_date: resolvedStartIso,
        days: safeDays,
        room_types: roomTypes.map((room) => ({
          id: room.id,
          code: room.code,
          name: room.name,
          base_rate: paiseToRupees(room.baseRatePaise),
          floor_rate: paiseToRupees(room.floorRatePaise),
          bargain_step: paiseToRupees(room.bargainStepPaise),
          total_rooms: room.totalRooms,
          max_guests: room.maxGuests,
        })),
        rates,
      };
    },

    async updateRates(hotelId: string, input: UpdateRatesInput): Promise<UpdateRatesResult> {
      const ratePaise = rupeesToPaise(input.rate);
      const floorRatePaise = rupeesToPaise(input.floor_rate);
      const stepPaise = rupeesToPaise(input.bargain_step);

      if (floorRatePaise > ratePaise) {
        return {
          status: 400,
          body: { updated: false, error: 'Floor price cannot exceed room rate' },
        };
      }

      const startUtc = parseIsoDateToUtc(input.start_date);
      const endUtc = parseIsoDateToUtc(input.end_date ?? input.start_date);
      if (!startUtc || !endUtc) {
        return {
          status: 400,
          body: { updated: false, error: 'Invalid date range' },
        };
      }

      const daysCount =
        Math.round((endUtc.getTime() - startUtc.getTime()) / (24 * 60 * 60 * 1000)) + 1;
      if (daysCount < 1 || daysCount > 31) {
        return {
          status: 400,
          body: { updated: false, error: 'Date range must be between 1 and 31 days' },
        };
      }

      const targetDates = getStayDates(startUtc, daysCount);
      const now = getNow();
      const alertsToDispatch: string[] = [];

      try {
        const updatedItems = await prisma.$transaction<DashboardDailyRateItem[]>(async (tx) => {
          const roomType = await tx.roomType.findFirst({
            where: { id: input.room_type_id, hotelId, isActive: true },
          });

          if (!roomType) {
            throw new RateUpdateConflictError(404, 'Room type not found');
          }

          const releaseResult = await releaseExpiredBookingHolds(tx, hotelId, now);
          alertsToDispatch.push(...releaseResult.createdAlertIds);

          const valueRows = targetDates.map(
            (date) => Prisma.sql`(
              ${crypto.randomUUID()}::uuid,
              ${hotelId}::uuid,
              ${roomType.id}::uuid,
              ${formatUtcDateIso(date)}::date,
              ${input.total_rooms},
              0,
              ${ratePaise},
              ${floorRatePaise},
              ${stepPaise},
              ${input.is_closed},
              NOW(),
              NOW()
            )`,
          );

          const savedRows = await tx.$queryRaw<
            Array<{
              date: Date;
              totalRooms: number;
              bookedRooms: number;
              ratePaise: number;
              floorRatePaise: number;
              stepPaise: number;
              isClosed: boolean;
            }>
          >`
            INSERT INTO "RoomDailyInventory" (
              id,
              "hotelId",
              "roomTypeId",
              date,
              "totalRooms",
              "bookedRooms",
              "ratePaise",
              "floorRatePaise",
              "stepPaise",
              "isClosed",
              "createdAt",
              "updatedAt"
            )
            VALUES ${Prisma.join(valueRows)}
            ON CONFLICT ("roomTypeId", date)
            DO UPDATE SET
              "totalRooms" = EXCLUDED."totalRooms",
              "ratePaise" = EXCLUDED."ratePaise",
              "floorRatePaise" = EXCLUDED."floorRatePaise",
              "stepPaise" = EXCLUDED."stepPaise",
              "isClosed" = EXCLUDED."isClosed",
              "updatedAt" = NOW()
            RETURNING date, "totalRooms", "bookedRooms", "ratePaise", "floorRatePaise", "stepPaise", "isClosed"
          `;

          for (const row of savedRows) {
            if (row.totalRooms < row.bookedRooms) {
              throw new RateUpdateConflictError(
                409,
                `Availability (${String(row.totalRooms)}) cannot drop below rooms already booked (${String(row.bookedRooms)}) on ${formatUtcDateIso(row.date)}`,
              );
            }
          }

          return savedRows
            .sort((a, b) => a.date.getTime() - b.date.getTime())
            .map((row) => ({
              room_type_id: roomType.id,
              room_code: roomType.code,
              room_name: roomType.name,
              date: formatUtcDateIso(row.date),
              rate: paiseToRupees(row.ratePaise),
              floor_rate: paiseToRupees(row.floorRatePaise),
              bargain_step: paiseToRupees(row.stepPaise),
              total_rooms: row.totalRooms,
              booked_rooms: row.bookedRooms,
              available_rooms: Math.max(0, row.totalRooms - row.bookedRooms),
              is_closed: row.isClosed,
              has_override: true,
            }));
        }, DEFAULT_TX_OPTIONS);

        options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
        return { status: 200, body: { updated: true, rates: updatedItems } };
      } catch (err) {
        options.alertsService?.dispatchAlertsBestEffort(alertsToDispatch);
        if (err instanceof RateUpdateConflictError) {
          return { status: err.httpStatus, body: { updated: false, error: err.message } };
        }
        throw err;
      }
    },

    async listFaqs(hotelId: string): Promise<DashboardFaqsPayload> {
      const [hotel, faqs] = await Promise.all([
        prisma.hotel.findUniqueOrThrow({
          where: { id: hotelId },
          select: {
            name: true,
            city: true,
            timezone: true,
            checkInTime: true,
            checkOutTime: true,
          },
        }),
        prisma.hotelFaq.findMany({
          where: { hotelId },
          orderBy: { topic: 'asc' },
        }),
      ]);

      return {
        hotel_facts: {
          name: hotel.name,
          city: hotel.city,
          timezone: hotel.timezone,
          check_in_time: hotel.checkInTime,
          check_out_time: hotel.checkOutTime,
        },
        faqs: faqs.map((faq) => ({
          id: faq.id,
          topic: faq.topic,
          keywords: faq.keywords,
          question: faq.question,
          answer: faq.answer,
          is_active: faq.isActive,
          updated_at: faq.updatedAt.toISOString(),
        })),
      };
    },

    async createFaq(hotelId: string, input: UpsertFaqInput): Promise<SaveFaqResult> {
      try {
        const created = await prisma.hotelFaq.create({
          data: {
            hotelId,
            topic: input.topic,
            keywords: input.keywords,
            question: input.question,
            answer: input.answer,
            isActive: input.is_active,
          },
        });

        return {
          status: 201,
          body: {
            saved: true,
            faq: {
              id: created.id,
              topic: created.topic,
              keywords: created.keywords,
              question: created.question,
              answer: created.answer,
              is_active: created.isActive,
              updated_at: created.updatedAt.toISOString(),
            },
          },
        };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return {
            status: 409,
            body: { saved: false, error: `An FAQ with topic "${input.topic}" already exists` },
          };
        }
        throw err;
      }
    },

    async updateFaq(hotelId: string, faqId: string, input: UpsertFaqInput): Promise<SaveFaqResult> {
      const existing = await prisma.hotelFaq.findFirst({
        where: { id: faqId, hotelId },
        select: { id: true },
      });
      if (!existing) {
        return { status: 404, body: { saved: false, error: 'FAQ not found' } };
      }

      try {
        const updated = await prisma.hotelFaq.update({
          where: { id: existing.id },
          data: {
            topic: input.topic,
            keywords: input.keywords,
            question: input.question,
            answer: input.answer,
            isActive: input.is_active,
          },
        });

        return {
          status: 200,
          body: {
            saved: true,
            faq: {
              id: updated.id,
              topic: updated.topic,
              keywords: updated.keywords,
              question: updated.question,
              answer: updated.answer,
              is_active: updated.isActive,
              updated_at: updated.updatedAt.toISOString(),
            },
          },
        };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return {
            status: 409,
            body: { saved: false, error: `An FAQ with topic "${input.topic}" already exists` },
          };
        }
        throw err;
      }
    },

    async deleteFaq(hotelId: string, faqId: string): Promise<DeleteFaqResult> {
      const existing = await prisma.hotelFaq.findFirst({
        where: { id: faqId, hotelId },
        select: { id: true },
      });
      if (!existing) {
        return { status: 404, body: { deleted: false, error: 'FAQ not found' } };
      }

      await prisma.hotelFaq.delete({ where: { id: existing.id } });
      return { status: 200, body: { deleted: true } };
    },

    async listCalls(hotelId: string): Promise<DashboardCallTranscriptItem[]> {
      const rows = await prisma.callTranscript.findMany({
        where: { hotelId },
        orderBy: { callTime: 'desc' },
        take: 100,
        select: {
          id: true,
          bolnaCallId: true,
          status: true,
          callTime: true,
          durationSeconds: true,
          transcript: true,
          updatedAt: true,
        },
      });

      return rows.map((row) => ({
        id: row.id,
        bolna_call_id: row.bolnaCallId,
        status: row.status,
        call_time: row.callTime.toISOString(),
        duration_seconds: row.durationSeconds,
        transcript: maskPhonesInText(row.transcript),
        updated_at: row.updatedAt.toISOString(),
      }));
    },
  };
}
