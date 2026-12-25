# Scheduled Maintenance & Staff Email Alerts

## Endpoints

- `GET /health`: Stateless process liveness check (`{ ok: true }`) used by Render's `healthCheckPath`. Does **not** query Postgres so Render health polling does not keep Neon awake 24/7.
- `GET /health/db`: On-demand Neon connectivity check (`{ ok: true, db: 'ok' }`).
- `POST /internal/maintenance`: Protected by `x-maintenance-secret` matching `MAINTENANCE_SECRET` (`401` on invalid/missing secret or hotel API key, `503` if unconfigured). Releases expired unconfirmed booking holds (`expired_hold` handoff + `StaffAlert`) and dispatches pending/due `StaffAlert` retries via Resend.

## Active Scheduler: cron-job.org (Every 10 Minutes)

Because our API runs on **Render Free** (Singapore) and **Neon Free** (Singapore), **cron-job.org** triggers `POST https://<YOUR_RENDER_URL>/internal/maintenance` every **10 minutes** (`*/10 * * * *`) with header `x-maintenance-secret: <MAINTENANCE_SECRET>`.

- **GitHub Actions schedule disabled**: [maintenance.yml](file:///c:/Users/ASUS/Downloads/hotel-receptionist/.github/workflows/maintenance.yml) keeps only manual `workflow_dispatch` so GitHub Actions never double-runs scheduled maintenance.
- **cron-job.org limits**: Free; min 1-minute interval; **30-second HTTP timeout** and **64 KB response limit**. Pinging every 10 minutes keeps Render Free (15-minute idle spin-down) warm so it avoids 30–60s cold starts during calls and cron runs.
- **Neon Free compute usage impact (IMPORTANT)**:
  - Neon Free allows **100 CU-hours/month per project** shared across **all branches** (`main` + `test`), at **0.25 CU** base size, with fixed **5-minute auto-suspend** (scale-to-zero cannot be disabled on Free).
  - Running `POST /internal/maintenance` every **10 minutes** wakes Neon for the query plus the 5-minute auto-suspend window (~5 minutes active out of every 10 minutes = **50% duty cycle**):
    - **30-day month**: `360 active hours × 0.25 CU` = **90 CU-hours/month**
    - **31-day month**: `372 active hours × 0.25 CU` = **93 CU-hours/month**
  - That leaves only **~7–10 CU-hours/month** (~28–40 active hours at 0.25 CU) for live voice calls, autoscaling bursts (up to 2 CU), and `test` branch CI/Vitest runs.
  - **Practical recommendations**:
    1. Keep automated tests on a **separate Neon project** if running tests frequently (each free Neon project gets its own 100 CU-hour pool).
    2. Never point Render `healthCheckPath` at a DB-querying route (continuous polling would keep Neon active 100% = ~180–186 CU-hours/month and exhaust the free quota mid-month).
    3. After active demo testing is done, pause the 10-minute cron or widen it to 20–30 minutes (~30–46.5 CU-hours/month) if the demo stays idle.

## Paid Alternative: Render Cron Jobs

- No free tier (**$1/month minimum**, prorated), min 1-minute interval, no 30-second gateway timeout.

## Resend Free-Tier Limits

- **Sending quota**: 100 emails/day (resets 00:00 UTC), 3,000 emails/month, 10 req/sec default rate limit.
- **Sender domain**: `onboarding@resend.dev` can only deliver to your own Resend account email; verify up to 3 custom domains in Resend and set `EMAIL_FROM` before onboarding real hotels.
