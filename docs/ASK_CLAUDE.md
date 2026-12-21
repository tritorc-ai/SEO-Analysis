# Ask Claude (SEO dashboard)

A button at the top of the dashboard opens a side panel where anyone signed in can ask questions about the website in plain English
("Which pages lost the most clicks?", "Which product pages have poor Core Web Vitals on mobile?", "How is paid advertising doing this month?").
Claude answers from the dashboard's own data. It is built the same way as Ask Claude in the Lead Desk CRM.

## What it can and cannot do

- **Read only.** The server gives Claude fifteen read-only tools that run on the server against the data the dashboard shows. Claude cannot change, delete or send anything.
- **The key stays on the server.** The server calls Anthropic's API itself (`POST https://api.anthropic.com/v1/messages`, no SDK). The key is never sent to a browser; the dashboard only ever learns its last four characters, and only administrators see even that.
- **Honest about gaps.** Claude is told to quote numbers exactly as the tools return them, never invent numbers, and say when data is missing or old. It has a `site_status` tool for refresh times, uptime, SSL expiry and a list of things this dashboard does not store.

### The tools (all in `backend/src/ask.js`)

| Tool | Answers questions such as |
|---|---|
| `site_overview` | Sessions, users, engagement, organic and paid-search sessions, clicks, impressions, CTR, position, form submissions, uptime, channels, device and country mix for a date range, compared with the previous period of the same length. |
| `trend` | One metric by day, week or month ("when did clicks drop?"). |
| `pages` | Top and bottom pages by clicks, impressions, position, CTR, sessions or change; pages stuck on page two; filter by group, path, region. |
| `queries` | Search Console queries with brand/non-brand, impression and position filters (growth opportunities). |
| `page_detail` | One page: search and traffic numbers, audit score and components, Lighthouse, Core Web Vitals, its queries and issues. |
| `core_web_vitals` | LCP, INP, CLS and Lighthouse per page, mobile or desktop, with good / needs improvement / poor counts. |
| `audit` | Crawler audit scores (mean, median, lowest pages, weakest component) and the issue log (counts, open critical issues, evidence and fix). |
| `paid_summary` | Meta, Google Ads and LinkedIn spend, clicks, CTR, CPC, conversions and leads by platform, account, campaign or month; each currency kept separate. |
| `aeo_geo` | AEO (answer-engine) and GEO (AI-tool) readiness: mean scores, the share of pages passing, the most common gaps, the AI-crawler robots.txt and llms.txt checks, and the weakest pages with what each is missing. |
| `seo_checklist` | The SEO checklist (119 parameters in 9 sections): progress by section and the latest ticks and notes the team saved, or one page's parameters as done, pending or automatic. |
| `clarity` | Microsoft Clarity behaviour: rage clicks, dead clicks, quick-backs, scroll depth, active time for the site (last 3 days, devices, channels, referrers), by page, as a daily trend, or by device. |
| `speed_issues` | The failing Lighthouse audits behind poor Core Web Vitals for one page (what is slow, time and bytes it would save, the LCP element), or the worst pages and the issues common to many pages. |
| `backlinks` | Referring domains (authority, dofollow, links, suspicious flags), most linked pages and anchor texts from the export bundled with the dashboard. |
| `marketing_report` | The Medium-wise and ROI tabs in rupees: leads, quotes, sales and ad spend by medium or channel (`medium`, `roi`, `funnel`), campaigns, keywords, creatives, product, industry, and web traffic by device, landing page, geography, hour or attribution. Sums by any column or by month, with filters. Reads the Lead Desk and ERPNext live (totals only, no names). |
| `site_status` | Data freshness per background job (including Clarity), first and last day stored, uptime for 7/30/90 days, SSL expiry, paid-data coverage, what other data exists, and what is not stored. |

What Claude cannot answer, and says so: keyword rank history (only the latest Search Console window of queries is stored), backlink imports someone made in their own browser (only the export bundled with the dashboard is visible, and it is as old as its date), issue status edits made in a browser, and anything on the separate Social media dashboard. On the SEO checklist only manual ticks and notes are stored on the server; parameters with an automatic check are worked out in the browser, so Claude can say which parameters are automatic but not their result. Page and query figures are the latest 28-day window compared with the 28 days before, as on the Page explorer; the site-wide, paid and report numbers follow the chosen date range. Clarity only reaches back 1 to 3 days plus what the dashboard stored since. The checklist wording, the AEO/GEO signal names and the backlink export are read from the dashboard page itself (`dashboard/TRITORC_Website_SEO_Dashboard.html`), so they always match what people see.

## Setting it up (administrator)

1. Open **console.anthropic.com**, sign in, add credit under **Plans and billing** (the API is billed separately from the Claude chat subscription), and create a key under **API keys**.
2. Sign in to the dashboard as an administrator, open **Connections**, find **Ask Claude** at the top, paste the key, press **Save key**, then **Test the connection**.
3. Choose the model (default `claude-sonnet-5-5`; also `claude-opus-5-5` and `claude-haiku-5-5`), the number of questions per person per day (default 60, 0 = no limit) and switch it on or off.

Alternatively set `ANTHROPIC_API_KEY` in `/etc/tritorc/api.env` and restart the API; an environment key always wins over a saved one, and the page then shows "from the server settings".

The same screen lists the last questions asked (who, what, tools used, tokens, result).

## Who is asking, and who is an administrator

nginx asks the sign-in service (`auth/`) who the person is. For `/api/ask` only, nginx then passes the login, name and role to the API in `X-Tritorc-User`, `X-Tritorc-Name` and `X-Tritorc-Role`, together with `X-Tritorc-Proxy`, a long random secret (`ASK_PROXY_SECRET`) that proves the headers came from nginx and not from someone typing them. The API ignores the identity headers unless the secret matches.

- **Anyone signed in** (admin, editor or viewer with access to the SEO dashboard) can ask questions. Each person has their own daily counter, keyed by sign-in login. A question takes its slot when it starts and gives it back if it fails, so several questions sent at once cannot go over the limit.
- **Time limit:** one question gets 150 seconds in total (model calls and tools together; each call is cut off at the remaining time, and a retry only happens if enough time is left), so it always ends before nginx's 180 s cut-off. If time runs out after some work, Claude says so instead of failing.
- **Administrators only** can save or remove the key, change the model, the limit or the on/off switch, test the connection and read the question log. This is enforced in the API (`PUT /api/ask/settings`, `POST /api/ask/test`, `GET /api/ask/log` answer 403 to anyone else); hiding the screen in the page is only a convenience.
- **Without a valid identity** (the secret is not set, or the request did not come through nginx) nobody counts as an administrator, and all questions share one counter (`(shared)`). The key can then only come from `ANTHROPIC_API_KEY`.
- Settings changes from the browser must come from the dashboard page itself (the `Origin` header has to match), on top of the sign-in cookie being `SameSite=Lax`.

## What is sent to Anthropic

- The question, up to the last 14 chat messages (4,000 characters each), a system prompt with today's date and the person's name, and the names of the dashboard page and the page path being looked at.
- Tool results: page paths and titles, search queries, traffic, search, behaviour and ad numbers, issue evidence and fixes, checklist ticks and notes, and the marketing totals of the medium-wise and ROI reports (lead, quotation and sales counts and rupee values per medium, campaign and so on: totals only, never lead names). Each result is size-limited. Anyone who can open the dashboard can already see these on the Medium-wise & ROI tab.
- **E-mail addresses and phone numbers are masked** (`[email]`, `[phone]`) in everything sent: the questions people type, the earlier answers kept in the chat, the person's name in the prompt, every tool result, and the questions in the log. This is done on the server, so it does not depend on the page.
- Not sent: the Anthropic key, Mongo credentials, ad-platform tokens, user accounts or passwords.
- Check Anthropic's current terms for how API data is handled before switching it on.

## Speed

A question is normally two model calls (Claude asks for data, then answers). What keeps it quick:

- **Prompt caching:** the tool list and the fixed part of the system prompt are marked `cache_control: ephemeral`, so repeated questions within about 5 minutes reuse them instead of re-reading them. The parts that change per question (date, name, current page) come after the cached part.
- **Parallel work:** the dashboard data loads while the first model call is under way, and the tools of one step run side by side (at most 4).
- **Cached sources:** database reads (paid feed, checklist, speed audits) and the Medium-wise/ROI report feeds are kept for 60 seconds and shared by parallel questions (`ASK_CACHE_MS`, 0 switches it off); failed reads are never kept. The dashboard state is not rebuilt for a question: the API's already-held copy (up to 15 minutes old, refreshed in the background once a minute old, and warmed when the API starts) is used. The page's own checklist and backlink wording is re-read only when the HTML file changes. `site_status` only reads the database; it never calls the Lead Desk, ERPNext or any live uptime check.
- **Smaller answers:** tool results list fewer rows by default and drop empty fields inside lists; `max_tokens` is 1200. The prompt tells Claude to use as few tools as possible, to ask for independent ones together, and to answer as soon as the data arrives.

Every question writes its timing to `ask-log.jsonl` (admins can read it with `GET /api/ask/log`): `ms` (total), `rounds_ms` (each model call), `tools_ms` (each tool), `state_ms` (waiting for the dashboard data), `in`/`out` tokens and `tokens_cache_read` / `tokens_cache_write`. Remaining time is mostly the model's own latency.

## Where things are stored on the server

`backend/.ask-data/` (git-ignored; override with `ASK_DATA_DIR`), created with owner-only permissions:

| File | Contents |
|---|---|
| `secrets.json` | The saved API key (only if an administrator saved one in the dashboard). |
| `settings.json` | Model, daily limit, on/off. |
| `usage.json` | Today's question count per person. |
| `ask-log.jsonl` | One line per question, test or settings change (no key, e-mails and phones masked). Rotated at 5 MB to `ask-log.jsonl.old`. |

Nothing in this folder is committed. The key is also scrubbed from any error text before it is logged or returned.

## Deployment (Lightsail server)

The code is in the existing API process, so the service to restart is **`tritorc-api`**. There is no new service and no new port. Nothing in this change touches `auth/`.

The server's working tree in `/opt/tritorc` can hold local changes of its own (for example the sign-in code files in `auth/`). Bring in the new commits without overwriting them: a fast-forward only, run as the `tritorc` user that owns the folder (never as root, which would leave root-owned files behind), and never `git reset`, `git checkout .` or `git stash` there.

```
cd /opt/tritorc
sudo -u tritorc git status --short                 # expect only your local auth/ files; nothing under backend/, dashboard/ or deploy/
sudo -u tritorc git fetch origin feat/ask-claude-checklist
sudo -u tritorc git merge --ff-only FETCH_HEAD     # refuses (changes nothing) if it cannot fast-forward; leaves local auth/ edits alone
sudo bash /opt/tritorc/deploy/aws-lightsail/enable-ask-claude.sh
```

(Once the branch is merged into the branch the server follows, a plain `sudo -u tritorc git -C /opt/tritorc pull --ff-only` does the same.) `git merge --ff-only` and `git pull --ff-only` only stop when an incoming commit changes a file that has local edits; this change adds files and edits `backend/`, `dashboard/`, `docs/`, `deploy/`, `README.md` and `.gitignore`, so the local `auth/` edits are not in its way.

`enable-ask-claude.sh` (safe to re-run, and it does not pull or reset anything):

1. checks that the new code is on disk and that the sign-in service is already set up in the nginx site,
2. adds `ASK_PROXY_SECRET=<random>` to `/etc/tritorc/api.env` if it is not there,
3. adds one `location /api/ask { ... }` block to the SEO nginx site (`deploy/aws-lightsail/patch-nginx-ask.py`). The shared secret is **not** written into the site file: it goes into `/etc/nginx/snippets/tritorc-ask-proxy.conf` (mode 640, owner root, group `www-data`) and the block only has `include /etc/nginx/snippets/tritorc-ask-proxy.conf;`. Re-running refreshes that file. The site file is backed up in `/root`; if `nginx -t` fails the site file and the snippet are both put back. The existing `location /api/ {` is not changed. The new block also raises the read timeout to 180 s because a question can take a minute,
4. reloads nginx and restarts `tritorc-api`.

The dashboard page is served from the same folder, so the merge updates it. Then an administrator adds the key as above.

Requirements: Node 22 (already required), outbound HTTPS from the server to `api.anthropic.com`. If the test button says it cannot reach Anthropic and the server has IPv6 problems, add `NODE_OPTIONS=--dns-result-order=ipv4first` to `/etc/tritorc/api.env` (the sign-in service needed the same for Brevo).

Not supported: the older Render + Vercel deployment (its gate only forwards `/api/state` and `/api/paid/feed`); there the button simply does not appear.

To switch the feature off without touching the key: Connections, Ask Claude, **Switched off**. To remove it completely: `git revert` the commit; the saved files in `.ask-data/` can be deleted.

## Local testing

```
cd backend
npm ci
npm test
```

The tests build the dashboard state with the real `buildState()` from an in-memory fake of MongoDB (including AEO/GEO signals and Clarity snapshots), run every tool on it (the checklist, speed, report and backlink tools get small stand-ins for their data sources, and read the real dashboard HTML for the checklist wording), and run the whole tool-use loop and the HTTP routes against a tiny fake Anthropic server (`ANTHROPIC_BASE_URL`). They need no key and no database.
