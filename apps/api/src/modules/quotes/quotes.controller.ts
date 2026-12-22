import type { Request, Response } from 'express';
import { bargainSchema, quoteSchema } from './quotes.schema';
import type { QuotesService } from './quotes.service';

export function createQuotesController(quotesService: QuotesService) {
  return {
    createQuote: (req: Request, res: Response): void => {
      const parsed = quoteSchema.safeParse(req.body);
      if (!parsed.success) {
        const hasRoomError = parsed.error.issues.some((issue) => issue.path[0] === 'room');
        res.status(200).json({
          error: hasRoomError
            ? 'Room type must be deluxe or suite'
            : 'Need date (YYYY-MM-DD), nights, guests and rooms',
        });
        return;
      }

      const result = quotesService.createQuote(parsed.data);
      res.status(200).json(result);
    },

    bargainQuote: (req: Request, res: Response): void => {
      const parsed = bargainSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(200).json({ error: 'Get a quote first' });
        return;
      }

      const result = quotesService.bargainQuote(parsed.data);
      res.status(200).json(result);
    },
  };
}
