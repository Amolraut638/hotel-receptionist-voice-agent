export interface StaffUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface HotelSummary {
  id: string;
  slug: string;
  name: string;
  city: string;
  timezone: string;
  bookingHoldMinutes: number;
}

export interface SessionState {
  authenticated: true;
  user: StaffUser;
  hotel: HotelSummary;
}

export interface DashboardBooking {
  id: string;
  booking_ref: string;
  status: string;
  guest_name: string;
  guest_phone: string;
  room_code: string;
  room_name: string;
  check_in_date: string;
  check_out_date: string;
  nights: number;
  rooms: number;
  guests: number;
  rate_per_night: number;
  total_before_tax: number;
  tax_amount: number;
  total_amount: number;
  currency: 'INR';
  hold_expires_at: string | null;
  hold_released_at: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_at: string;
}

export interface DashboardHandoff {
  id: string;
  category: string;
  priority: string;
  status: string;
  details: string;
  caller_name: string | null;
  caller_phone: string | null;
  room_number: string | null;
  booking_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardServiceRequest {
  id: string;
  type: string;
  priority: string;
  status: string;
  details: string;
  caller_name: string | null;
  caller_phone: string | null;
  room_number: string | null;
  requested_for: string | null;
  booking_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardRoomTypeSummary {
  id: string;
  code: string;
  name: string;
  base_rate: number;
  floor_rate: number;
  bargain_step: number;
  total_rooms: number;
  max_guests: number;
}

export interface DashboardDailyRate {
  room_type_id: string;
  room_code: string;
  room_name: string;
  date: string;
  rate: number;
  floor_rate: number;
  bargain_step: number;
  total_rooms: number;
  booked_rooms: number;
  available_rooms: number;
  is_closed: boolean;
  has_override: boolean;
}

export interface DashboardRatesPayload {
  start_date: string;
  days: number;
  room_types: DashboardRoomTypeSummary[];
  rates: DashboardDailyRate[];
}

export interface UpdateRatesPayload {
  room_type_id: string;
  start_date: string;
  end_date?: string;
  rate: number;
  floor_rate: number;
  bargain_step: number;
  total_rooms: number;
  is_closed: boolean;
}

export interface DashboardFaq {
  id: string;
  topic: string;
  keywords: string[];
  question: string;
  answer: string;
  is_active: boolean;
  updated_at: string;
}

export interface DashboardFaqsPayload {
  hotel_facts: {
    name: string;
    city: string;
    timezone: string;
    check_in_time: string;
    check_out_time: string;
  };
  faqs: DashboardFaq[];
}

export interface UpsertFaqPayload {
  topic: string;
  keywords: string[];
  question: string;
  answer: string;
  is_active: boolean;
}

export interface DashboardCallTranscript {
  id: string;
  bolna_call_id: string;
  status: string;
  call_time: string;
  duration_seconds: number | null;
  transcript: string;
  updated_at: string;
}
