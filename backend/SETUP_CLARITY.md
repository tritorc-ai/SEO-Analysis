# Microsoft Clarity (the "Microsoft Clarity" dashboard tab)

Shows real-visitor behaviour next to the SEO data: rage clicks, dead clicks, quick-backs, excessive scrolling,
script errors, scroll depth, session and active time, plus a frustration-by-device chart and channel, device,
browser, OS, country, referrer and per-page breakdowns.

## 1. Get the API token
1. Open Clarity, choose the project, then **Settings > Data export**.
2. **Generate new API token**, give it a name (for example `SEO-Dashboard`) and copy the value.
   Clarity shows it only once. Existing tokens keep working; delete the ones you no longer use.

## 2. Put it in `backend/.env`
```
CLARITY_API_TOKEN=<the token>
# optional: minimum hours between Clarity calls (default 12)
CLARITY_MIN_HOURS=12
```
On Render, add `CLARITY_API_TOKEN` as an environment variable of the `tritorc-seo-api` service.
Never commit the token; `.env` is git-ignored.

## 3. Load the data
```
npm run ingest -- clarity
```
The job is also part of `live` and `all`.

**Automatic history:** when `CLARITY_API_TOKEN` is set for the backend service, the backend saves Clarity itself once a day from
18:00 UTC (11:30 pm IST), retries hourly after a failure, and fills in up to two missed days (`src/claritydaily.js`). On the server,
put the token in the service's settings file and restart the service. Other tools on the same Clarity project share the 10 calls a day.

## Limits to know about
* Clarity allows **10 API calls per project per day** and only reaches back **1 to 3 days**.
  One run uses 3 calls (5 on the first run of a day, adding the 24-hour snapshot and the per-device split), and runs are
  at least `CLARITY_MIN_HOURS` apart, so the half-hourly `live` run is safe: it skips Clarity until the gap has passed.
  With the default 12 hours that is 8 calls a day, leaving 2 spare for manual runs. Do not lower the gap below 12 hours.
* Because of the 3-day reach, the job stores a 3-day snapshot (channels, mixes) and per-page rows (kept 120 days), plus one
  24-hour snapshot per day with its per-device split (kept about 2 years) in MongoDB (`clarity_snapshots`,
  `clarity_pages`). The daily sparklines and the **Frustration by device** chart (range, Day/Week/Month/Quarter/Year and
  device filters) are built from those daily snapshots, so they start at the first run and grow by one day each day;
  earlier days cannot be loaded from Clarity.
* **Backfill (run once):** Clarity answers only "the last 1, 2 or 3 days", but the 2-day window minus the 1-day window is the
  day before, and 3-day minus 2-day is the day before that. `npm run ingest -- claritybackfill` does this (6 calls) and stores
  the last 3 days at once, so the device chart and sparklines start with 3 days instead of 1. Days already stored are not
  overwritten. Derived days have no distinct-user count, and their dates are rolling 24-hour windows ending at the time of the run.
  Nothing older than 3 days can be recovered from Clarity.
* Every call is counted per UTC day in `clarity_usage`; a run that would go over `CLARITY_DAILY_CALLS` (default 10) is skipped.
* The page table is paged (100 pages per page); the backend sends up to 1,000 pages.
* Bot sessions are reported by Clarity separately and are not counted in the session totals.
* Only pages on the site's own host (`SITE_URL`) are listed; query strings are dropped and rows for the same page are merged.
