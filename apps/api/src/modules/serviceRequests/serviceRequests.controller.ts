import type { Request, Response } from 'express';
import type { ZodType, ZodTypeDef } from 'zod';
import { getRequestHotel, type AuthenticatedHotel } from '../../middleware/auth';
import {
  complaintSchema,
  housekeepingSchema,
  restaurantSchema,
  taxiSchema,
  wakeupCallSchema,
} from './serviceRequests.schema';
import type { ServiceRequestResponse, ServiceRequestsService } from './serviceRequests.service';

export function createServiceRequestsController(service: ServiceRequestsService) {
  function handle<TOutput, TInput>(
    schema: ZodType<TOutput, ZodTypeDef, TInput>,
    runner: (hotel: AuthenticatedHotel, input: TOutput) => Promise<ServiceRequestResponse>,
  ) {
    return async (req: Request, res: Response): Promise<void> => {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? 'Invalid service request details';
        res.status(200).json({ error: message });
        return;
      }

      const hotel = getRequestHotel(req);
      const result = await runner(hotel, parsed.data);
      res.status(200).json(result);
    };
  }

  return {
    housekeeping: handle(housekeepingSchema, (h, d) => service.createHousekeeping(h, d)),
    wakeup: handle(wakeupCallSchema, (h, d) => service.createWakeupCall(h, d)),
    restaurant: handle(restaurantSchema, (h, d) => service.createRestaurantReservation(h, d)),
    taxi: handle(taxiSchema, (h, d) => service.createTaxiRequest(h, d)),
    complaint: handle(complaintSchema, (h, d) => service.createComplaint(h, d)),
  };
}
