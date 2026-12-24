import type { Request, Response } from 'express';
import { getRequestHotel } from '../../middleware/auth';
import { bargainSchema, quoteSchema } from './quotes.schema';
import type { QuotesService } from './quotes.service';

export function createQuotesController(quotesService: QuotesService) {
  return {
    createQuote: async (req: Request, res: Response): Promise<void> => {
      const parsed = quoteSchema.safeParse(req.body);
      if (!parsed.success) {
        const hasRoomError = parsed.error.issues.some((issue) => issue.path[0] === 'room');
        res.status(200).json({
          error: hasRoomError
            ? 'Room type is required'
            : 'Need valid date (YYYY-MM-DD), nights (1-30), guests and rooms',
        });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await quotesService.createQuote(hotel, parsed.data);
      res.status(200).json(result);
    },

    bargainQuote: async (req: Request, res: Response): Promise<void> => {
      const parsed = bargainSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({ error: 'Get a quote first' });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await quotesService.bargainQuote(hotel, parsed.data);
      res.status(200).json(result);
    },
  };
}
