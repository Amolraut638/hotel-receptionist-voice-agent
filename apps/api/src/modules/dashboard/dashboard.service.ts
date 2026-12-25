import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { hashApiKey } from '../../lib/apiKey';
import { formatUtcDateIso } from '../../lib/dates';
import { paiseToRupees } from '../../lib/money';
import { consumeDummyPasswordVerify, verifyPassword } from '../../lib/password';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import { SESSION_TTL_MS, type StaffSessionContext } from '../../middleware/staffAuth';
import type { AlertsService } from '../alerts/alerts.service';
import { releaseExpiredBookingHolds } from '../bookings/bookingHolds';
import type { BookingsService } from '../bookings/bookings.service';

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
  };
}
