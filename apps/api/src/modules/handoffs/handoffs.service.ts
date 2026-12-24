import type { HandoffPriority, PrismaClient } from '@prisma/client';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import type { HandoffInput } from './handoffs.schema';

export type HandoffResponse =
  | {
      saved: true;
      handoff_id: string;
      category: string;
      priority: HandoffPriority;
      say: string;
    }
  | { error: string };

export interface HandoffsService {
  createHandoff: (hotel: AuthenticatedHotel, input: HandoffInput) => Promise<HandoffResponse>;
}

const EMERGENCY_CATEGORIES = new Set(['emergency', 'medical_emergency']);
const HIGH_PRIORITY_CATEGORIES = new Set(['health', 'medical', 'complaint', 'group_booking']);

function classifyPriority(category: string): HandoffPriority {
  if (EMERGENCY_CATEGORIES.has(category)) {
    return 'URGENT';
  }
  if (HIGH_PRIORITY_CATEGORIES.has(category)) {
    return 'HIGH';
  }
  return 'NORMAL';
}

export function createHandoffsService(prisma: PrismaClient): HandoffsService {
  return {
    async createHandoff(hotel: AuthenticatedHotel, input: HandoffInput): Promise<HandoffResponse> {
      const priority = classifyPriority(input.category);

      const handoff = await prisma.$transaction(async (tx) => {
        let guestId: string | null = null;
        if (input.phone.length > 0) {
          const guest = await tx.guest.upsert({
            where: {
              hotelId_phone: {
                hotelId: hotel.id,
                phone: input.phone,
              },
            },
            update: input.name.length > 0 ? { name: input.name } : {},
            create: {
              hotelId: hotel.id,
              name: input.name.length > 0 ? input.name : 'Guest',
              phone: input.phone,
            },
          });
          guestId = guest.id;
        }

        return tx.handoff.create({
          data: {
            hotelId: hotel.id,
            guestId,
            category: input.category,
            priority,
            status: 'OPEN',
            details: input.details,
            callerName: input.name.length > 0 ? input.name : null,
            callerPhone: input.phone.length > 0 ? input.phone : null,
            roomNumber: input.room_no.length > 0 ? input.room_no : null,
          },
        });
      }, DEFAULT_TX_OPTIONS);

      const say = EMERGENCY_CATEGORIES.has(input.category)
        ? 'For an emergency, please dial 112 immediately. Passed to the team.'
        : 'Passed to the team';

      return {
        saved: true,
        handoff_id: handoff.id,
        category: handoff.category,
        priority: handoff.priority,
        say,
      };
    },
  };
}
