# Hotel Receptionist Voice Agent API

Production-oriented TypeScript/Express backend (Step 2) for an AI voice receptionist serving Indian hotels and resorts.

## Current Working Features (Step 2)

- Strict TypeScript + Express API (`apps/api`) with Zod request validation and timing-safe `x-api-key` authentication
- Endpoints preserving baseline voice-tool behavior:
  - `POST /quote`: checks room type (`deluxe` or `suite`), date format, nights, guests, and rooms; returns group handoff notice when `rooms > 5`
  - `POST /bargain`: steps quoted rate down toward the server-side floor price without exposing the floor
  - `POST /booking`: records booking requests in `requests.jsonl` with explicit `"NOT confirmed"` phrasing
  - `POST /handoff`: records staff handoffs in `requests.jsonl`
- Automated test suite (`vitest` + `supertest`), ESLint, and Prettier

## Known Limits (To Be Built in Steps 3–9)

- Uses sample in-memory room rates (`deluxe`, `suite`) and an in-memory quote map (quotes reset on restart)
- Availability is not date-wise yet and group bookings (>5 rooms) do not yet persist a handoff automatically
- Booking requests and handoffs still append to `requests.jsonl` (PostgreSQL + Prisma comes in Step 3)
- Remaining receptionist tools (booking lookup/change/cancel, housekeeping, wake-up, restaurant, taxi, complaints), staff alerts, Bolna integration, and staff dashboard come in Steps 5–9

## Setup and Verification

1. Copy `.env.example` to `.env` and set a strong `API_KEY`.
2. Install dependencies and run checks from `apps/api`:

```bash
cd apps/api
npm install
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
```

3. Start the API locally:

```bash
npm run dev
```
