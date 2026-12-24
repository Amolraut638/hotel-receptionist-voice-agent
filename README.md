# Hotel Receptionist Voice Agent API

Production-oriented cloud TypeScript/Express/Neon Postgres backend for an AI voice receptionist serving Indian hotels and resorts.

## Cloud Architecture

- **Database**: Neon Serverless Postgres in Singapore (`aws-ap-southeast-1`) using pooled connections (`DATABASE_URL`) at runtime and direct unpooled connections (`DIRECT_URL`) for Prisma migrations, plus a separate Neon branch (`TEST_DATABASE_URL`) for automated tests
- **API Hosting** (Step 7): Render (Singapore region), stateless with zero server-disk data storage
- **Staff Email Alerts** (Step 6): Resend HTTP API
- **Staff Dashboard** (Step 8): Vercel (React)

## Current Working Features (Step 4)

- Strict TypeScript + Express API (`apps/api`) backed entirely by Neon Postgres (zero server-disk storage; `requests.jsonl` removed)
- `GET /health` database readiness check and per-hotel `x-api-key` authentication verified against `Hotel.apiKeyHash` (SHA-256)
- `POST /quote`:
  - Strict calendar & timezone (`Asia/Kolkata` / `hotel.timezone`) date validation (rejects invalid dates like `2026-02-31`, past dates, >365 days out, >30 nights)
  - Date-wise inventory & rate lookup (`RoomDailyInventory` with `RoomType` defaults) across every night of the stay
  - Group booking (`> maxGroupRooms`, default 5): requires caller `name` and Indian 10-digit `phone`, then persists a `HIGH` priority `group_booking` handoff in Postgres
  - Per-hotel configurable tax calculation (`taxEnabled`, `taxLabel`, `taxRateBps`, `taxInclusive`) without invented GST rates
- `POST /bargain`:
  - Transactionally steps quote rate down toward date-wise floor without ever going below or exposing the floor price
  - Enforces quote expiry (30 min TTL), max bargain rounds (5), and locks used/expired quotes
- `POST /booking`:
  - Transactional PostgreSQL row locking (`SELECT ... FOR UPDATE`) across `Quote`, `Guest`, and `RoomDailyInventory`
  - Prevents overbooking under concurrent requests and blocks duplicate bookings (same `quote_id` or same guest on overlapping dates)
  - Always returns a unique `booking_ref` (`BK-...`) with explicit `"NOT confirmed"` phrasing
- `POST /handoff`:
  - Persists handoffs directly to Neon Postgres with guest linking and priority classification (`URGENT` + `"dial 112"` for emergencies, `HIGH` for health/complaints/group bookings)

## Known Limits (To Be Built in Steps 5–9)

- Remaining receptionist tools (verified booking lookup/change/cancellation, housekeeping, wake-up call, restaurant table, taxi, FAQs) come in Step 5
- Resend staff email notifications with priority and retry come in Step 6
- Live Render deployment, Bolna tool schemas/webhooks, transcript checks, Vercel staff dashboard, masked phone log redaction, and GitHub Actions CI come in Steps 7–9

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
