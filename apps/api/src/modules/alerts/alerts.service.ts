import {
  type HandoffPriority,
  Prisma,
  type PrismaClient,
  type ServiceRequestType,
  type StaffAlertStatus,
} from '@prisma/client';
import type { EmailSender } from '../../integrations/email/resend';
import { formatDateTimeInTimeZone } from '../../lib/dates';
import type { Logger } from '../../lib/logger';
import { maskPhone, maskPhonesInText } from '../../lib/phone';

const DEFAULT_MAX_ATTEMPTS = 5;
const STALE_LOCK_MS = 2 * 60 * 1000;
const BASE_BACKOFF_MS = 60 * 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
const CLAIM_BATCH_SIZE = 20;

export interface HandoffAlertInput {
  hotelId: string;
  hotelName: string;
  recipientEmail: string | null;
  handoffId: string;
  category: string;
  priority: HandoffPriority;
  details: string;
  callerPhone?: string | null;
  roomNumber?: string | null;
}

export interface ServiceRequestAlertInput {
  hotelId: string;
  hotelName: string;
  recipientEmail: string | null;
  serviceRequestId: string;
  requestType: ServiceRequestType;
  priority: HandoffPriority;
  details: string;
  callerPhone?: string | null;
  roomNumber?: string | null;
  requestedFor?: string | null;
  bookingRef?: string | null;
}

export interface BookingAlertInput {
  hotelId: string;
  hotelName: string;
  hotelTimezone: string;
  recipientEmail: string | null;
  bookingId: string;
  bookingRef: string;
  roomName: string;
  roomsCount: number;
  checkInDateIso: string;
  checkOutDateIso: string;
  nights: number;
  holdExpiresAt: Date;
  holdMinutes: number;
  callerPhone?: string | null;
}

interface ClaimedAlertRow {
  id: string;
  hotelId: string;
  recipientEmail: string | null;
  subject: string;
  bodyText: string;
  attempts: number;
  maxAttempts: number;
  hotelAlertEmail: string | null;
}

export interface ProcessAlertsSummary {
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface AlertsServiceOptions {
  logger: Logger;
  now?: () => Date;
}

export interface ProcessAlertsOptions {
  now?: Date;
  hotelId?: string;
}

export interface AlertsService {
  dispatchAlertsBestEffort: (alertIds: string[]) => void;
  processPendingAlerts: (opts?: ProcessAlertsOptions | Date) => Promise<ProcessAlertsSummary>;
  waitForIdle: () => Promise<void>;
}

function formatPriorityTag(priority: HandoffPriority): string {
  switch (priority) {
    case 'URGENT':
      return '[URGENT]';
    case 'HIGH':
      return '[HIGH PRIORITY]';
    default:
      return '[Action Needed]';
  }
}

function humanizeCode(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function sanitizeSummary(text: string): string {
  const masked = maskPhonesInText(text.replace(/\s+/g, ' ').trim());
  return masked.length > 260 ? `${masked.slice(0, 257)}...` : masked;
}

function buildMinimizedBody(params: {
  hotelName: string;
  sourceLabel: string;
  priority: HandoffPriority;
  details: string;
  callerPhone?: string | null;
  roomNumber?: string | null;
  requestedFor?: string | null;
  bookingRef?: string | null;
  holdExpiryText?: string | null;
}): string {
  const lines = [
    `Hotel: ${params.hotelName}`,
    `Priority: ${params.priority}`,
    `Type: ${params.sourceLabel}`,
  ];

  if (params.bookingRef) {
    lines.push(`Booking Ref: ${params.bookingRef}`);
  }
  if (params.holdExpiryText) {
    lines.push(`Hold Expires: ${params.holdExpiryText}`);
  }
  if (params.roomNumber) {
    lines.push(`Room: ${params.roomNumber}`);
  }
  if (params.requestedFor) {
    lines.push(`Requested For: ${params.requestedFor}`);
  }
  if (params.callerPhone) {
    lines.push(`Caller Phone (masked): ${maskPhone(params.callerPhone)}`);
  }

  lines.push(`Summary: ${sanitizeSummary(params.details)}`);
  lines.push('Open the hotel staff dashboard to view full caller details and respond.');
  return lines.join('\n');
}

function buildAlertData(params: {
  hotelId: string;
  hotelName: string;
  recipientEmail: string | null;
  bookingId?: string;
  handoffId?: string;
  serviceRequestId?: string;
  sourceLabel: string;
  priority: HandoffPriority;
  details: string;
  callerPhone?: string | null;
  roomNumber?: string | null;
  requestedFor?: string | null;
  bookingRef?: string | null;
  holdExpiryText?: string | null;
  now: Date;
}) {
  const normalizedRecipient = params.recipientEmail?.trim() || null;
  const tag = formatPriorityTag(params.priority);
  const subjectSuffix = params.bookingRef
    ? `${params.sourceLabel} (${params.bookingRef})`
    : params.roomNumber
      ? `${params.sourceLabel} (Room ${params.roomNumber})`
      : params.sourceLabel;

  const status: StaffAlertStatus = normalizedRecipient ? 'PENDING' : 'SKIPPED';

  return {
    hotelId: params.hotelId,
    bookingId: params.bookingId ?? null,
    handoffId: params.handoffId ?? null,
    serviceRequestId: params.serviceRequestId ?? null,
    recipientEmail: normalizedRecipient,
    priority: params.priority,
    status,
    subject: `${tag} ${params.hotelName} - ${subjectSuffix}`,
    bodyText: buildMinimizedBody(params),
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    nextAttemptAt: params.now,
    lastError: normalizedRecipient ? null : 'Hotel alertEmail is not configured',
  };
}

export function buildHandoffAlertRecord(input: HandoffAlertInput, now: Date = new Date()) {
  return buildAlertData({
    hotelId: input.hotelId,
    hotelName: input.hotelName,
    recipientEmail: input.recipientEmail,
    handoffId: input.handoffId,
    sourceLabel: humanizeCode(input.category),
    priority: input.priority,
    details: input.details,
    ...(input.callerPhone !== undefined ? { callerPhone: input.callerPhone } : {}),
    ...(input.roomNumber !== undefined ? { roomNumber: input.roomNumber } : {}),
    now,
  });
}

export async function enqueueHandoffAlert(
  tx: Prisma.TransactionClient,
  input: HandoffAlertInput,
  now: Date = new Date(),
): Promise<string> {
  const created = await tx.staffAlert.create({
    data: buildHandoffAlertRecord(input, now),
    select: { id: true },
  });
  return created.id;
}

export async function enqueueServiceRequestAlert(
  tx: Prisma.TransactionClient,
  input: ServiceRequestAlertInput,
  now: Date = new Date(),
): Promise<string> {
  const created = await tx.staffAlert.create({
    data: buildAlertData({
      hotelId: input.hotelId,
      hotelName: input.hotelName,
      recipientEmail: input.recipientEmail,
      serviceRequestId: input.serviceRequestId,
      sourceLabel: humanizeCode(input.requestType),
      priority: input.priority,
      details: input.details,
      ...(input.callerPhone !== undefined ? { callerPhone: input.callerPhone } : {}),
      ...(input.roomNumber !== undefined ? { roomNumber: input.roomNumber } : {}),
      ...(input.requestedFor !== undefined ? { requestedFor: input.requestedFor } : {}),
      ...(input.bookingRef !== undefined ? { bookingRef: input.bookingRef } : {}),
      now,
    }),
    select: { id: true },
  });
  return created.id;
}

export async function enqueueBookingAlert(
  tx: Prisma.TransactionClient,
  input: BookingAlertInput,
  now: Date = new Date(),
): Promise<string> {
  const holdExpiryText = `${formatDateTimeInTimeZone(input.holdExpiresAt, input.hotelTimezone)} (${String(input.holdMinutes)} min)`;
  const details = `Act before hold expires: ${String(input.roomsCount)} ${input.roomName} room(s), ${input.checkInDateIso} to ${input.checkOutDateIso} (${String(input.nights)} night(s)).`;

  const created = await tx.staffAlert.create({
    data: buildAlertData({
      hotelId: input.hotelId,
      hotelName: input.hotelName,
      recipientEmail: input.recipientEmail,
      bookingId: input.bookingId,
      sourceLabel: 'Booking Request',
      priority: 'HIGH',
      details,
      bookingRef: input.bookingRef,
      holdExpiryText,
      ...(input.callerPhone !== undefined ? { callerPhone: input.callerPhone } : {}),
      now,
    }),
    select: { id: true },
  });
  return created.id;
}

export function calculateBackoffMs(attemptNumber: number, retryAfterMs?: number): number {
  const expMinutes = Math.min(60, Math.pow(4, Math.max(0, attemptNumber - 1)));
  const baseMs = Math.min(MAX_BACKOFF_MS, expMinutes * BASE_BACKOFF_MS);
  return retryAfterMs !== undefined ? Math.max(baseMs, retryAfterMs) : baseMs;
}

export function createAlertsService(
  prisma: PrismaClient,
  emailSender: EmailSender,
  options: AlertsServiceOptions,
): AlertsService {
  const getNow = options.now ?? (() => new Date());
  const inFlight = new Set<Promise<void>>();

  async function claimAlerts(
    now: Date,
    filter?: { alertIds?: string[]; hotelId?: string },
  ): Promise<ClaimedAlertRow[]> {
    const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
    const idFilter =
      filter?.alertIds && filter.alertIds.length > 0
        ? Prisma.sql`AND a.id = ANY(${filter.alertIds}::uuid[])`
        : Prisma.empty;
    const hotelFilter = filter?.hotelId
      ? Prisma.sql`AND a."hotelId" = ${filter.hotelId}::uuid`
      : Prisma.empty;

    return prisma.$queryRaw<ClaimedAlertRow[]>`
      WITH due AS (
        SELECT a.id
        FROM "StaffAlert" a
        WHERE a.attempts < a."maxAttempts"
          ${idFilter}
          ${hotelFilter}
          AND (
            (a.status IN ('PENDING'::"StaffAlertStatus", 'FAILED'::"StaffAlertStatus") AND a."nextAttemptAt" <= ${now})
            OR (a.status = 'SENDING'::"StaffAlertStatus" AND a."lockedAt" IS NOT NULL AND a."lockedAt" <= ${staleBefore})
          )
        ORDER BY
          CASE a.priority
            WHEN 'URGENT' THEN 0
            WHEN 'HIGH' THEN 1
            WHEN 'NORMAL' THEN 2
            ELSE 3
          END ASC,
          a."nextAttemptAt" ASC
        LIMIT ${CLAIM_BATCH_SIZE}
        FOR UPDATE OF a SKIP LOCKED
      )
      UPDATE "StaffAlert" a
      SET status = 'SENDING'::"StaffAlertStatus",
          "lockedAt" = ${now},
          attempts = a.attempts + 1,
          "updatedAt" = ${now}
      FROM due, "Hotel" h
      WHERE a.id = due.id
        AND h.id = a."hotelId"
      RETURNING
        a.id,
        a."hotelId",
        a."recipientEmail",
        a.subject,
        a."bodyText",
        a.attempts,
        a."maxAttempts",
        h."alertEmail" AS "hotelAlertEmail"
    `;
  }

  async function deliverClaimed(
    claimed: ClaimedAlertRow[],
    nowOverride?: Date,
  ): Promise<ProcessAlertsSummary> {
    const summary: ProcessAlertsSummary = {
      claimed: claimed.length,
      sent: 0,
      failed: 0,
      skipped: 0,
    };

    for (const alert of claimed) {
      // Strictly send only to this alert's own hotel's configured alertEmail.
      const to = alert.hotelAlertEmail?.trim() || null;
      if (!to) {
        await prisma.staffAlert.update({
          where: { id: alert.id },
          data: {
            status: 'SKIPPED',
            lockedAt: null,
            lastError: 'Hotel alertEmail is not configured',
          },
        });
        summary.skipped += 1;
        continue;
      }

      const result = await emailSender.sendEmail({
        to,
        subject: alert.subject,
        text: alert.bodyText,
        idempotencyKey: `staff-alert-${alert.id}`,
      });

      const finishNow = nowOverride ?? getNow();
      if (result.ok) {
        await prisma.staffAlert.update({
          where: { id: alert.id },
          data: {
            recipientEmail: to,
            status: 'SENT',
            sentAt: finishNow,
            lockedAt: null,
            providerMessageId: result.messageId,
            lastError: null,
          },
        });
        summary.sent += 1;
      } else {
        const exhausted = !result.retryable || alert.attempts >= alert.maxAttempts;
        const backoffMs = calculateBackoffMs(alert.attempts, result.retryAfterMs);
        await prisma.staffAlert.update({
          where: { id: alert.id },
          data: {
            recipientEmail: to,
            status: 'FAILED',
            lockedAt: null,
            attempts: exhausted ? alert.maxAttempts : alert.attempts,
            nextAttemptAt: new Date(finishNow.getTime() + backoffMs),
            lastError: result.error.slice(0, 500),
          },
        });
        summary.failed += 1;
        options.logger.warn('Staff alert email send failed', {
          alertId: alert.id,
          hotelId: alert.hotelId,
          attempts: alert.attempts,
          exhausted,
          error: result.error,
        });
      }
    }

    return summary;
  }

  return {
    dispatchAlertsBestEffort(alertIds: string[]): void {
      if (alertIds.length === 0) return;

      const task = (async () => {
        try {
          const claimed = await claimAlerts(getNow(), { alertIds });
          if (claimed.length > 0) {
            await deliverClaimed(claimed);
          }
        } catch (err) {
          options.logger.error('Background staff alert dispatch error', {
            message: err instanceof Error ? err.message : 'Unknown dispatch error',
          });
        }
      })();

      inFlight.add(task);
      void task.finally(() => {
        inFlight.delete(task);
      });
    },

    async processPendingAlerts(opts?: ProcessAlertsOptions | Date): Promise<ProcessAlertsSummary> {
      const resolved = opts instanceof Date ? { now: opts } : (opts ?? {});
      const now = resolved.now ?? getNow();
      const total: ProcessAlertsSummary = { claimed: 0, sent: 0, failed: 0, skipped: 0 };

      for (let batch = 0; batch < 10; batch += 1) {
        const claimed = await claimAlerts(
          now,
          resolved.hotelId ? { hotelId: resolved.hotelId } : undefined,
        );
        if (claimed.length === 0) {
          break;
        }
        const batchResult = await deliverClaimed(claimed, resolved.now);
        total.claimed += batchResult.claimed;
        total.sent += batchResult.sent;
        total.failed += batchResult.failed;
        total.skipped += batchResult.skipped;

        if (claimed.length < CLAIM_BATCH_SIZE) {
          break;
        }
      }

      return total;
    },

    async waitForIdle(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.all(Array.from(inFlight));
      }
    },
  };
}
