import { appendRequestRecord } from '../../lib/requestStore';
import type { HandoffInput } from './handoffs.schema';

export type HandoffResponse = { saved: true; say: string } | { error: string };

export interface HandoffsService {
  createHandoff: (input: HandoffInput) => HandoffResponse;
}

export function createHandoffsService(requestsLogPath: string): HandoffsService {
  return {
    createHandoff(input: HandoffInput): HandoffResponse {
      const record: Record<string, unknown> = {
        details: input.details,
        name: input.name,
        phone: input.phone,
        room_no: input.room_no,
      };
      if (input.category !== undefined) {
        record['category'] = input.category;
      }

      appendRequestRecord(requestsLogPath, 'handoff', record);

      return {
        saved: true,
        say: 'Passed to the team',
      };
    },
  };
}
