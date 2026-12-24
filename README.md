# Hotel Receptionist Voice Agent API

Production-oriented cloud TypeScript/Express/Neon Postgres backend for an AI voice receptionist serving Indian hotels and resorts.

## Cloud Architecture

- **Database**: Neon Serverless Postgres in Singapore (`aws-ap-southeast-1`) using pooled connections (`DATABASE_URL`) at runtime and direct unpooled connections (`DIRECT_URL`) for Prisma migrations, plus a separate Neon branch (`TEST_DATABASE_URL`) for automated tests
- **API Hosting** (Step 7): Render (Singapore region), stateless with zero server-disk data storage
- **Staff Email Alerts** (Step 6): Resend HTTP API
- **Staff Dashboard** (Step 8): Vercel (React)

## Current Working Features (Step 5)

- Strict TypeScript + Express API (`apps/api`) backed entirely by Neon Postgres (zero server-disk storage)
- `GET /health` database readiness check and per-hotel `x-api-key` authentication verified against `Hotel.apiKeyHash` (SHA-256)
- **Quotes, Bargaining & Bookings**:
  - `POST /quote`: IST / hotel-timezone date validation, date-wise `RoomDailyInventory`, configurable hotel tax calculation, and mandatory contact capture for >5 room group-booking handoffs
  - `POST /bargain`: transactional step-down toward date-wise floor rate (never exposed to AI, max 5 rounds, 30-min TTL)
  - `POST /booking`: row-locked transactional booking request (`status: REQUESTED`, `BK-...`), private duplicate-stay handoff (without leaking existing booking refs), and configurable per-hotel hold expiry (`bookingHoldMinutes`) with atomic lazy release (`expired_hold` handoff on expiry)
  - `POST /booking/lookup`, `/booking/change`, `/booking/cancel`: verified by `booking_ref` + `phone` with identical failure messages (no booking-existence leaks), DB + IP rate limiting on repeated verification attempts, and change/cancel logged strictly as `ServiceRequest` rows for staff without mutating the booking
  - Staff-only `bookingsService.confirmBookingByStaff` (not exposed on voice routes; stops hold expiry when staff marks `CONFIRMED`)
- **Guest Services, Complaints & Hotel FAQs**:
  - `POST /requests/housekeeping`, `/requests/wakeup`, `/requests/restaurant`, `/requests/taxi`, `/requests/complaint` (`HIGH` priority for complaints)
  - `POST /faq`: per-hotel `HotelFaq` + hotel/room facts lookup in Postgres; automatically hands off missing answers, `health` questions (`HIGH`), and emergencies (`URGENT` + dial `112`)
  - `POST /handoff`: general and priority-classified escalation
- **Voice Agent Prompt & Bolna Custom Functions**:
  - Updated [agent/prompt.md](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/prompt.md) (room type before quoting, `"kal"`/relative date conversion in IST, strict verification and safety rules)
  - 13 Bolna `custom_task` definitions under [agent/tools](file:///c:/Users/ASUS/Downloads/hotel-receptionist/agent/tools)

## Known Limits (To Be Built in Steps 6–9)

- Resend staff email alerts with priority and retry come in Step 6
- Live Render deployment, Bolna webhook & transcript checks, Vercel staff dashboard, masked phone log redaction, and GitHub Actions CI come in Steps 7–9

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`) and set **3** variables:

- `DATABASE_URL` (Neon main branch **pooled** `-pooler` URL in Singapore `ap-southeast-1`, with `?sslmode=require&pgbouncer=true&connect_timeout=30`)
- `DIRECT_URL` (Neon main branch **direct** URL without `-pooler`, with `?sslmode=require&connect_timeout=30`)
- `TEST_DATABASE_URL` (Neon separate **test** branch pooled URL)

Optional overrides (`PORT`, `NODE_ENV`, `SEED_SUNRISE_API_KEY`, `SEED_HIMALAYAN_API_KEY`) have safe defaults in code.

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
