import { maskPhone, maskPhonesInText } from './phone';

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface CreateLoggerOptions {
  silent?: boolean;
  sink?: (level: LogLevel, line: string) => void;
}

const MAX_LOG_DEPTH = 6;
const SENSITIVE_KEY_SUBSTRINGS = [
  'password',
  'passcode',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'credential',
  'privatekey',
  'databaseurl',
  'directurl',
];
const PHONE_KEYS = new Set([
  'phone',
  'callerphone',
  'guestphone',
  'mobile',
  'contactnumber',
  'tel',
]);

function normalizeLogKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveLogKey(key: string): boolean {
  const normalized = normalizeLogKey(key);
  return SENSITIVE_KEY_SUBSTRINGS.some((needle) => normalized.includes(needle));
}

function isPhoneLogKey(key: string): boolean {
  return PHONE_KEYS.has(normalizeLogKey(key));
}

export function sanitizeLogString(value: string): string {
  let sanitized = value
    .replace(/(?:postgres|postgresql):\/\/[^\s"']+/gi, 'postgresql://[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bre_[A-Za-z0-9_]{8,}\b/g, '[REDACTED]');

  sanitized = maskPhonesInText(sanitized);
  return sanitized;
}

function maskPhoneFieldValue(value: string): string {
  const textMasked = sanitizeLogString(value);
  if (textMasked !== value) {
    return textMasked;
  }
  return maskPhone(value);
}

function sanitizeLogValue(
  value: unknown,
  key: string | undefined,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (key && isSensitiveLogKey(key)) {
    return '[REDACTED]';
  }

  if (value === null || value === undefined || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'string') {
    return key && isPhoneLogKey(key) ? maskPhoneFieldValue(value) : sanitizeLogString(value);
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message),
    };
  }

  if (typeof value !== 'object') {
    return '[UNSERIALIZABLE]';
  }

  if (seen.has(value)) {
    return '[CIRCULAR]';
  }

  if (depth >= MAX_LOG_DEPTH) {
    return '[TRUNCATED]';
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, undefined, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    out[entryKey] = sanitizeLogValue(entryValue, entryKey, seen, depth + 1);
  }
  return out;
}

export function createLogger(optionsOrSilent: boolean | CreateLoggerOptions = false): Logger {
  const options =
    typeof optionsOrSilent === 'boolean' ? { silent: optionsOrSilent } : optionsOrSilent;
  const silent = options.silent ?? false;
  const sink = options.sink;

  const write = (level: LogLevel, msg: string, meta?: Record<string, unknown>): void => {
    if (silent) return;
    const seen = new WeakSet();
    const sanitizedMeta =
      meta === undefined
        ? {}
        : (sanitizeLogValue(meta, undefined, seen, 0) as Record<string, unknown>);

    const entry = JSON.stringify({
      ...sanitizedMeta,
      level,
      time: new Date().toISOString(),
      msg: sanitizeLogString(msg),
    });

    if (sink) {
      sink(level, entry);
      return;
    }

    if (level === 'error') {
      console.error(entry);
    } else {
      console.log(entry);
    }
  };

  return {
    info: (msg, meta) => {
      write('info', msg, meta);
    },
    warn: (msg, meta) => {
      write('warn', msg, meta);
    },
    error: (msg, meta) => {
      write('error', msg, meta);
    },
  };
}
