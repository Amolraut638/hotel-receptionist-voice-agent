# Hotel Receptionist Voice Agent API

Production-oriented cloud TypeScript/Express/Neon Postgres backend for an AI voice receptionist serving Indian hotels and resorts.

## Target Cloud Architecture

- **Database**: Neon Serverless Postgres in Singapore (`aws-ap-southeast-1`) using pooled connections (`DATABASE_URL`) at runtime and direct unpooled connections (`DIRECT_URL`) for Prisma migrations, plus a separate Neon branch (`TEST_DATABASE_URL`) for tests
- **API Hosting** (Step 7): Render (Singapore region), stateless with zero server-disk data storage
- **Staff Email Alerts** (Step 6): Resend HTTP API
- **Staff Dashboard** (Step 8): Vercel (React)

## Current Working Features (Step 3 - Neon Setup)

- Strict TypeScript + Express API (`apps/api`) with Zod validation and timing-safe `x-api-key` auth
- Existing baseline voice-tool endpoints (still using in-memory quotes and temporary `requests.jsonl` until Step 4 moves all persistence to Neon Postgres):
  - `POST /quote`, `POST /bargain`, `POST /booking`, `POST /handoff`
- Neon-ready Prisma schema + initial migration (`apps/api/prisma`):
  - Configured with `url = env("DATABASE_URL")` (pooled) and `directUrl = env("DIRECT_URL")` (direct)
  - Multi-hotel data model (`Hotel`, `RoomType`, `RoomDailyInventory`, `Guest`, `Quote`, `Booking`, `Handoff`) where every tenant record belongs to a `hotelId`
  - Per-hotel API keys stored as SHA-256 hashes (`apiKeyHash`)
  - Integer paise money fields (`*Paise`) and date-wise room inventory/rates (`RoomDailyInventory`)
  - Per-hotel configurable tax fields (`taxEnabled`, `taxLabel`, `taxRateBps`, `taxInclusive`) with no invented GST rates
  - Idempotent seed (`apps/api/prisma/seed.ts`) creating two clearly labelled sample hotels (`Sunrise Resort (Sample)` and `Himalayan Pine Lodge (Sample)`)
- Automated baseline API tests (`tests/api.test.ts`) and Neon test-branch guardrail + isolation tests (`tests/database.test.ts`)

## Known Limits (To Be Built in Steps 4–9)

- API endpoints (`POST /quote`, `/bargain`, `/booking`, `/handoff`) have not been switched onto Neon Postgres yet and still write temporarily to `requests.jsonl` (Step 4 removes all server-disk writes)
- Date-wise overbooking protection, duplicate-booking guards, and group booking (>5 rooms) handoff persistence come in Step 4
- Remaining receptionist tools, Resend staff email alerts, Bolna integration, and Vercel staff dashboard come in Steps 5–9

## Environment Variables

Copy `.env.example` to `.env` (never commit `.env`) and fill in just **4** variables:

- `API_KEY` (temporary baseline API key; replaced by per-hotel DB keys in Step 4)
- `DATABASE_URL` (Neon main branch **pooled** `-pooler` URL in Singapore `ap-southeast-1`, with `?sslmode=require&pgbouncer=true&connect_timeout=30`)
- `DIRECT_URL` (Neon main branch **direct** URL without `-pooler`, with `?sslmode=require&connect_timeout=30`)
- `TEST_DATABASE_URL` (Neon separate **test** branch pooled URL; test migrations automatically derive the unpooled test URL and timeouts from it)

Optional overrides (`PORT`, `NODE_ENV`, `SEED_SUNRISE_API_KEY`, `SEED_HIMALAYAN_API_KEY`) have safe defaults in code and are not needed in `.env`.

## Verification Commands (PowerShell)

1. Load `.env` variables into the current shell session:

```powershell
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([^#=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), 'Process') } }
```

2. Apply migrations and seed on the Neon **main** branch:

```powershell
Push-Location apps/api
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
Pop-Location
```

3. Apply migrations on the separate Neon **test** branch and run all checks & tests:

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
