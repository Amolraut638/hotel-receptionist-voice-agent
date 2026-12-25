const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function parseIsoDateToUtc(dateStr: string): Date | null {
  if (!ISO_DATE_RE.test(dateStr)) {
    return null;
  }

  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }

  return utcDate;
}

export function formatUtcDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addUtcDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

export function getTodayIsoInTimeZone(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function formatDateTimeInTimeZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export interface StayDateValidationResult {
  valid: true;
  checkInDate: Date;
  checkOutDate: Date;
  stayDates: Date[];
}

export interface StayDateValidationError {
  valid: false;
  error: string;
}

export function getStayDates(checkInDate: Date, nights: number): Date[] {
  const stayDates: Date[] = [];
  for (let i = 0; i < nights; i += 1) {
    stayDates.push(addUtcDays(checkInDate, i));
  }
  return stayDates;
}

export function validateCheckInAndStay(
  dateStr: string,
  nights: number,
  timeZone: string,
  now: Date = new Date(),
  maxAdvanceDays = 365,
): StayDateValidationResult | StayDateValidationError {
  const checkInDate = parseIsoDateToUtc(dateStr);
  if (!checkInDate) {
    return { valid: false, error: 'Invalid calendar date; use YYYY-MM-DD' };
  }

  const todayIso = getTodayIsoInTimeZone(timeZone, now);
  const todayUtc = parseIsoDateToUtc(todayIso);
  if (!todayUtc) {
    return { valid: false, error: 'Could not determine hotel current date' };
  }

  const diffDays = Math.round((checkInDate.getTime() - todayUtc.getTime()) / MS_PER_DAY);
  if (diffDays < 0) {
    return { valid: false, error: 'Check-in date cannot be in the past' };
  }

  if (diffDays > maxAdvanceDays) {
    return {
      valid: false,
      error: `Check-in date must be within ${String(maxAdvanceDays)} days from today`,
    };
  }

  return {
    valid: true,
    checkInDate,
    checkOutDate: addUtcDays(checkInDate, nights),
    stayDates: getStayDates(checkInDate, nights),
  };
}
