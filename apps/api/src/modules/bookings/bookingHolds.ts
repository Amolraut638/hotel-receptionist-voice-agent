import crypto from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { formatUtcDateIso, getStayDates } from '../../lib/dates';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import { buildHandoffAlertRecord } from '../alerts/alerts.service';

export type DbClient = PrismaClient | Prisma.TransactionClient;

interface ExpiredBookingRow {
  id: string;
  bookingRef: string;
  guestId: string;
  roomTypeId: string;
  checkInDate: Date;
  nights: number;
  roomsCount: number;
  guestName: string;
  guestPhone: string;
  roomCode: string;
  roomName: string;
  hotelName: string;
  hotelAlertEmail: string | null;
}

interface LockedInventoryRow {
  id: string;
  roomTypeId: string;
  date: Date;
  bookedRooms: number;
}

export interface ReleaseExpiredHoldsResult {
  releasedCount: number;
  releasedBookingIds: string[];
  createdAlertIds: string[];
}

function isPrismaClient(db: DbClient): db is PrismaClient {
  return '$transaction' in db && typeof db.$transaction === 'function';
}

async function releaseExpiredHoldsInTx(
  tx: Prisma.TransactionClient,
  hotelId: string,
  now: Date,
): Promise<ReleaseExpiredHoldsResult> {
  // FOR UPDATE OF b without SKIP LOCKED blocks concurrent transactions until commit;
  // in READ COMMITTED, waiting transactions re-check WHERE and get 0 rows after release.
  const expiredBookings = await tx.$queryRaw<ExpiredBookingRow[]>`
    SELECT b.id, b."bookingRef", b."guestId", b."roomTypeId", b."checkInDate", b.nights, b."roomsCount",
           g.name AS "guestName", g.phone AS "guestPhone",
           r.code AS "roomCode", r.name AS "roomName",
           h.name AS "hotelName", h."alertEmail" AS "hotelAlertEmail"
    FROM "Booking" b
    JOIN "Guest" g ON g.id = b."guestId"
    JOIN "RoomType" r ON r.id = b."roomTypeId"
    JOIN "Hotel" h ON h.id = b."hotelId"
    WHERE b."hotelId" = ${hotelId}::uuid
      AND b.status = 'REQUESTED'::"BookingStatus"
      AND b."holdReleasedAt" IS NULL
      AND b."holdExpiresAt" IS NOT NULL
      AND b."holdExpiresAt" <= ${now}
    ORDER BY b.id ASC
    FOR UPDATE OF b
  `;

  if (expiredBookings.length === 0) {
    return { releasedCount: 0, releasedBookingIds: [], createdAlertIds: [] };
  }

  const releaseByNightKey = new Map<
    string,
    { roomTypeId: string; date: Date; dateIso: string; roomsToRelease: number }
  >();

  for (const booking of expiredBookings) {
    const stayDates = getStayDates(booking.checkInDate, booking.nights);
    for (const date of stayDates) {
      const dateIso = formatUtcDateIso(date);
      const key = `${booking.roomTypeId}:${dateIso}`;
      const existing = releaseByNightKey.get(key);
      if (existing) {
        existing.roomsToRelease += booking.roomsCount;
      } else {
        releaseByNightKey.set(key, {
          roomTypeId: booking.roomTypeId,
          date,
          dateIso,
          roomsToRelease: booking.roomsCount,
        });
      }
    }
  }

  const targetNights = Array.from(releaseByNightKey.values()).sort((a, b) => {
    const roomCmp = a.roomTypeId.localeCompare(b.roomTypeId);
    return roomCmp !== 0 ? roomCmp : a.dateIso.localeCompare(b.dateIso);
  });

  if (targetNights.length > 0) {
    const pairPredicates = Prisma.join(
      targetNights.map(
        (night) =>
          Prisma.sql`("roomTypeId" = ${night.roomTypeId}::uuid AND date = ${night.dateIso}::date)`,
      ),
      ' OR ',
    );

    const lockedInventory = await tx.$queryRaw<LockedInventoryRow[]>`
      SELECT id, "roomTypeId", date, "bookedRooms"
      FROM "RoomDailyInventory"
      WHERE "hotelId" = ${hotelId}::uuid
        AND (${pairPredicates})
      ORDER BY "roomTypeId" ASC, date ASC
      FOR UPDATE
    `;

    const updates = lockedInventory
      .map((row) => {
        const key = `${row.roomTypeId}:${formatUtcDateIso(row.date)}`;
        const target = releaseByNightKey.get(key);
        if (!target || target.roomsToRelease <= 0) return null;

        const nextBookedRooms = Math.max(0, row.bookedRooms - target.roomsToRelease);
        if (nextBookedRooms === row.bookedRooms) return null;

        return tx.roomDailyInventory.update({
          where: { id: row.id },
          data: { bookedRooms: nextBookedRooms },
        });
      })
      .filter((promise): promise is NonNullable<typeof promise> => promise !== null);

    if (updates.length > 0) {
      await Promise.all(updates);
    }
  }

  const handoffRecords = expiredBookings.map((booking) => {
    const checkInIso = formatUtcDateIso(booking.checkInDate);
    const handoffId = crypto.randomUUID();
    const alertId = crypto.randomUUID();
    const details = `Booking hold ${booking.bookingRef} expired without staff confirmation (${String(booking.roomsCount)} ${booking.roomName} room(s), check-in ${checkInIso} for ${String(booking.nights)} night(s)); held rooms released.`;

    return {
      handoff: {
        id: handoffId,
        hotelId,
        guestId: booking.guestId,
        bookingId: booking.id,
        category: 'expired_hold',
        priority: 'NORMAL' as const,
        status: 'OPEN' as const,
        details,
        callerName: booking.guestName,
        callerPhone: booking.guestPhone,
        metadata: {
          booking_ref: booking.bookingRef,
          room: booking.roomCode,
          check_in_date: checkInIso,
          nights: booking.nights,
          rooms: booking.roomsCount,
        },
      },
      alert: {
        id: alertId,
        ...buildHandoffAlertRecord(
          {
            hotelId,
            hotelName: booking.hotelName,
            recipientEmail: booking.hotelAlertEmail,
            handoffId,
            category: 'expired_hold',
            priority: 'NORMAL',
            details,
            callerPhone: booking.guestPhone,
          },
          now,
        ),
      },
    };
  });

  const expiredIds = expiredBookings.map((booking) => booking.id);
  const createdAlertIds = handoffRecords
    .filter((item) => item.alert.status === 'PENDING')
    .map((item) => item.alert.id);

  const [updateResult] = await Promise.all([
    tx.booking.updateMany({
      where: {
        id: { in: expiredIds },
        hotelId,
        status: 'REQUESTED',
        holdReleasedAt: null,
      },
      data: {
        status: 'EXPIRED',
        holdReleasedAt: now,
      },
    }),
    tx.handoff.createMany({
      data: handoffRecords.map((item) => item.handoff),
    }),
  ]);

  await tx.staffAlert.createMany({
    data: handoffRecords.map((item) => item.alert),
  });

  return {
    releasedCount: updateResult.count,
    releasedBookingIds: expiredIds,
    createdAlertIds,
  };
}

export async function releaseExpiredBookingHolds(
  db: DbClient,
  hotelId: string,
  now: Date = new Date(),
): Promise<ReleaseExpiredHoldsResult> {
  if (isPrismaClient(db)) {
    const candidate = await db.booking.findFirst({
      where: {
        hotelId,
        status: 'REQUESTED',
        holdReleasedAt: null,
        holdExpiresAt: { not: null, lte: now },
      },
      select: { id: true },
    });
    if (!candidate) {
      return { releasedCount: 0, releasedBookingIds: [], createdAlertIds: [] };
    }

    return db.$transaction((tx) => releaseExpiredHoldsInTx(tx, hotelId, now), DEFAULT_TX_OPTIONS);
  }
  return releaseExpiredHoldsInTx(db, hotelId, now);
}
