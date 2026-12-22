import crypto from 'node:crypto';
import type { RoomsService, RoomType } from '../rooms/rooms.service';
import type { BargainInput, QuoteInput } from './quotes.schema';

export interface StoredQuote {
  room: RoomType;
  date: string;
  nights: number;
  guests: number;
  rooms: number;
  price: number;
}

export type QuoteResponse =
  | { quote_id: string; available: true; rate_per_night: number; breakfast: true }
  | { available: false }
  | { handoff: true; say: string }
  | { error: string };

export type BargainResponse = { rate_per_night: number; final: boolean } | { error: string };

export interface QuotesService {
  createQuote: (input: QuoteInput) => QuoteResponse;
  bargainQuote: (input: BargainInput) => BargainResponse;
  getQuote: (quoteId: string) => StoredQuote | undefined;
}

export function createQuotesService(roomsService: RoomsService): QuotesService {
  const quotes = new Map<string, StoredQuote>();

  return {
    createQuote(input: QuoteInput): QuoteResponse {
      const roomConfig = roomsService.getRoomConfig(input.room);
      if (!roomConfig) {
        return { error: 'Room type must be deluxe or suite' };
      }

      if (input.rooms > 5) {
        return { handoff: true, say: 'Group booking: the manager will call back' };
      }

      if (input.rooms > roomConfig.total) {
        return { available: false };
      }

      if (input.guests > roomConfig.maxGuests * input.rooms) {
        return { error: `Max ${String(roomConfig.maxGuests)} guests per room` };
      }

      const quoteId = crypto.randomUUID().slice(0, 8);
      quotes.set(quoteId, {
        room: roomConfig.type,
        date: input.date,
        nights: input.nights,
        guests: input.guests,
        rooms: input.rooms,
        price: roomConfig.rate,
      });

      return {
        quote_id: quoteId,
        available: true,
        rate_per_night: roomConfig.rate,
        breakfast: true,
      };
    },

    bargainQuote(input: BargainInput): BargainResponse {
      const quote = quotes.get(input.quote_id);
      if (!quote) {
        return { error: 'Get a quote first' };
      }

      const roomConfig = roomsService.getRoomConfig(quote.room);
      if (!roomConfig) {
        return { error: 'Get a quote first' };
      }

      quote.price = Math.max(roomConfig.floor, quote.price - roomConfig.step);
      return {
        rate_per_night: quote.price,
        final: quote.price === roomConfig.floor,
      };
    },

    getQuote(quoteId: string): StoredQuote | undefined {
      return quotes.get(quoteId);
    },
  };
}
