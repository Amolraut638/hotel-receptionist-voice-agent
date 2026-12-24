import type { PrismaClient } from '@prisma/client';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import { type AlertsService, enqueueHandoffAlert } from '../alerts/alerts.service';
import type { FaqInput } from './faqs.schema';

export type FaqResponse =
  | {
      found: true;
      topic: string;
      answer: string;
      hotel: string;
      say: string;
    }
  | {
      found: false;
      handoff: true;
      saved: true;
      handoff_id: string;
      emergency?: true;
      health_handoff?: true;
      say: string;
    };

export interface FaqsServiceOptions {
  alertsService?: AlertsService;
  now?: () => Date;
}

export interface FaqsService {
  answerOrHandoff: (hotel: AuthenticatedHotel, input: FaqInput) => Promise<FaqResponse>;
}

const EMERGENCY_TERMS = [
  'ambulance',
  'heart attack',
  'chest pain',
  'not breathing',
  'unconscious',
  'bleeding',
  'emergency',
  'accident',
  'fainted',
];

const HEALTH_TERMS = [
  'doctor',
  'medicine',
  'tablet',
  'fever',
  'bukhar',
  'dawai',
  'tabiyat',
  'allergy',
  'allergic',
  'sick',
  'ill',
  'medical',
  'hospital',
  'pharmacy',
  'painkiller',
  'first aid',
];

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'at',
  'be',
  'can',
  'do',
  'does',
  'for',
  'from',
  'hai',
  'have',
  'hello',
  'hotel',
  'how',
  'i',
  'in',
  'is',
  'it',
  'ka',
  'ke',
  'ki',
  'kya',
  'me',
  'milega',
  'my',
  'of',
  'on',
  'or',
  'please',
  'resort',
  'tell',
  'the',
  'there',
  'time',
  'timings',
  'to',
  'we',
  'what',
  'when',
  'where',
  'you',
  'your',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word));
}

function containsAnyPhrase(normalizedText: string, phrases: string[]): boolean {
  return phrases.some((phrase) => normalizedText.includes(phrase));
}

export function createFaqsService(
  prisma: PrismaClient,
  options: FaqsServiceOptions = {},
): FaqsService {
  const getNow = options.now ?? (() => new Date());

  async function createFaqHandoff(
    hotel: AuthenticatedHotel,
    input: FaqInput,
    category: 'emergency' | 'health' | 'faq_missing',
    priority: 'URGENT' | 'HIGH' | 'NORMAL',
  ): Promise<string> {
    const now = getNow();
    const details = `Caller question: ${input.question}`;

    const { handoff, alertId } = await prisma.$transaction(async (tx) => {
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

      const createdHandoff = await tx.handoff.create({
        data: {
          hotelId: hotel.id,
          guestId,
          category,
          priority,
          status: 'OPEN',
          details,
          callerName: input.name.length > 0 ? input.name : null,
          callerPhone: input.phone.length > 0 ? input.phone : null,
          metadata: { question: input.question },
        },
      });

      const createdAlertId = await enqueueHandoffAlert(
        tx,
        {
          hotelId: hotel.id,
          hotelName: hotel.name,
          recipientEmail: hotel.alertEmail,
          handoffId: createdHandoff.id,
          category,
          priority,
          details,
          callerPhone: createdHandoff.callerPhone,
        },
        now,
      );

      return { handoff: createdHandoff, alertId: createdAlertId };
    }, DEFAULT_TX_OPTIONS);

    options.alertsService?.dispatchAlertsBestEffort([alertId]);

    return handoff.id;
  }

  return {
    async answerOrHandoff(hotel: AuthenticatedHotel, input: FaqInput): Promise<FaqResponse> {
      const normalizedQuestion = input.question.toLowerCase();

      if (containsAnyPhrase(normalizedQuestion, EMERGENCY_TERMS)) {
        const handoffId = await createFaqHandoff(hotel, input, 'emergency', 'URGENT');
        return {
          found: false,
          handoff: true,
          saved: true,
          handoff_id: handoffId,
          emergency: true,
          say: 'For an emergency, please dial 112 immediately. I have alerted our team.',
        };
      }

      if (containsAnyPhrase(normalizedQuestion, HEALTH_TERMS)) {
        const handoffId = await createFaqHandoff(hotel, input, 'health', 'HIGH');
        return {
          found: false,
          handoff: true,
          saved: true,
          handoff_id: handoffId,
          health_handoff: true,
          say: 'I cannot answer health or medical questions. Passed to our team so a staff member can help you.',
        };
      }

      const [faqs, roomTypes] = await Promise.all([
        prisma.hotelFaq.findMany({
          where: { hotelId: hotel.id, isActive: true },
        }),
        prisma.roomType.findMany({
          where: { hotelId: hotel.id, isActive: true },
          select: { code: true, name: true, maxGuests: true, breakfastIncluded: true },
          orderBy: { code: 'asc' },
        }),
      ]);

      // 1. Score explicit per-hotel FAQs stored in the database first.
      const queryTokens = new Set(tokenize(normalizedQuestion));
      let bestFaq: { topic: string; answer: string; score: number } | null = null;

      for (const faq of faqs) {
        let score = 0;
        const normalizedTopic = faq.topic.toLowerCase().replace(/_/g, ' ');
        if (normalizedQuestion.includes(normalizedTopic)) {
          score += 5;
        }
        for (const keyword of faq.keywords) {
          const kw = keyword.toLowerCase();
          if (kw.length >= 2 && normalizedQuestion.includes(kw)) {
            score += 4;
          }
        }
        const faqTokens = new Set(tokenize(`${faq.topic.replace(/_/g, ' ')} ${faq.question}`));
        for (const token of queryTokens) {
          if (faqTokens.has(token)) {
            score += 2;
          }
        }

        if (score >= 4 && (!bestFaq || score > bestFaq.score)) {
          bestFaq = { topic: faq.topic, answer: faq.answer, score };
        }
      }

      if (bestFaq) {
        return {
          found: true,
          topic: bestFaq.topic,
          answer: bestFaq.answer,
          hotel: hotel.name,
          say: bestFaq.answer,
        };
      }

      // 2. Check structured hotel facts stored directly on Hotel & RoomType rows.
      if (
        normalizedQuestion.includes('check-in') ||
        normalizedQuestion.includes('check in') ||
        normalizedQuestion.includes('checkin') ||
        normalizedQuestion.includes('check-out') ||
        normalizedQuestion.includes('check out') ||
        normalizedQuestion.includes('checkout')
      ) {
        const answer = `Check-in at ${hotel.name} is ${hotel.checkInTime} and check-out is ${hotel.checkOutTime} (${hotel.timezone}).`;
        return {
          found: true,
          topic: 'check_in_out',
          answer,
          hotel: hotel.name,
          say: answer,
        };
      }

      if (
        normalizedQuestion.includes('room type') ||
        normalizedQuestion.includes('room types') ||
        normalizedQuestion.includes('which room') ||
        normalizedQuestion.includes('rooms do you have') ||
        normalizedQuestion.includes('room capacity') ||
        normalizedQuestion.includes('how many guests')
      ) {
        if (roomTypes.length > 0) {
          const summary = roomTypes
            .map((r) => `${r.name} (${r.code}, up to ${String(r.maxGuests)} guests)`)
            .join('; ');
          const answer = `${hotel.name} offers: ${summary}.`;
          return {
            found: true,
            topic: 'room_types',
            answer,
            hotel: hotel.name,
            say: answer,
          };
        }
      }

      if (
        normalizedQuestion.includes('city') ||
        normalizedQuestion.includes('located') ||
        normalizedQuestion.includes('location') ||
        normalizedQuestion.includes('where is')
      ) {
        const answer = `${hotel.name} is located in ${hotel.city}.`;
        return {
          found: true,
          topic: 'location',
          answer,
          hotel: hotel.name,
          say: answer,
        };
      }

      // 3. Missing answer: never invent facts; hand off to staff.
      const handoffId = await createFaqHandoff(hotel, input, 'faq_missing', 'NORMAL');
      return {
        found: false,
        handoff: true,
        saved: true,
        handoff_id: handoffId,
        say: 'I do not have confirmed details on that. Passed to our team so a staff member can call you back.',
      };
    },
  };
}
