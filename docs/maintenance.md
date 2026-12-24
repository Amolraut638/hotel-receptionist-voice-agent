# Scheduled Maintenance & Staff Email Alerts

## Endpoint

- `POST /internal/maintenance`
  - Protected by header `x-maintenance-secret` matching `MAINTENANCE_SECRET` (returns `401` on invalid/missing secret, `503` if `MAINTENANCE_SECRET` is not configured).
  - Never accepts hotel `x-api-key` headers.
  - Releases expired unconfirmed booking holds across active hotels (`expired_hold` handoff + `StaffAlert`) and dispatches pending/due `StaffAlert` retries via Resend.

## Cloud Scheduler Options (Cost & Timing Limits)

Because our API targets **Render** (Singapore) and **Neon Postgres** (Singapore), and **Resend** sends staff alert emails:

1. **cron-job.org (Recommended for Render Free Tier)**
   - **Cost**: Free.
   - **Minimum interval**: Every 1 minute (up to 60 runs/hour). Running every 5 minutes keeps Render Free web services warm while promptly releasing expired 15–30 minute holds and retrying failed alerts.
   - **Timing limits**: 30-second HTTP timeout and 64 KB response size limit. Because Render Free spins down after 15 minutes of inactivity (~30–50s cold start), keeping the interval at <= 10 minutes avoids spin-down timeouts.
   - **Setup**: Create a `POST` job pointing to `https://<YOUR_RENDER_URL>/internal/maintenance` with header `x-maintenance-secret: <MAINTENANCE_SECRET>`.

2. **GitHub Actions (Included in `.github/workflows/maintenance.yml`)**
   - **Cost**: Free on public repos; private repos get $12/month (~2,000 standard Linux minutes, rounded up to whole minutes per run). Every 30 minutes (`7,37 * * * *`) uses ~1,440 billed minutes/month on a private repo, staying inside the free allowance (every 5 minutes would consume ~8,640 minutes/month).
   - **Timing limits**: Minimum interval is 5 minutes; best-effort scheduling can experience queue delays (avoid `:00`); scheduled workflows auto-disable after 60 days of repository inactivity.
   - **Setup**: Set repository variable `API_BASE_URL` and repository secret `MAINTENANCE_SECRET`.

3. **Render Cron Jobs (Recommended for Paid Production)**
   - **Cost**: No free tier; prorated usage with a **$1/month minimum** per cron job.
   - **Timing limits**: Minimum interval of 1 minute; no 30-second external gateway timeout; zero GitHub inactivity pause.

## Resend Free-Tier Limits

- **Sending quota**: 100 emails/day (resets 00:00 UTC), 3,000 emails/month, 10 req/sec default rate limit.
- **Sender domain**: `onboarding@resend.dev` can only deliver to your own Resend account email; verify up to 3 custom domains in Resend and set `EMAIL_FROM` before onboarding real hotels.
