export type RoomType = 'deluxe' | 'suite';

export interface RoomConfig {
  type: RoomType;
  rate: number;
  floor: number;
  step: number;
  total: number;
  maxGuests: number;
}

// Sample rate card: floor must never be sent in API responses.
const SAMPLE_ROOMS: Record<RoomType, RoomConfig> = {
  deluxe: { type: 'deluxe', rate: 2800, floor: 2500, step: 150, total: 8, maxGuests: 2 },
  suite: { type: 'suite', rate: 4500, floor: 4000, step: 250, total: 3, maxGuests: 4 },
};

export interface RoomsService {
  getRoomConfig: (room: string) => RoomConfig | undefined;
}

export function createRoomsService(): RoomsService {
  return {
    getRoomConfig(room: string): RoomConfig | undefined {
      const normalized = room.toLowerCase();
      if (normalized === 'deluxe' || normalized === 'suite') {
        return SAMPLE_ROOMS[normalized];
      }
      return undefined;
    },
  };
}
