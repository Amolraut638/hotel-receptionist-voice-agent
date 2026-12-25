export function formatDateTime(iso: string | null, timeZone: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatHoldCountdown(
  iso: string | null,
  nowMs: number,
): {
  label: string;
  expired: boolean;
} {
  if (!iso) {
    return { label: '-', expired: false };
  }
  const expiresMs = new Date(iso).getTime();
  if (Number.isNaN(expiresMs)) {
    return { label: iso, expired: false };
  }
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0) {
    return { label: 'Expired', expired: true };
  }
  const mins = Math.ceil(diffMs / 60_000);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return {
      label: rem > 0 ? `${String(hrs)}h ${String(rem)}m left` : `${String(hrs)}h left`,
      expired: false,
    };
  }
  return { label: `${String(mins)}m left`, expired: false };
}

export function formatInr(amount: number): string {
  return `INR ${amount.toLocaleString('en-IN')}`;
}

export function humanizeLabel(value: string): string {
  return value
    .toLowerCase()
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '-';
  }
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (mins === 0) {
    return `${String(rem)}s`;
  }
  return `${String(mins)}m ${String(rem).padStart(2, '0')}s`;
}
