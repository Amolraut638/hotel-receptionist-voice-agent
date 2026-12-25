import { Prisma, type PrismaClient } from '@prisma/client';
import type { Logger } from '../../lib/logger';
import { maskPhonesInText } from '../../lib/phone';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { BolnaWebhookInput } from './bolna.schema';

const TERMINAL_STATUSES = new Set([
  'completed',
  'failed',
  'error',
  'stopped',
  'canceled',
  'cancelled',
  'busy',
  'no-answer',
]);

export type BolnaWebhookResult =
  | {
      status: 200;
      body: {
        ok: true;
        call_id: string;
        call_status: string;
        deduplicated: boolean;
      };
    }
  | {
      status: 404 | 409;
      body: { error: string };
    };

export interface BolnaWebhookServiceOptions {
  logger: Logger;
  now?: () => Date;
}

export interface BolnaWebhookService {
  ingestCallWebhook: (input: BolnaWebhookInput) => Promise<BolnaWebhookResult>;
}

function parseTimestamp(raw: string | null | undefined, fallback: Date): Date {
  if (!raw) return fallback;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function normalizeDurationSeconds(input: BolnaWebhookInput): number | null {
  const candidate = input.conversation_duration ?? input.telephony_data?.duration ?? null;
  if (candidate === null || !Number.isFinite(candidate) || candidate < 0) {
    return null;
  }
  return Math.round(candidate);
}

export function createBolnaWebhookService(
  prisma: PrismaClient,
  options: BolnaWebhookServiceOptions,
): BolnaWebhookService {
  const getNow = options.now ?? (() => new Date());

  return {
    async ingestCallWebhook(input: BolnaWebhookInput): Promise<BolnaWebhookResult> {
      const now = getNow();
      const hotel = await prisma.hotel.findFirst({
        where: {
          bolnaAgentId: input.agent_id,
          isActive: true,
        },
        select: { id: true },
      });

      if (!hotel) {
        options.logger.warn('Bolna webhook received for unmapped agent_id', {
          bolnaAgentId: input.agent_id,
        });
        return { status: 404, body: { error: 'unknown agent' } };
      }

      const normalizedStatus = input.status.trim().toLowerCase();
      const maskedTranscript = maskPhonesInText(input.transcript.trim());
      const durationSeconds = normalizeDurationSeconds(input);
      const callTime = parseTimestamp(input.created_at, now);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const outcome = await prisma.$transaction<{
            conflictHotel: boolean;
            deduplicated: boolean;
            storedStatus: string;
          }>(async (tx) => {
            const lockedRows = await tx.$queryRaw<
              Array<{
                id: string;
                hotelId: string;
                status: string;
                durationSeconds: number | null;
                transcript: string;
              }>
            >`
              SELECT id, "hotelId", status, "durationSeconds", transcript
              FROM "CallTranscript"
              WHERE "bolnaCallId" = ${input.id}
              FOR UPDATE
            `;

            const existing = lockedRows[0];
            if (!existing) {
              await tx.callTranscript.create({
                data: {
                  hotelId: hotel.id,
                  bolnaCallId: input.id,
                  bolnaAgentId: input.agent_id,
                  status: normalizedStatus,
                  callTime,
                  durationSeconds,
                  transcript: maskedTranscript,
                },
              });
              return { conflictHotel: false, deduplicated: false, storedStatus: normalizedStatus };
            }

            if (existing.hotelId !== hotel.id) {
              return { conflictHotel: true, deduplicated: false, storedStatus: existing.status };
            }

            // Do not let delayed non-terminal events overwrite a finished call transcript/duration.
            const existingTerminal = TERMINAL_STATUSES.has(existing.status);
            const incomingTerminal = TERMINAL_STATUSES.has(normalizedStatus);
            const nextStatus =
              existingTerminal && !incomingTerminal ? existing.status : normalizedStatus;
            const nextTranscript =
              maskedTranscript.length > 0 ? maskedTranscript : existing.transcript;
            const nextDuration =
              existingTerminal && !incomingTerminal
                ? existing.durationSeconds
                : (durationSeconds ?? existing.durationSeconds);

            await tx.callTranscript.update({
              where: { id: existing.id },
              data: {
                status: nextStatus,
                transcript: nextTranscript,
                durationSeconds: nextDuration,
              },
            });

            return { conflictHotel: false, deduplicated: true, storedStatus: nextStatus };
          }, DEFAULT_TX_OPTIONS);

          if (outcome.conflictHotel) {
            return { status: 409, body: { error: 'call id belongs to another hotel' } };
          }

          options.logger.info('Bolna call transcript saved', {
            bolnaCallId: input.id,
            hotelId: hotel.id,
            status: outcome.storedStatus,
            deduplicated: outcome.deduplicated,
          });

          return {
            status: 200,
            body: {
              ok: true,
              call_id: input.id,
              call_status: outcome.storedStatus,
              deduplicated: outcome.deduplicated,
            },
          };
        } catch (err) {
          if (
            attempt === 0 &&
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            continue;
          }
          throw err;
        }
      }

      throw new Error('Failed to ingest Bolna webhook after unique conflict retry');
    },
  };
}
