# Hotel Receptionist AI Voice Agent & Staff Dashboard

Production-oriented TypeScript, Express, Neon Postgres, and React backend + staff dashboard for an AI voice receptionist serving Indian hotels and resorts (Bolna voice agent + Resend alerts + Render/Vercel free-tier cloud deployment).

## Architecture

- **API (`apps/api`)**: Stateless Express + TypeScript (strict) service connected to Neon Serverless Postgres via Prisma (`DATABASE_URL` pooled runtime, `DIRECT_URL` unpooled migrations, `TEST_DATABASE_URL` isolated test branch). Stores zero runtime state on disk.
- **Staff Dashboard (`apps/dashboard`)**: React 19 + TypeScript + Vite SPA hosted on Vercel Hobby with same-origin `/api/dashboard/*` rewrites ([vercel.json](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/dashboard/vercel.json)) so session cookies stay `SameSite=Lax` and never expose a hotel `x-api-key` to the browser.
- **Voice Agent (`agent/`)**: Bolna system prompt ([prompt.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/prompt.md)) with 13 custom function JSON schemas ([agent/tools](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/tools)) wired over `x-api-key` per hotel.
- **Email Outbox & Maintenance**: Transactional Postgres `StaffAlert` outbox delivered via Resend HTTP API (`POST https://api.resend.com/emails`) with `Idempotency-Key`, priority subjects, and backoff retries; triggered synchronously best-effort and on schedule by `cron-job.org` (`GET /health` every 10m to keep Render warm DB-free; `POST /internal/maintenance` every 30m to stay within Neon Free CU-hour limits — see [maintenance.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/docs/maintenance.md)).
- **Containers & CI**: Multi-stage non-root Alpine image ([Dockerfile](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/api/Dockerfile)), [.dockerignore](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.dockerignore), and GitHub Actions workflow ([ci.yml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.github/workflows/ci.yml)).

## Working Features

### Voice Agent Tool API (`x-api-key` hotel-scoped)

- **Room Quotes & Bargaining**:
  - `POST /quote`: Validates calendar dates in the hotel's timezone (`Asia/Kolkata`), reads date-wise `RoomDailyInventory`, applies hotel-configured tax settings (never invented), and requires caller name + 10-digit Indian phone to log a `group_booking` manager handoff for `> 5` rooms.
  - `POST /bargain`: Steps down toward the date-wise floor rate (never returned to the AI; max 5 rounds; 30-min quote TTL).
- **Booking Requests & Hold Management**:
  - `POST /booking`: Row-locked inventory decrement (`status: REQUESTED`, unique 6-digit reference), private duplicate-stay handoff without leaking existing booking refs, transactional staff alert including booking reference and hold expiry time, and configurable per-hotel hold expiry (`bookingHoldMinutes`) with atomic `FOR UPDATE` lazy release (`expired_hold` handoff + alert on expiry).
  - `POST /booking/lookup`, `/booking/change`, `/booking/cancel`: Requires BOTH `booking_ref` (normalizes spaces, hyphens, case, and missing `BK` prefix) AND verified 10-digit phone. Identical failure replies avoid leaking booking existence; repeated failures trigger DB-backed `VerificationAttempt` + IP lockouts. Change/cancellation calls only log staff `ServiceRequest` rows and never auto-confirm or mutate the booking.
- **Guest Services, Complaints, FAQs & Handoffs**:
  - `POST /requests/housekeeping`, `/requests/wakeup`, `/requests/restaurant`, `/requests/taxi`, `/requests/complaint` (`HIGH` priority for complaints).
  - `POST /faq`: Matches per-hotel Postgres `HotelFaq` records and hotel/room facts; hands off unknown answers, health questions (`HIGH`), and emergencies (`URGENT` + dial `112`).
  - `POST /handoff`: General and category-prioritized staff escalations.

### Staff Auth, Dashboard & Post-Call Transcripts

- `scrypt` hashed passwords (`StaffUser`), CLI-only provisioning (`npm run staff:create`, no public signup), SHA-256 hashed DB sessions (`StaffSession`) in `HttpOnly; SameSite=Lax` cookies (`Secure` in production/HTTPS), IP + DB `LoginAttempt` lockouts, and session-revoking logout.
- Every dashboard API derives the hotel strictly from the logged-in session and rejects voice `x-api-key` auth:
  - Bookings management (confirm via existing transactional confirm service; stops hold expiry; handles expired holds safely).
  - Handoffs and guest service requests resolution.
  - Date-wise rates & availability (`GET/PUT /dashboard/rates`, enforcing `floor <= rate`, non-negative values, `total_rooms >= booked_rooms`, without altering existing quotes/bookings; floor prices visible only to authenticated staff of that hotel).
  - Per-hotel FAQs (`GET/POST/PUT/DELETE /dashboard/faqs`) reflected immediately in `POST /faq`.
  - Call transcripts (`GET /dashboard/calls`) ingested from `POST /webhooks/bolna` (`BOLNA_WEBHOOK_SECRET` + optional `BOLNA_WEBHOOK_ALLOWED_IPS`), mapped via server-side `Hotel.bolnaAgentId` (`npm run bolna:link`), deduplicated by `bolnaCallId`, field-stripped (never stores or logs raw webhook payloads/headers/API keys), with phone numbers masked.

### Security & Observability Hardening (Step 9)

- **Masked & Redacted Structured Logging**: [logger.ts](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/api/src/lib/logger.ts) recursively masks Indian mobile numbers across strings and phone keys (`******1234`), redacts sensitive fields (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `databaseUrl`, `directUrl`), sanitizes `Error` instances and inline connection strings/Bearer/Resend keys, guards against circular objects, and emits quiet/masked HTTP completion logs (skipping noisy 200 `/health` polls).
- **Security Headers & CSRF Defense**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-site`, `Strict-Transport-Security` (production), `Cache-Control: no-store` on `/dashboard/*`, and cross-site CSRF origin blocking on mutating dashboard routes (both in API middleware and Vercel static headers).
- **Rate Limiting**: Bounded-memory HTTP rate limiters with `Retry-After` headers protecting login, booking verification, pre-auth voice API routes, per-hotel voice tool bursts, Bolna webhooks, and `POST /internal/maintenance`.

## Setup & Environment Variables

Copy `.env.example` to `.env` (never commit `.env`):

- `DATABASE_URL` — Neon main branch pooled (`-pooler`) URL in Singapore `ap-southeast-1`
- `DIRECT_URL` — Neon main branch direct (non-pooler) URL for Prisma migrations
- `TEST_DATABASE_URL` — Separate Neon **test** branch pooled URL (tests refuse to run against `DATABASE_URL`/`DIRECT_URL` or `localhost`)
- `RESEND_API_KEY` — Resend API key for staff email alerts
- `EMAIL_FROM` — Sender address (defaults to `Hotel Receptionist <onboarding@resend.dev>`)
- `MAINTENANCE_SECRET` — `>=16` char secret for `POST /internal/maintenance` (`x-maintenance-secret`)
- `BOLNA_WEBHOOK_SECRET` — `>=16` char secret for `POST /webhooks/bolna` (`x-webhook-secret` or `Authorization: Bearer`)
- `BOLNA_WEBHOOK_ALLOWED_IPS` — Optional comma-separated IP allowlist for Bolna webhook requests

### Local Commands (PowerShell)

Load `.env` into process environment, run migrations, seed sample hotels, create a staff login, link a Bolna agent, or send one smoke-test email:

```powershell
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([^#=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), 'Process') } }
Push-Location apps/api
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run staff:create -- --hotel sunrise-resort-goa --email manager@sunrise.example --name "Duty Manager" --password "<min-8-char-password>" --role MANAGER
npm run bolna:link -- --hotel sunrise-resort-goa --agent-id "<your-bolna-agent-id>"
npm run email:test -- your-email@example.com
Pop-Location
```

> **Important:** Do **not** run `npm run bolna:tools` on a live hotel unless you intend to **rotate** its stored API key and re-paste all 13 tool definitions in Bolna.

### Verification Commands

API checks & full test suite (runs unit checks plus integration tests against `TEST_DATABASE_URL`):

```powershell
Push-Location apps/api
npm run db:test:migrate
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
Pop-Location
```

Dashboard checks & build:

```powershell
Push-Location apps/dashboard
npm run typecheck
npm run lint
npm run format:check
npm run build
Pop-Location
```

### Docker

Build and run the stateless API container locally (uses external Neon Postgres via `--env-file .env`, runs as non-root `appuser`):

```powershell
docker build -t hotel-receptionist-api apps/api
docker run --rm -p 3000:3000 --env-file .env hotel-receptionist-api
```

### GitHub Actions CI & Free-Tier Cost Warning

- [ci.yml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.github/workflows/ci.yml) checks `apps/api`, `apps/dashboard`, and `docker build` on pushes and PRs to `main`.
- **Cost limit:** GitHub Actions is free for public repositories, while **private repositories share 2,000 free minutes/month** before paid billing would apply. `TEST_DATABASE_URL` is optional as a GitHub Secret; when unset, CI runs offline unit/guardrail suites without hitting Neon.
- `render.yaml` (`plan: free`), `vercel.json` (Vercel Hobby), `cron-job.org` free schedules, and Neon Free tier remain $0 when kept within documented quotas.

## Known Limits & What Is Still Not Production Ready

- **Live Bolna End-to-End Call Pending**: All 13 tool endpoints were benchmarked live on Render Singapore and post-call webhook ingestion is verified in automated tests, but a full live phone/browser voice call through Bolna has not yet been executed end-to-end by the user.
- **Free-Tier Operational Limits**: Render Free instances spin down if external keep-warm stops; Neon Free has monthly compute-hour limits; `onboarding@resend.dev` can only deliver emails to your own Resend account email until you verify a custom hotel/agency domain; Vercel Hobby prohibits commercial use.
- **In-Memory Burst Rate Limiters**: HTTP burst limiters (`rateLimit.ts`) track buckets per Node process (sufficient for single-instance Render Free, resets on restart, and requires Redis or an API gateway if scaling horizontally across multiple instances). DB-backed `VerificationAttempt` and `LoginAttempt` persist across restarts.
- **Webhook Authenticity Model**: `POST /webhooks/bolna` relies on a shared secret (`x-webhook-secret` / `Authorization: Bearer`) and optional static IP allowlist rather than cryptographic HMAC body signatures, because Bolna does not document HMAC body signing for custom webhooks.
- **Dependency Toolchain Note**: All runtime dependencies (`@prisma/client`, `express`, `dotenv`, `zod@^4.6.7`) and all `apps/dashboard` packages pass `npm audit` with **0 vulnerabilities**. Four high advisories remain in `apps/api` solely inside the `prisma@6.16.0` migration CLI (`@prisma/config` -> `deepmerge-ts` / `effect`), whose resolution requires a breaking major upgrade to Prisma 7 (`prisma.config.ts` and driver adapter migration).
- **LLM Voice Speech Guarantees**: The backend enforces floor prices, `REQUESTED` booking statuses, and booking verification rules in Postgres, while voice adherence (never speaking `"confirmed"` or misreading digits) relies on prompt engineering ([prompt.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/prompt.md)) and staff review of post-call transcripts.
- **Missing Product Workflows for Multi-Hotel SaaS**: No self-serve hotel signup, password reset / email MFA for staff, automated Playwright browser tests for the React dashboard, or automated guest payment/SMS confirmation link delivery exist yet.
