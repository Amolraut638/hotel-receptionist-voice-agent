import type { PrismaClient } from '@prisma/client';
import type { AlertsService, ProcessAlertsSummary } from '../alerts/alerts.service';
import { releaseExpiredBookingHolds } from '../bookings/bookingHolds';

export interface MaintenanceSummary {
  ok: true;
  ran_at: string;
  hotels_checked: number;
  holds_released: number;
  alerts: ProcessAlertsSummary;
}

export interface MaintenanceServiceOptions {
  now?: () => Date;
}

export interface MaintenanceService {
  runMaintenance: () => Promise<MaintenanceSummary>;
}

export function createMaintenanceService(
  prisma: PrismaClient,
  alertsService: AlertsService,
  options: MaintenanceServiceOptions = {},
): MaintenanceService {
  const getNow = options.now ?? (() => new Date());

  return {
    async runMaintenance(): Promise<MaintenanceSummary> {
      const now = getNow();

      const [hotelsChecked, hotelsWithExpiredHolds] = await Promise.all([
        prisma.hotel.count({ where: { isActive: true } }),
        prisma.booking.findMany({
          where: {
            status: 'REQUESTED',
            holdReleasedAt: null,
            holdExpiresAt: { not: null, lte: now },
            hotel: { isActive: true },
          },
          select: { hotelId: true },
          distinct: ['hotelId'],
        }),
      ]);

      let holdsReleased = 0;
      for (const entry of hotelsWithExpiredHolds) {
        const result = await releaseExpiredBookingHolds(prisma, entry.hotelId, now);
        holdsReleased += result.releasedCount;
      }

      const alerts = await alertsService.processPendingAlerts(now);

      return {
        ok: true,
        ran_at: now.toISOString(),
        hotels_checked: hotelsChecked,
        holds_released: holdsReleased,
        alerts,
      };
    },
  };
}
