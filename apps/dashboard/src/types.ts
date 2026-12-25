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
