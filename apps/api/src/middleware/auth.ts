import type { Hotel, PrismaClient } from '@prisma/client';
import type { Request, RequestHandler } from 'express';
import { hashApiKey, verifyApiKeyHash } from '../lib/apiKey';
import { asyncRoute } from './errors';

export type AuthenticatedHotel = Pick<
  Hotel,
  | 'id'
  | 'slug'
  | 'name'
  | 'city'
  | 'timezone'
  | 'checkInTime'
  | 'checkOutTime'
  | 'alertEmail'
  | 'taxEnabled'
  | 'taxLabel'
  | 'taxRateBps'
  | 'taxInclusive'
  | 'bookingHoldMinutes'
>;

export interface AuthenticatedRequest extends Request {
  hotel?: AuthenticatedHotel;
}

export function getRequestHotel(req: Request): AuthenticatedHotel {
  const authReq = req as AuthenticatedRequest;
  if (!authReq.hotel) {
    throw new Error('Authenticated hotel context missing on request');
  }
  return authReq.hotel;
}

export function createHotelAuthMiddleware(prisma: PrismaClient): RequestHandler {
  return asyncRoute(async (req, res, next) => {
    const provided = req.headers['x-api-key'];
    if (typeof provided !== 'string' || provided.length === 0) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }

    const candidateHash = hashApiKey(provided);
    const hotel = await prisma.hotel.findFirst({
      where: { apiKeyHash: candidateHash, isActive: true },
      select: {
        id: true,
        slug: true,
        name: true,
        city: true,
        timezone: true,
        checkInTime: true,
        checkOutTime: true,
        alertEmail: true,
        apiKeyHash: true,
        taxEnabled: true,
        taxLabel: true,
        taxRateBps: true,
        taxInclusive: true,
        bookingHoldMinutes: true,
      },
    });

    if (!hotel || !verifyApiKeyHash(provided, hotel.apiKeyHash)) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }

    (req as AuthenticatedRequest).hotel = {
      id: hotel.id,
      slug: hotel.slug,
      name: hotel.name,
      city: hotel.city,
      timezone: hotel.timezone,
      checkInTime: hotel.checkInTime,
      checkOutTime: hotel.checkOutTime,
      alertEmail: hotel.alertEmail,
      taxEnabled: hotel.taxEnabled,
      taxLabel: hotel.taxLabel,
      taxRateBps: hotel.taxRateBps,
      taxInclusive: hotel.taxInclusive,
      bookingHoldMinutes: hotel.bookingHoldMinutes,
    };
    next();
  });
}
