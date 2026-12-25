import type {
  DashboardBooking,
  DashboardCallTranscript,
  DashboardDailyRate,
  DashboardFaq,
  DashboardFaqsPayload,
  DashboardHandoff,
  DashboardRatesPayload,
  DashboardServiceRequest,
  SessionState,
  UpdateRatesPayload,
  UpsertFaqPayload,
} from './types';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    credentials: 'include',
    ...init,
    headers,
  });

  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof payload.error === 'string'
        ? payload.error
        : `Request failed (${String(response.status)})`,
    );
  }

  return payload;
}

export function loginStaff(email: string, password: string): Promise<SessionState> {
  return requestJson<SessionState>('/api/dashboard/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function logoutStaff(): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/dashboard/auth/logout', {
    method: 'POST',
  });
}

export function fetchCurrentSession(signal?: AbortSignal): Promise<SessionState> {
  return requestJson<SessionState>('/api/dashboard/auth/me', signal ? { signal } : undefined);
}

export async function fetchBookings(): Promise<DashboardBooking[]> {
  const data = await requestJson<{ bookings: DashboardBooking[] }>('/api/dashboard/bookings');
  return data.bookings;
}

export function confirmBooking(
  id: string,
): Promise<{ confirmed: true; booking_ref: string; status: 'CONFIRMED'; confirmed_at: string }> {
  return requestJson(`/api/dashboard/bookings/${encodeURIComponent(id)}/confirm`, {
    method: 'POST',
  });
}

export async function fetchHandoffs(): Promise<DashboardHandoff[]> {
  const data = await requestJson<{ handoffs: DashboardHandoff[] }>('/api/dashboard/handoffs');
  return data.handoffs;
}

export function resolveHandoff(id: string): Promise<{ resolved: true; item: DashboardHandoff }> {
  return requestJson(`/api/dashboard/handoffs/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
  });
}

export async function fetchServiceRequests(): Promise<DashboardServiceRequest[]> {
  const data = await requestJson<{ service_requests: DashboardServiceRequest[] }>(
    '/api/dashboard/service-requests',
  );
  return data.service_requests;
}

export function resolveServiceRequest(
  id: string,
): Promise<{ resolved: true; item: DashboardServiceRequest }> {
  return requestJson(`/api/dashboard/service-requests/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
  });
}

export function fetchRates(startDate?: string, days = 14): Promise<DashboardRatesPayload> {
  const params = new URLSearchParams();
  if (startDate) {
    params.set('start_date', startDate);
  }
  params.set('days', String(days));
  return requestJson<DashboardRatesPayload>(`/api/dashboard/rates?${params.toString()}`);
}

export function updateRates(
  payload: UpdateRatesPayload,
): Promise<{ updated: true; rates: DashboardDailyRate[] }> {
  return requestJson('/api/dashboard/rates', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function fetchFaqs(): Promise<DashboardFaqsPayload> {
  return requestJson<DashboardFaqsPayload>('/api/dashboard/faqs');
}

export function createFaq(payload: UpsertFaqPayload): Promise<{ saved: true; faq: DashboardFaq }> {
  return requestJson('/api/dashboard/faqs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateFaq(
  id: string,
  payload: UpsertFaqPayload,
): Promise<{ saved: true; faq: DashboardFaq }> {
  return requestJson(`/api/dashboard/faqs/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteFaq(id: string): Promise<{ deleted: true }> {
  return requestJson(`/api/dashboard/faqs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchCalls(): Promise<DashboardCallTranscript[]> {
  const data = await requestJson<{ calls: DashboardCallTranscript[] }>('/api/dashboard/calls');
  return data.calls;
}
