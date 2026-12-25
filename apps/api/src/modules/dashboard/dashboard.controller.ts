import type { Request, Response } from 'express';
import {
  getRequestStaff,
  getSessionCookieToken,
  isSecureCookieRequest,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from '../../middleware/staffAuth';
import {
  listRatesQuerySchema,
  staffLoginSchema,
  updateRatesSchema,
  upsertFaqSchema,
  uuidParamSchema,
} from './dashboard.schema';
import type { DashboardService } from './dashboard.service';

export function createDashboardController(dashboardService: DashboardService, nodeEnv?: string) {
  return {
    login: async (req: Request, res: Response): Promise<void> => {
      const parsed = staffLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and password required' });
        return;
      }

      const result = await dashboardService.login(parsed.data.email, parsed.data.password);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      res.cookie(SESSION_COOKIE_NAME, result.rawToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureCookieRequest(req, nodeEnv),
        path: '/',
        maxAge: SESSION_TTL_MS,
      });

      res.status(200).json({
        authenticated: true,
        expires_at: result.expiresAt.toISOString(),
        user: result.user,
        hotel: result.hotel,
      });
    },

    logout: async (req: Request, res: Response): Promise<void> => {
      const token = getSessionCookieToken(req);
      await dashboardService.logout(token);
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureCookieRequest(req, nodeEnv),
        path: '/',
      });
      res.status(200).json({ ok: true });
    },

    me: (req: Request, res: Response): void => {
      const staff = getRequestStaff(req);
      res.status(200).json({
        authenticated: true,
        user: {
          id: staff.staffUserId,
          email: staff.email,
          name: staff.name,
          role: staff.role,
        },
        hotel: staff.hotel,
      });
    },

    listBookings: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const bookings = await dashboardService.listBookings(staff.hotel.id);
      res.status(200).json({ bookings });
    },

    confirmBooking: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const params = uuidParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ confirmed: false, error: 'Invalid booking identifier' });
        return;
      }

      const result = await dashboardService.confirmBooking(
        staff.hotel.id,
        params.data.id,
        staff.email,
      );
      res.status(result.status).json(result.body);
    },

    listHandoffs: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const handoffs = await dashboardService.listHandoffs(staff.hotel.id);
      res.status(200).json({ handoffs });
    },

    resolveHandoff: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const params = uuidParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ resolved: false, error: 'Invalid handoff identifier' });
        return;
      }

      const result = await dashboardService.resolveHandoff(staff.hotel.id, params.data.id);
      res.status(result.status).json(result.body);
    },

    listServiceRequests: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const service_requests = await dashboardService.listServiceRequests(staff.hotel.id);
      res.status(200).json({ service_requests });
    },

    resolveServiceRequest: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const params = uuidParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ resolved: false, error: 'Invalid service request identifier' });
        return;
      }

      const result = await dashboardService.resolveServiceRequest(staff.hotel.id, params.data.id);
      res.status(result.status).json(result.body);
    },

    listRates: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const parsed = listRatesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Invalid query parameters';
        res.status(400).json({ error: message });
        return;
      }

      const payload = await dashboardService.listRates(
        staff.hotel.id,
        staff.hotel.timezone,
        parsed.data.start_date,
        parsed.data.days,
      );
      res.status(200).json(payload);
    },

    updateRates: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const parsed = updateRatesSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Invalid rate update payload';
        res.status(400).json({ updated: false, error: message });
        return;
      }

      const result = await dashboardService.updateRates(staff.hotel.id, parsed.data);
      res.status(result.status).json(result.body);
    },

    listFaqs: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const payload = await dashboardService.listFaqs(staff.hotel.id);
      res.status(200).json(payload);
    },

    createFaq: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const parsed = upsertFaqSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Invalid FAQ payload';
        res.status(400).json({ saved: false, error: message });
        return;
      }

      const result = await dashboardService.createFaq(staff.hotel.id, parsed.data);
      res.status(result.status).json(result.body);
    },

    updateFaq: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const params = uuidParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ saved: false, error: 'Invalid FAQ identifier' });
        return;
      }

      const parsed = upsertFaqSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Invalid FAQ payload';
        res.status(400).json({ saved: false, error: message });
        return;
      }

      const result = await dashboardService.updateFaq(staff.hotel.id, params.data.id, parsed.data);
      res.status(result.status).json(result.body);
    },

    deleteFaq: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const params = uuidParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ deleted: false, error: 'Invalid FAQ identifier' });
        return;
      }

      const result = await dashboardService.deleteFaq(staff.hotel.id, params.data.id);
      res.status(result.status).json(result.body);
    },

    listCalls: async (req: Request, res: Response): Promise<void> => {
      const staff = getRequestStaff(req);
      const calls = await dashboardService.listCalls(staff.hotel.id);
      res.status(200).json({ calls });
    },
  };
}
