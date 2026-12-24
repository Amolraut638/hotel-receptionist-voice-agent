import type { Prisma, PrismaClient, RoomType } from '@prisma/client';
import { formatUtcDateIso } from '../../lib/dates';

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface NightInventorySnapshot {
  date: Date;
  dateIso: string;
  totalRooms: number;
  bookedRooms: number;
  availableRooms: number;
  ratePaise: number;
  floorRatePaise: number;
  stepPaise: number;
  isClosed: boolean;
  hasRow: boolean;
}

export interface StayPricingSummary {
  nights: NightInventorySnapshot[];
  allAvailable: boolean;
  rackPerNightPaise: number;
  floorPerNightPaise: number;
  stepPerNightPaise: number;
}

export interface RoomsService {
  getActiveRoomType: (hotelId: string, code: string, db?: DbClient) => Promise<RoomType | null>;
  listActiveRoomCodes: (hotelId: string, db?: DbClient) => Promise<string[]>;
  evaluateStayAvailability: (
    hotelId: string,
    roomType: RoomType,
    stayDates: Date[],
    roomsCount: number,
    db?: DbClient,
  ) => Promise<StayPricingSummary>;
}

export function createRoomsService(prisma: PrismaClient): RoomsService {
  return {
    async getActiveRoomType(
      hotelId: string,
      code: string,
      db: DbClient = prisma,
    ): Promise<RoomType | null> {
      return db.roomType.findFirst({
        where: {
          hotelId,
          code: code.trim().toLowerCase(),
          isActive: true,
        },
      });
    },

    async listActiveRoomCodes(hotelId: string, db: DbClient = prisma): Promise<string[]> {
      const rooms = await db.roomType.findMany({
        where: { hotelId, isActive: true },
        select: { code: true },
        orderBy: { code: 'asc' },
      });
      return rooms.map((room) => room.code);
    },

    async evaluateStayAvailability(
      hotelId: string,
      roomType: RoomType,
      stayDates: Date[],
      roomsCount: number,
      db: DbClient = prisma,
    ): Promise<StayPricingSummary> {
      const existingRows = await db.roomDailyInventory.findMany({
        where: {
          hotelId,
          roomTypeId: roomType.id,
          date: { in: stayDates },
        },
      });

      const byIso = new Map(existingRows.map((row) => [formatUtcDateIso(row.date), row]));
      let rackSumPaise = 0;
      let floorSumPaise = 0;
      let stepSumPaise = 0;
      let allAvailable = true;

      const nights: NightInventorySnapshot[] = stayDates.map((date) => {
        const dateIso = formatUtcDateIso(date);
        const row = byIso.get(dateIso);
        const totalRooms = row ? row.totalRooms : roomType.totalRooms;
        const bookedRooms = row ? row.bookedRooms : 0;
        const availableRooms = Math.max(0, totalRooms - bookedRooms);
        const isClosed = row ? row.isClosed : false;
        const ratePaise = row ? row.ratePaise : roomType.baseRatePaise;
        const floorRatePaise = row ? row.floorRatePaise : roomType.floorRatePaise;
        const stepPaise = row ? row.stepPaise : roomType.bargainStepPaise;

        if (isClosed || availableRooms < roomsCount) {
          allAvailable = false;
        }

        rackSumPaise += ratePaise;
        floorSumPaise += floorRatePaise;
        stepSumPaise += stepPaise;

        return {
          date,
          dateIso,
          totalRooms,
          bookedRooms,
          availableRooms,
          ratePaise,
          floorRatePaise,
          stepPaise,
          isClosed,
          hasRow: Boolean(row),
        };
      });

      const count = Math.max(1, nights.length);
      const floorPerNightPaise = Math.ceil(floorSumPaise / count);
      const rackPerNightPaise = Math.max(floorPerNightPaise, Math.round(rackSumPaise / count));
      const stepPerNightPaise = Math.max(100, Math.round(stepSumPaise / count));

      return {
        nights,
        allAvailable,
        rackPerNightPaise,
        floorPerNightPaise,
        stepPerNightPaise,
      };
    },
  };
}
