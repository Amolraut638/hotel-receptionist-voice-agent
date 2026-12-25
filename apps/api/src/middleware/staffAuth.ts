import type { PrismaClient } from '@prisma/client';
import type { Request, RequestHandler } from 'express';
import { hashApiKey } from '../lib/apiKey';
import { asyncRoute } from './errors';

export const SESSION_COOKIE_NAME = 'hr_staff_session';
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface StaffSessionContext {
  sessionId: string;
  staffUserId: string;
  email: string;
  name: string;
  role: string;
  hotel: {
    id: string;
    slug: string;
    name: string;
    city: string;
    timezone: string;
    bookingHoldMinutes: number;
  };
}

export interface StaffAuthenticatedRequest extends Request {
  staff?: StaffSessionContext;
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const rawName = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawName) continue;
    try {
      result[rawName] = decodeURIComponent(rawValue);
    } catch {
      result[rawName] = rawValue;
    }
  }
  return result;
}

export function getSessionCookieToken(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.length >= 32 ? token : null;
}

export function isSecureCookieRequest(req: Request, nodeEnv?: string): boolean {
  return req.secure || nodeEnv === 'production';
}

export function getRequestStaff(req: Request): StaffSessionContext {
  const staffReq = req as StaffAuthenticatedRequest;
  if (!staffReq.staff) {
    throw new Error('Staff session context missing on request');
  }
  return staffReq.staff;
}

export function createStaffAuthMiddleware(
  prisma: PrismaClient,
  now: () => Date = () => new Date(),
): RequestHandler {
  return asyncRoute(async (req, res, next) => {
    const rawToken = getSessionCookieToken(req);
    if (!rawToken) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }

    const tokenHash = hashApiKey(rawToken);
    const currentNow = now();

    const session = await prisma.staffSession.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: currentNow },
        staffUser: { isActive: true },
        hotel: { isActive: true },
      },
      select: {
        id: true,
        staffUser: {
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
          },
        },
        hotel: {
          select: {
            id: true,
            slug: true,
            name: true,
            city: true,
            timezone: true,
            bookingHoldMinutes: true,
          },
        },
      },
    });

    if (!session) {
      res.status(401).json({ error: 'unauthorised' });
      return;
    }

    (req as StaffAuthenticatedRequest).staff = {
      sessionId: session.id,
      staffUserId: session.staffUser.id,
      email: session.staffUser.email,
      name: session.staffUser.name,
      role: session.staffUser.role,
      hotel: session.hotel,
    };

    next();
  });
}
