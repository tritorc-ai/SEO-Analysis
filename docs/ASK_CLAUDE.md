# Ask Claude (SEO dashboard)

A button at the top of the dashboard opens a side panel where anyone signed in can ask questions about the website in plain English
("Which pages lost the most clicks?", "Which product pages have poor Core Web Vitals on mobile?", "How is paid advertising doing this month?").
Claude answers from the dashboard's own data. It is built the same way as Ask Claude in the Lead Desk CRM.

## What it can and cannot do

- **Read only.** The server gives Claude nine read-only tools that run on the server against the data the dashboard shows. Claude cannot change, delete or send anything.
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
| `site_status` | Data freshness per background job, first and last day stored, uptime for 7/30/90 days, SSL expiry, paid-data coverage, and what is not stored. |

What the dashboard's database does **not** hold, so Claude will say it cannot answer: backlink data (imports live in each person's browser), AEO/GEO (AI-search) scores, Microsoft Clarity, a checklist/task tracker, and rank history (only the latest Search Console window of queries is stored). Page and query figures are the latest 28-day window compared with the 28 days before, as on the Page explorer; the site-wide and paid numbers follow the chosen date range.

## Setting it up (administrator)

1. Open **console.anthropic.com**, sign in, add credit under **Plans and billing** (the API is billed separately from the Claude chat subscription), and create a key under **API keys**.
2. Sign in to the dashboard as an administrator, open **Connections**, find **Ask Claude** at the top, paste the key, press **Save key**, then **Test the connection**.
3. Choose the model (default `claude-sonnet-5-5`; also `claude-opus-5-5` and `claude-haiku-5-5`), the number of questions per person per day (default 60, 0 = no limit) and switch it on or off.

Alternatively set `ANTHROPIC_API_KEY` in `/etc/tritorc/api.env` and restart the API; an environment key always wins over a saved one, and the page then shows "from the server settings".

The same screen lists the last questions asked (who, what, tools used, tokens, result).

## Who is asking, and who is an administrator

nginx asks the sign-in service (`auth/`) who the person is. For `/api/ask` only, nginx then passes the login, name and role to the API in `X-Tritorc-User`, `X-Tritorc-Name` and `X-Tritorc-Role`, together with `X-Tritorc-Proxy`, a long random secret (`ASK_PROXY_SECRET`) that proves the headers came from nginx and not from someone typing them. The API ignores the identity headers unless the secret matches.

- **Anyone signed in** (admin, editor or viewer with access to the SEO dashboard) can ask questions. Each person has their own daily counter, keyed by sign-in login.
- **Administrators only** can save or remove the key, change the model, the limit or the on/off switch, test the connection and read the question log. This is enforced in the API (`PUT /api/ask/settings`, `POST /api/ask/test`, `GET /api/ask/log` answer 403 to anyone else); hiding the screen in the page is only a convenience.
- **Without a valid identity** (the secret is not set, or the request did not come through nginx) nobody counts as an administrator, and all questions share one counter (`(shared)`). The key can then only come from `ANTHROPIC_API_KEY`.
- Settings changes from the browser must come from the dashboard page itself (the `Origin` header has to match), on top of the sign-in cookie being `SameSite=Lax`.

## What is sent to Anthropic

- The question, up to the last 14 chat messages (4,000 characters each), a system prompt with today's date and the person's name, and the names of the dashboard page and the page path being looked at.
- Tool results: page paths and titles, search queries, traffic, search and ad numbers, issue evidence and fixes. Each result is size-limited.
- **E-mail addresses and phone numbers are masked** (`[email]`, `[phone]`) in everything sent, including questions in the log.
- Not sent: the Anthropic key, Mongo credentials, ad-platform tokens, user accounts or passwords.
- Check Anthropic's current terms for how API data is handled before switching it on.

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

The code is in the existing API process, so the service to restart is **`tritorc-api`**. There is no new service and no new port.

```
sudo -u tritorc git -C /opt/tritorc pull
sudo bash /opt/tritorc/deploy/aws-lightsail/enable-ask-claude.sh
```

`enable-ask-claude.sh` (safe to re-run):

1. adds `ASK_PROXY_SECRET=<random>` to `/etc/tritorc/api.env` if it is not there,
2. adds one `location /api/ask { ... }` block to the SEO nginx site (`deploy/aws-lightsail/patch-nginx-ask.py`; it needs the sign-in service already installed, keeps a backup in `/root`, and restores it if `nginx -t` fails). That block also raises the read timeout to 180 s because a question can take a minute,
3. reloads nginx and restarts `tritorc-api`.

The dashboard page (`dashboard/TRITORC_Website_SEO_Dashboard.html`) is served from the same folder, so the `git pull` updates it. Then an administrator adds the key as above.

Requirements: Node 22 (already required), outbound HTTPS from the server to `api.anthropic.com`. If the test button says it cannot reach Anthropic and the server has IPv6 problems, add `NODE_OPTIONS=--dns-result-order=ipv4first` to `/etc/tritorc/api.env` (the sign-in service needed the same for Brevo).

Not supported: the older Render + Vercel deployment (its gate only forwards `/api/state` and `/api/paid/feed`); there the button simply does not appear.

To switch the feature off without touching the key: Connections, Ask Claude, **Switched off**. To remove it completely: `git revert` the commit; the saved files in `.ask-data/` can be deleted.

## Local testing

```
cd backend
npm ci
npm test
```

The tests build the dashboard state with the real `buildState()` from an in-memory fake of MongoDB, run every tool on it, and run the whole tool-use loop and the HTTP routes against a tiny fake Anthropic server (`ANTHROPIC_BASE_URL`). They need no key and no database.
