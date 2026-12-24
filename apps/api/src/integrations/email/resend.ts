export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
}

export type EmailSendResult =
  | {
      ok: true;
      messageId: string;
    }
  | {
      ok: false;
      retryable: boolean;
      error: string;
      retryAfterMs?: number;
    };

export interface EmailSender {
  sendEmail: (payload: EmailPayload) => Promise<EmailSendResult>;
}

export interface ResendEmailSenderOptions {
  apiKey?: string;
  from: string;
  nodeEnv?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface ResendSuccessBody {
  id?: unknown;
}

interface ResendErrorBody {
  name?: unknown;
  message?: unknown;
}

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000);
  }
  return undefined;
}

function formatHttpError(status: number, body: ResendErrorBody | null): string {
  const name = typeof body?.name === 'string' ? body.name : 'resend_error';
  const message = typeof body?.message === 'string' ? body.message : `HTTP ${String(status)}`;
  return `${String(status)} ${name}: ${message}`;
}

export function createResendEmailSender(options: ResendEmailSenderOptions): EmailSender {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hasInjectedFetch = typeof options.fetchFn === 'function';
  const fetchImpl = options.fetchFn ?? fetch;

  return {
    async sendEmail(payload: EmailPayload): Promise<EmailSendResult> {
      // Never hit the real Resend API during automated tests unless a mock fetch is injected.
      if (options.nodeEnv === 'test' && !hasInjectedFetch) {
        return {
          ok: false,
          retryable: false,
          error: 'Real Resend API calls are disabled when NODE_ENV=test',
        };
      }

      if (!options.apiKey || options.apiKey.startsWith('re_replace_with_')) {
        return {
          ok: false,
          retryable: true,
          error: 'RESEND_API_KEY is not configured',
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      try {
        const response = await fetchImpl(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'User-Agent': 'hotel-receptionist-api/1.0',
            'Content-Type': 'application/json',
            'Idempotency-Key': payload.idempotencyKey.slice(0, 256),
          },
          body: JSON.stringify({
            from: options.from,
            to: [payload.to],
            subject: payload.subject,
            text: payload.text,
          }),
          signal: controller.signal,
        });

        const rawText = await response.text();
        let parsedBody: unknown = null;
        if (rawText.length > 0) {
          try {
            parsedBody = JSON.parse(rawText) as unknown;
          } catch {
            parsedBody = null;
          }
        }

        if (response.ok) {
          const id =
            typeof (parsedBody as ResendSuccessBody | null)?.id === 'string'
              ? ((parsedBody as ResendSuccessBody).id as string)
              : 'sent';
          return { ok: true, messageId: id };
        }

        const errorBody = parsedBody as ResendErrorBody | null;
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const errorText = formatHttpError(response.status, errorBody);

        if (response.status === 429) {
          const errorName = typeof errorBody?.name === 'string' ? errorBody.name : '';
          const isDailyOrMonthlyQuota =
            errorName === 'daily_quota_exceeded' || errorName === 'monthly_quota_exceeded';
          return {
            ok: false,
            retryable: true,
            error: errorText,
            retryAfterMs: isDailyOrMonthlyQuota
              ? Math.max(retryAfterMs ?? 0, 60 * 60_000)
              : (retryAfterMs ?? 60_000),
          };
        }

        if (response.status >= 500 || response.status === 401 || response.status === 403) {
          return {
            ok: false,
            retryable: true,
            error: errorText,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          };
        }

        return {
          ok: false,
          retryable: false,
          error: errorText,
        };
      } catch (err) {
        const message =
          err instanceof Error
            ? err.name === 'AbortError'
              ? `Resend request timed out after ${String(timeoutMs)}ms`
              : err.message
            : 'Unknown network error sending email';
        return {
          ok: false,
          retryable: true,
          error: message,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
