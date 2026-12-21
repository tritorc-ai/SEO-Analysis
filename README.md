# SEO-Analysis

Website performance and SEO dashboard for tritorc.com, with a MongoDB Atlas data store and a small Node.js backend.

## What is in this repository

| Folder | What it is |
|---|---|
| `dashboard/` | Single-file HTML dashboard (traffic, search, Core Web Vitals, on-page audit, issue log, page explorer, paid advertising). Charts have date ranges, day-to-year grouping and hover values; Core Web Vitals, SEO and the page explorer filter by subdirectory, country and traffic source. Loads its data from the backend API; falls back to its own browser cache when the backend is offline. |
| `data/` | PowerShell pipeline, all in one folder: the on-page crawler (scores each page 0-1 on crawl, meta, content, links, schema and other, writes an issue log), the MongoDB export, index and Atlas-load scripts, the daily refresh `refresh-all.ps1`, and the dashboard saver. Crawl output (CSVs, `mongo_export/`, `tritorc_data.json`) is written here and is git-ignored. |
| `backend/` | Node.js backend: read-only API for the dashboard and daily ingest jobs for GA4, Search Console, PageSpeed, CrUX, real-user Core Web Vitals, paid advertising (Meta, Google Ads, LinkedIn), UptimeRobot and the SSL certificate. Also holds `gtm/` (web-vitals tag), `google-ads-script/` (daily export to a Sheet) and `tools/` (LinkedIn export converter, paid CSV import). |
| `docs/` | MongoDB schema and `ASK_CLAUDE.md` (the "Ask Claude" assistant: what it does, how an admin adds the key, what is sent to Anthropic, how it is deployed). |

## How the data flows

```
Google (GA4, Search Console, PageSpeed, CrUX) --> backend ingest jobs --> MongoDB Atlas --> backend API --> dashboard
Visitors' browsers (web-vitals tag in GTM) --> GA4 events --> backend job --> real-user Core Web Vitals
Meta, Google Ads (through a Sheet), LinkedIn (CSV export) --> paid_rows --> /api/paid/feed --> Paid advertising page
UptimeRobot + the site's TLS certificate --> uptime_daily / uptime_monitors --> uptime and SSL alerts
tritorc.com --> crawler --> MongoDB Atlas (audit scores and issues)
```

## Security

- Secrets live only in `.env` files and a Google service-account key file. Both are git-ignored.
- Copy `backend/.env.example` to `backend/.env` and fill it in. Never commit it.
- The backend API listens on `127.0.0.1` only and has no login. Add authentication before exposing it on a network.
- Analytics data files and exports are git-ignored on purpose.

## Setup

1. Create a MongoDB Atlas cluster and a database user.
2. `cd backend`, install dependencies with `npm install`, copy `.env.example` to `.env` and fill it in.
3. Follow `backend/SETUP_GOOGLE.md` to create the Google service account.
4. Start the API with `npm start`; run ingest jobs with `npm run ingest -- all`.
5. Open `dashboard/TRITORC_Website_SEO_Dashboard.html`.

Note: the PowerShell scripts in `data/` run from that folder (they read and write `tritorc_data.json`, the CSVs and `mongo_export/` next to themselves, and use `backend/` for the Node runtime and `.env`). The daily refresh crawls every page in the live registry (`tritorc-crawler.ps1 -All`), not just the first 200.
