# GitHub code viewer (Issue log -> website code)

In the dashboard's **Issue log**, each issue has a **View code** button. It opens a window with the website code for that page
(from `tritorc-official/tritorc-website`), highlights the lines that matter for that issue type (title, meta description, H1,
canonical, alt text, JSON-LD, redirects, ...), and links each file on GitHub. The developer checks the code, then ticks
**"I checked the code: this issue is fixed"**, which sets the issue to *Resolved* (the **Done** tick box in the log does the same).

The repository is private, so the backend needs a **read-only** GitHub token. The token lives only in the backend `.env`
(or the Render environment); it is never sent to the browser.

## One-time setup

1. On GitHub, signed in as an owner/admin of `tritorc-official`: **Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> Generate new token**.
   - Resource owner: `tritorc-official`
   - Repository access: **Only select repositories** -> `tritorc-website`
   - Repository permissions: **Contents: Read-only** (Metadata: Read-only is added automatically). Nothing else.
   - Set an expiry you can live with and note the renewal date.
   - If the organisation requires approval for fine-grained tokens, an owner must approve it.
2. Put it in the backend settings:
   - Local: `backend/.env` -> `GITHUB_TOKEN=github_pat_...`
   - Render: add `GITHUB_TOKEN` under Environment (mark it secret).
   - Optional: `GITHUB_REPO` (default `tritorc-official/tritorc-website`) and `GITHUB_BRANCH` (default `main`).
3. Restart the backend. On Vercel nothing more is needed: `/api/code` is forwarded to the backend by `dashboard/api/gate.js`
   with the existing `API_TOKEN`.

## How it finds the code

The backend never accepts a file path from the browser. It takes the issue's page URL, strips a regional prefix
(`/ae/en/about-us` -> `/about-us`), and matches it against the repo's Next.js `app/**/page.tsx` routes (static folders win over
`[dynamic]` ones). It then shows that page, the layouts above it and the files it imports, and marks the lines relevant to the issue type.
Redirect and canonical issues also include `next.config.js` and `middleware.ts`.

Limits to know about:
- Text that comes from the CMS (Strapi) is not in the repo: the window shows the code that renders it, and says so.
- Dynamic routes (`[category]`, `[product]`, `blog/[slug]`) are one template for many pages.
- The dashboard shows the code on the configured branch (`main`). It does not re-crawl the live site: the daily crawler still decides
  whether the issue is gone, so a developer's tick is a manual sign-off.
- File contents are cached on the backend for 5 minutes, the file list for 10.
