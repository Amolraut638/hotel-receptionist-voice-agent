# Hotel Receptionist Voice Agent API

Production-oriented cloud TypeScript/Express/Neon Postgres backend for an AI voice receptionist serving Indian hotels and resorts.

## Cloud Architecture

- **Database**: Neon Serverless Postgres in Singapore (`aws-ap-southeast-1`) using pooled connections (`DATABASE_URL`) at runtime and direct unpooled connections (`DIRECT_URL`) for Prisma migrations, plus a separate Neon branch (`TEST_DATABASE_URL`) for automated tests
- **API Hosting** (Step 7): Render Free Web Service in Singapore ([render.yaml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/render.yaml)), stateless with zero server-disk data storage; runs `prisma migrate deploy` on deploy (never auto-seeds or resets production data)
- **Staff Email Alerts** (Step 6): Resend HTTP API (`POST https://api.resend.com/emails`) with transactional DB outbox (`StaffAlert`), priority subjects, minimal PII, idempotency keys, and exponential backoff retries
- **Scheduled Maintenance & Keep-Warm**: Two free `cron-job.org` jobs — `GET /health` every 10 minutes (DB-free, keeps Render Free warm at 0 Neon CU-hours) and `POST /internal/maintenance` every 30 minutes (~30–31 CU-hours/month on Neon Free; GitHub Actions schedule disabled in [maintenance.yml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.github/workflows/maintenance.yml); see [maintenance.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/docs/maintenance.md))
- **Staff Dashboard** (Step 8A): React + Vite app in [apps/dashboard](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/dashboard) deployed on Vercel Hobby with same-origin `/api/dashboard/*` rewrites in [vercel.json](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/dashboard/vercel.json)

## Current Working Features (Step 8 Part A)

- Strict TypeScript + Express API (`apps/api`) backed entirely by Neon Postgres (zero server-disk storage)
- `GET /health` stateless liveness probe (keeps Render's health monitor from holding Neon compute awake), `GET /health/db` Postgres check, and per-hotel `x-api-key` authentication verified against `Hotel.apiKeyHash` (SHA-256)
- **Quotes, Bargaining & Bookings**:
  - `POST /quote`: IST / hotel-timezone date validation, date-wise `RoomDailyInventory`, configurable hotel tax calculation, and mandatory contact capture for >5 room group-booking handoffs
  - `POST /bargain`: transactional step-down toward date-wise floor rate (never exposed to AI, max 5 rounds, 30-min TTL)
  - `POST /booking`: row-locked transactional booking request (`status: REQUESTED`, unique 6-digit reference + transactional staff alert with hold expiry), private duplicate-stay handoff (without leaking existing booking refs), and configurable per-hotel hold expiry (`bookingHoldMinutes`) with atomic lazy release (`expired_hold` handoff + alert on expiry)
  - `POST /booking/lookup`, `/booking/change`, `/booking/cancel`: verified by `booking_ref` + `phone` (flexible spaces/hyphens/case/`BK` matching) with identical failure messages (no booking-existence leaks), DB + IP rate limiting on repeated verification attempts, and change/cancel logged strictly as `ServiceRequest` rows for staff without mutating the booking
- **Staff Auth & Dashboard (Step 8 Part A)**:
  - Scrypt-hashed staff passwords (`StaffUser`), hashed DB sessions (`StaffSession`) in `HttpOnly; SameSite=Lax` cookies (`Secure` over HTTPS / production), IP + DB account login rate limiting (`LoginAttempt`), and session-revoking logout (`POST /dashboard/auth/logout`)
  - No public signup route; create hotel-scoped staff accounts via `npm run staff:create` ([createStaffUser.ts](file:///c:/Users/ASUS/Downloads/hotel-receptionist/apps/api/src/scripts/createStaffUser.ts))
  - Session-only routes (`/dashboard/auth/me`, `/dashboard/bookings`, `/dashboard/bookings/:id/confirm`, `/dashboard/handoffs`, `/dashboard/handoffs/:id/resolve`, `/dashboard/service-requests`, `/dashboard/service-requests/:id/resolve`) strictly scoped by the logged-in user's hotel and rejecting voice-agent `x-api-key` auth
  - React dashboard (`apps/dashboard`) for viewing bookings (with status and hold expiry countdown), handoffs (priority + status), and service requests (priority + status), confirming active bookings, and marking handoffs/requests resolved
- **Guest Services, Complaints & Hotel FAQs**:
  - `POST /requests/housekeeping`, `/requests/wakeup`, `/requests/restaurant`, `/requests/taxi`, `/requests/complaint` (`HIGH` priority for complaints)
  - `POST /faq`: per-hotel `HotelFaq` + hotel/room facts lookup in Postgres; automatically hands off missing answers, `health` questions (`HIGH`), and emergencies (`URGENT` + dial `112`)
  - `POST /handoff`: general and priority-classified escalation
- **Staff Email Alerts & Maintenance**:
  - Every `Booking` request, `Handoff`, and `ServiceRequest` (including `expired_hold`) saves a deduplicated `StaffAlert` row in the same DB transaction before non-blocking Resend delivery
  - Subject lines mark `[URGENT]`, `[HIGH PRIORITY]`, or `[Action Needed]`; email bodies keep PII minimal (masked phones `******1234`, no raw numbers)
  - Concurrency-safe `FOR UPDATE SKIP LOCKED` claiming + `Idempotency-Key` + exponential backoff (up to 5 attempts)
  - `POST /internal/maintenance`: protected endpoint that releases expired holds across hotels and delivers pending/due alert retries
- **Voice Agent Prompt & Bolna Custom Functions**:
  - Updated [agent/prompt.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/prompt.md) (`{{current_date}}`, `Asia/Kolkata`, `"kal"`) and all 13 Bolna `custom_task` JSON definitions under [agent/tools](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/tools)
  - Benchmarked all 13 live endpoints on Render Free Singapore (`136–281 ms` warm round-trip across all tools; `492–567 ms` on initial connection warmup)
  - `npm run bolna:tools` (`apps/api`) rotates the sample hotel key in Postgres and writes 13 ready-to-paste JSONs into gitignored `apps/api/dist/bolna-tools/`

## Known Limits (To Be Built in Step 8B & Step 9)

- Dashboard rates/FAQs management and Bolna call transcripts (Step 8 Part B), plus masked phone log redaction and GitHub Actions CI (Step 9) are not built yet
- Vercel Hobby free tier is restricted to personal / non-commercial evaluation demos
- Live Bolna browser test call needs end-to-end user verification after redeploy
- Using `onboarding@resend.dev` in Resend can only deliver to your own Resend account email; verify a custom sender domain in Resend (`EMAIL_FROM`) before onboarding live hotels

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`):

- `DATABASE_URL` (Neon main branch **pooled** `-pooler` URL in Singapore `ap-southeast-1`)
- `DIRECT_URL` (Neon main branch **direct** URL without `-pooler`)
- `TEST_DATABASE_URL` (Neon separate **test** branch pooled URL)
- `RESEND_API_KEY` (Resend API key for staff email alerts)
- `EMAIL_FROM` (sender address, defaults to `Hotel Receptionist <onboarding@resend.dev>`)
- `MAINTENANCE_SECRET` (>=16 char secret protecting `POST /internal/maintenance`)

## Send One Real Test Email (Step 6 Smoke Test)

```powershell
Push-Location apps/api; npm run email:test -- your-email@example.com; Pop-Location
```

## Verification Commands (PowerShell)

```powershell
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([^#=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), 'Process') } }
Push-Location apps/api
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run db:test:migrate
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
Pop-Location
```
