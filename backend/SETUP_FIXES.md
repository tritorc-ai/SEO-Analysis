# Fix review (Issue log / SEO checklist -> suggested code fix -> admin approves -> pull request)

In the code window (**View code**) there is now a **Suggest a fix...** button. It opens a **side panel**:

1. **Inputs** - if the fix needs something from you (a description, a Tag Manager ID, alt text...), the panel shows the exact
   fields, with a **How to get this** list of steps under each one.
2. **Preview** - the exact lines that would change, red/green, per file. Nothing is changed yet.
3. **Submit for review** - stores the request. Still nothing is sent to GitHub.
4. **Review** (everyone, on the **Fix reviews** page) - anyone can open a request and watch it. **Only an admin** sees
   *Approve* and *Reject*.
5. **Approve** - the backend creates a **new branch** `seo-fix/fx-xxxxxx` on the website repository, commits exactly the
   reviewed change there and opens a **pull request into `main`**. It never writes to `main`. Nothing is published until
   someone merges that pull request.

## What it can fix (and when it refuses)

| Issue | What it does |
|---|---|
| Missing meta description / title | Adds or replaces a plain text value in the page's metadata. **If the value comes from the CMS** (Strapi) it changes no code and shows the CMS steps instead. |
| Canonical | Makes every canonical / `metadataBase` address use one host (for example `https://www.tritorc.com`), and adds a canonical to a page that inherits the layout's. |
| Image alt text | One field per image without `alt`; leave a field empty to skip an image. |
| Structured data (JSON-LD) | Adds a page-level JSON-LD block (type, name, description). |
| Google Tag Manager | Asks for the container ID, shows how to find it, then adds the head + body snippet. If it is already installed it says so. |
| Anything else | "No automatic fix yet": use the code window and edit by hand. |

It refuses (and tells you why) instead of guessing when: the text is built from CMS data; the page's metadata is produced by a
function (adding a second metadata export would break the Next.js build); a page file is too complex to patch safely.
Typed values are written as safe string literals / validated IDs, and a change that would unbalance a file's brackets is not generated.

## Which rows to click to see it work

Only 9 of the 107 checklist rows have an automatic fix; the rest say "no automatic fix yet" (they are about accounts, tools or content, not code).
Against the current website code:

| Where | Row | What you will see |
|---|---|---|
| SEO checklist, **whole site** | **D2** Check for one single WWW version | A real diff: `tritorc.com` -> `www.tritorc.com` in the layout (canonical and metadataBase). |
| SEO checklist, page **/contact-us** | **D6** Consolidate duplicate URLs with Canonical tag | A real diff in 2 files. |
| SEO checklist, page **/products** | **F8** Write a Compelling Meta Description | Asks for the text, then a real diff. |
| SEO checklist, page **/blog** | **H15** / JSON-LD | Asks type + name, then a real diff. |
| SEO checklist, page **/contact-us** | **F7** Meta Title | Explains the title comes from the CMS and lists the CMS steps (no code change). |
| SEO checklist, page **/contact-us** | **F15** Set Images Alt Text | "All images already have alt text". |
| SEO checklist, **whole site** | **A1** Install Google Tag Manager | "Already installed (GTM-...)". |

In the dashboard the page is chosen at the top of the SEO checklist page (pick one or paste its URL).

## Roles

- **Watcher** (default): can prepare, preview, submit and read everything.
- **Admin**: enters the admin key (**Admin sign-in** in the panel). Can approve or reject.
- Enforced by the backend, not the browser. With `FIX_ADMIN_KEY` unset **nobody** can approve.
- This is one shared key, and the names people type are not verified. It is meant for local validation. For production, tie
  admin to real logins (the `auth/` module already has `admin` / `editor` / `viewer` roles).

## Test it on your PC (nothing real is touched)

`backend/.env`:

```
GITHUB_TOKEN=<read-only token, see SETUP_GITHUB.md>
FIX_ADMIN_KEY=<any key you choose>
GITHUB_API=http://127.0.0.1:8791
GITHUB_WRITE_TOKEN=dry-run
```

1. Terminal 1: `node --env-file=.env backend/tools/dry-run-github.mjs` - reads go to the real GitHub, **writes are only printed here**.
2. Terminal 2: `npm start` in `backend/`.
3. Open the dashboard, **View code -> Suggest a fix...**, follow the steps, then **Admin sign-in** and approve.
   The first terminal prints the branch, files and pull request that *would* have been created. The panel labels it **Dry run**.

Automatic self-test (fake GitHub, no network, no token needed): `node backend/tools/test-fixes.mjs`

## Going live later

- Remove `GITHUB_API`, and put a real `GITHUB_WRITE_TOKEN` (fine-grained token on the website repo: **Contents: Read and write**,
  **Pull requests: Read and write**) in the backend environment. Keep it separate from the read-only `GITHUB_TOKEN`.
- Requests are stored in `backend/data/fix-requests.json` (git-ignored). On Render's free plan that disk is wiped on every
  redeploy: move the store to MongoDB before relying on it there.
- `dashboard/api/gate.js` (Vercel) does not forward `/api/fixes` yet; add it when you deploy there.
- A request goes **out of date** if a file changed on `main` after it was reviewed. The approval then stops with a clear message
  and the panel offers **Prepare it again on the latest code**.
