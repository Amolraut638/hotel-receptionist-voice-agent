import type { HandoffPriority, Prisma, PrismaClient, ServiceRequestType } from '@prisma/client';
import { getTodayIsoInTimeZone, validateCheckInAndStay } from '../../lib/dates';
import { DEFAULT_TX_OPTIONS } from '../../lib/prisma';
import type { AuthenticatedHotel } from '../../middleware/auth';
import { type AlertsService, enqueueServiceRequestAlert } from '../alerts/alerts.service';
import type {
  ComplaintInput,
  HousekeepingInput,
  RestaurantInput,
  TaxiInput,
  WakeupCallInput,
} from './serviceRequests.schema';

export type ServiceRequestResponse =
  | {
      saved: true;
      request_id: string;
      request_type: ServiceRequestType;
      priority: HandoffPriority;
      say: string;
    }
  | { error: string };

export interface ServiceRequestsServiceOptions {
  now?: () => Date;
  alertsService?: AlertsService;
}

export interface ServiceRequestsService {
  createHousekeeping: (
    hotel: AuthenticatedHotel,
    input: HousekeepingInput,
  ) => Promise<ServiceRequestResponse>;
  createWakeupCall: (
    hotel: AuthenticatedHotel,
    input: WakeupCallInput,
  ) => Promise<ServiceRequestResponse>;
  createRestaurantReservation: (
    hotel: AuthenticatedHotel,
    input: RestaurantInput,
  ) => Promise<ServiceRequestResponse>;
  createTaxiRequest: (
    hotel: AuthenticatedHotel,
    input: TaxiInput,
  ) => Promise<ServiceRequestResponse>;
  createComplaint: (
    hotel: AuthenticatedHotel,
    input: ComplaintInput,
  ) => Promise<ServiceRequestResponse>;
}

interface PersistRequestArgs {
  hotel: AuthenticatedHotel;
  type: ServiceRequestType;
  priority: HandoffPriority;
  details: string;
  name: string;
  phone: string;
  roomNo: string;
  requestedFor?: string;
  metadata?: Prisma.InputJsonValue;
  say: string;
}

export function createServiceRequestsService(
  prisma: PrismaClient,
  options: ServiceRequestsServiceOptions = {},
): ServiceRequestsService {
  const getNow = options.now ?? (() => new Date());

  async function persistRequest(args: PersistRequestArgs): Promise<ServiceRequestResponse> {
    const now = getNow();

    const { created, alertId } = await prisma.$transaction(async (tx) => {
      let guestId: string | null = null;
      if (args.phone.length > 0) {
        const guest = await tx.guest.upsert({
          where: {
            hotelId_phone: {
              hotelId: args.hotel.id,
              phone: args.phone,
            },
          },
          update: args.name.length > 0 ? { name: args.name } : {},
          create: {
            hotelId: args.hotel.id,
            name: args.name.length > 0 ? args.name : 'Guest',
            phone: args.phone,
          },
        });
        guestId = guest.id;
      }

      const createdRequest = await tx.serviceRequest.create({
        data: {
          hotelId: args.hotel.id,
          guestId,
          type: args.type,
          priority: args.priority,
          status: 'OPEN',
          details: args.details,
          callerName: args.name.length > 0 ? args.name : null,
          callerPhone: args.phone.length > 0 ? args.phone : null,
          roomNumber: args.roomNo.length > 0 ? args.roomNo : null,
          requestedFor: args.requestedFor ?? null,
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        },
      });

      const createdAlertId = await enqueueServiceRequestAlert(
        tx,
        {
          hotelId: args.hotel.id,
          hotelName: args.hotel.name,
          recipientEmail: args.hotel.alertEmail,
          serviceRequestId: createdRequest.id,
          requestType: createdRequest.type,
          priority: createdRequest.priority,
          details: createdRequest.details,
          callerPhone: createdRequest.callerPhone,
          roomNumber: createdRequest.roomNumber,
          requestedFor: createdRequest.requestedFor,
        },
        now,
      );

      return { created: createdRequest, alertId: createdAlertId };
    }, DEFAULT_TX_OPTIONS);

    options.alertsService?.dispatchAlertsBestEffort([alertId]);

    return {
      saved: true,
      request_id: created.id,
      request_type: created.type,
      priority: created.priority,
      say: args.say,
    };
  }

  function validateRequestedDate(hotel: AuthenticatedHotel, dateStr: string): string | null {
    const check = validateCheckInAndStay(dateStr, 1, hotel.timezone, getNow());
    return check.valid ? null : check.error;
  }

  return {
    async createHousekeeping(hotel, input) {
      return persistRequest({
        hotel,
        type: 'HOUSEKEEPING',
        priority: 'NORMAL',
        details: input.details,
        name: input.name,
        phone: input.phone,
        roomNo: input.room_no,
        say: 'Housekeeping request noted, NOT confirmed yet. Our housekeeping team will assist shortly.',
      });
    },

    async createWakeupCall(hotel, input) {
      const targetDate = input.date ?? getTodayIsoInTimeZone(hotel.timezone, getNow());
      const dateErr = validateRequestedDate(hotel, targetDate);
      if (dateErr) {
        return { error: dateErr };
      }

      const details = input.details
        ? `Wake-up call at ${input.wake_time} on ${targetDate}. Notes: ${input.details}`
        : `Wake-up call at ${input.wake_time} on ${targetDate}.`;

      return persistRequest({
        hotel,
        type: 'WAKE_UP_CALL',
        priority: 'NORMAL',
        details,
        name: input.name,
        phone: input.phone,
        roomNo: input.room_no,
        requestedFor: `${targetDate} ${input.wake_time}`,
        metadata: { date: targetDate, wake_time: input.wake_time },
        say: `Wake-up call request for ${input.wake_time} on ${targetDate} noted, NOT confirmed. Front desk will schedule it.`,
      });
    },

    async createRestaurantReservation(hotel, input) {
      const dateErr = validateRequestedDate(hotel, input.date);
      if (dateErr) {
        return { error: dateErr };
      }

      const details = `Restaurant table for ${String(input.party_size)} at ${input.reservation_time} on ${input.date}.${input.details ? ` Notes: ${input.details}` : ''}`;

      return persistRequest({
        hotel,
        type: 'RESTAURANT_RESERVATION',
        priority: 'NORMAL',
        details,
        name: input.name,
        phone: input.phone,
        roomNo: input.room_no,
        requestedFor: `${input.date} ${input.reservation_time}`,
        metadata: {
          date: input.date,
          reservation_time: input.reservation_time,
          party_size: input.party_size,
        },
        say: `Restaurant table request for ${String(input.party_size)} on ${input.date} at ${input.reservation_time} noted, NOT confirmed. The restaurant team will follow up.`,
      });
    },

    async createTaxiRequest(hotel, input) {
      const targetDate = input.date ?? getTodayIsoInTimeZone(hotel.timezone, getNow());
      const dateErr = validateRequestedDate(hotel, targetDate);
      if (dateErr) {
        return { error: dateErr };
      }

      const details = `Taxi from ${input.pickup_location} to ${input.destination} on ${targetDate} at ${input.pickup_time} (${String(input.passengers)} passenger(s)).${input.details ? ` Notes: ${input.details}` : ''}`;

      return persistRequest({
        hotel,
        type: 'TAXI',
        priority: 'NORMAL',
        details,
        name: input.name,
        phone: input.phone,
        roomNo: input.room_no,
        requestedFor: `${targetDate} ${input.pickup_time}`,
        metadata: {
          date: targetDate,
          pickup_time: input.pickup_time,
          pickup_location: input.pickup_location,
          destination: input.destination,
          passengers: input.passengers,
        },
        say: `Taxi request to ${input.destination} on ${targetDate} at ${input.pickup_time} noted, NOT confirmed. Our travel desk will call with details.`,
      });
    },

    async createComplaint(hotel, input) {
      return persistRequest({
        hotel,
        type: 'COMPLAINT',
        priority: 'HIGH',
        details: input.details,
        name: input.name,
        phone: input.phone,
        roomNo: input.room_no,
        metadata: { category: input.category },
        say: 'I am sorry for the inconvenience. I have logged your complaint as priority for our duty manager, who will follow up.',
      });
    },
  };
}
