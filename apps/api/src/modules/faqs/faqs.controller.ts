import type { Request, Response } from 'express';
import { getRequestHotel } from '../../middleware/auth';
import { faqSchema } from './faqs.schema';
import type { FaqsService } from './faqs.service';

export function createFaqsController(faqsService: FaqsService) {
  return {
    queryFaq: async (req: Request, res: Response): Promise<void> => {
      const parsed = faqSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Please provide a question';
        res.status(200).json({ error: message });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await faqsService.answerOrHandoff(hotel, parsed.data);
      res.status(200).json(result);
    },
  };
}
