# Scheduled Maintenance, Free-Tier Keep-Warm & Staff Email Alerts

## Endpoints

- `GET /health`: Stateless process liveness check (`{ ok: true }`) used by Render's `healthCheckPath` and `cron-job.org` keep-warm pings. Does **not** query Postgres so Render Free stays warm at **0 Neon CU-hours**.
- `GET /health/db`: On-demand Neon connectivity check (`{ ok: true, db: 'ok' }`).
- `POST /internal/maintenance`: Protected by `x-maintenance-secret` matching `MAINTENANCE_SECRET` (`401` on invalid/missing secret or hotel API key, `503` if unconfigured). Releases expired unconfirmed booking holds (`expired_hold` handoff + `StaffAlert`) and dispatches pending/due `StaffAlert` retries via Resend.

## Free-Tier Two-Job Schedule on cron-job.org ($0 / No Card)

Because our API runs on **Render Free** (Singapore), **Neon Free** (Singapore), and **Resend Free**:

1. **Job 1 — Keep Render Warm (`GET /health` every 10 minutes, `*/10 * * * *`)**
   - Keeps Render Free (`15-minute` idle spin-down) warm all day without 30–60s cold starts during voice calls or maintenance runs.
   - Consumes **0 Neon CU-hours/month** because `GET /health` does not touch Postgres.

2. **Job 2 — Maintenance (`POST /internal/maintenance` every 30 minutes, `*/30 * * * *`)**
   - Sends header `x-maintenance-secret: <MAINTENANCE_SECRET>`.
   - GitHub Actions schedule in [maintenance.yml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.github/workflows/maintenance.yml) stays disabled (`workflow_dispatch` only) so maintenance never double-runs.
   - **cron-job.org limits**: Free (`$0`); min 1-minute interval; **30-second HTTP timeout** and **64 KB response limit** (safe because Job 1 keeps Render Free warm before Job 2 fires).

## Neon Free Compute Usage Math (`30–31 CU-hours/month`)

- **Neon Free allowance**: **100 CU-hours/month per project** shared across **all branches** (`main` + `test`), **0.25 CU** base size, fixed **5-minute** auto-suspend (scale-to-zero cannot be disabled on Free).
- With **Job 2 every 30 minutes** (`48 runs/day`) and **Job 1 DB-free**:
  - Each run wakes Neon for queries plus the 5-minute auto-suspend tail (~5 min active every 30 min = **16.7% duty cycle**):
    - **30-day month**: `120 active hours × 0.25 CU` = **30 CU-hours/month**
    - **31-day month**: `124 active hours × 0.25 CU` = **31 CU-hours/month**
  - Leaves **~69–70 CU-hours/month** (~276–280 active hours at `0.25 CU`) for live Bolna test calls and `test` branch Vitest runs.

## Strict Free-Tier Cost Guardrails

- **Render Free (`750` free instance hours/month per workspace)**: Keeping one web service warm 24/7 via `GET /health` uses `720–744` hours/month. Keep only **one** free web service running in that Render workspace (a second 24/7 free service would hit the 750-hour cap and suspend services until next month). Leave `plan: free` untouched in [render.yaml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/render.yaml).
- **Resend Free (`100` emails/day, `3,000`/month)**: Only sends staff alerts; `onboarding@resend.dev` sends only to your own Resend account email without buying/verifying a custom domain.
- **Bolna Browser Testing (Free Credits)**: Test in Bolna's browser test UI with free credits using Value/low-cost Hindi/Hinglish models (~₹3.68/min rate tier in Bolna docs). Do **not** purchase/rent an Indian phone number or SIP carrier minutes.
