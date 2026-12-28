# Backlink opportunities: how the data is kept up to date

The dashboard tab **Backlink opportunities** shows where TRITORC can earn new links: the marketing team's industrial
register (99 routes) and the sites that qualified from the Backlink Repository (8,274 entries screened). The data is
embedded in `dashboard/TRITORC_Website_SEO_Dashboard.html` as `BL_OPPS`.

| What | How often | How |
|---|---|---|
| Traffic rank (Tranco), site up/down, statuses | **Automatic, every Monday 06:00 IST** | GitHub Action `backlink-weekly.yml` runs `weekly-check.mjs` and commits the page |
| Putting the new page live | **Automatic, within 5 minutes of a commit** | `deploy/aws-lightsail/auto-deploy.sh` on the server (one-time install below) |
| Re-screening the Backlink Repository, Majestic Trust Flow | Manual, about once a quarter | `full-refresh.mjs` (below). Needs a Toolzbuy login, which cannot run unattended |
| Pricing and contacts for sites that block robots | Manual | Open the site, fill the workbook, run `full-refresh.mjs build` |

## Automatic weekly check

- Runs by itself every Monday (several start times, because GitHub often delays or skips scheduled jobs; only the first
  one does the work). To run it now: GitHub > Actions > *Backlink opportunities weekly check* > Run workflow.
- It checks out the branch named in the repository variable **`DASHBOARD_BRANCH`** (Settings > Secrets and variables >
  Actions > Variables). Set it to the branch the server runs (`git -C /opt/tritorc rev-parse --abbrev-ref HEAD`).
  Without it the default branch is used.
- Rules applied: a site whose submission page fails two checks becomes **Page / site down** (not counted as qualified)
  and is restored automatically when it comes back; a site without Majestic data must stay in Tranco's top 200,000,
  otherwise it becomes **Low traffic**. Industrial routes that stop loading become **Check - site not reachable**.
- Try it locally without changing anything: `node tools/backlink-opportunities/weekly-check.mjs --dry-run`

## Automatic deploy (one-time setup on the Lightsail server)

```
sudo -u tritorc git -C /opt/tritorc pull --ff-only
sudo bash /opt/tritorc/deploy/aws-lightsail/install-auto-deploy.sh
```
Every 5 minutes the server fast-forwards to new commits of the branch it is on. Page changes are live at once; backend
or auth changes reinstall and restart that service and roll back if it fails; nginx/deploy changes are only logged
("manual step needed"). Log: `/var/log/tritorc-deploy.log`. Turn off: `sudo systemctl disable --now tritorc-seo-deploy.timer`.

## Full refresh (manual parts)

Inputs live in `tools/backlink-opportunities/data/`, which is **git-ignored on purpose**: the repository is public and
the Backlink Repository list is a paid product. Run once: `cd tools/backlink-opportunities && npm install`.

1. **Backlink Repository** (log in at repo.accesstool.in through Toolzbuy). On the dashboard page, run this in the
   browser console; it reads all 21 category tables and copies them as `backlinks_raw.tsv` (paste into `data/`):
   ```js
   const cats={"press-release-websites":"Press Release","guest-blogging-websites":"Guest Blogging","business-listings-local-citations":"Business Listings","forum-submission":"Forum Submission","social-bookmarking":"Social Bookmarking","article-submission":"Article Submission","question-and-answer-websites":"Q&A","web-2-0":"Web 2.0","micro-blogging-websites":"Micro Blogging","job-posting-websites":"Job Posting","podcast-submission":"Podcast Submission","classified-listing-ad-posting":"Classified Listings","rss-feed-submission":"RSS Feed Submission","ppt-pdf-submission":"PPT & PDF Submission","event-submission":"Event Submission","infographic-submission":"Infographic Submission","video-submission":"Video Submission","image-submission":"Image Submission","directory-link-submission":"Directory Submission","seo-audit-sites":"SEO Audit Sites","rough-draft-links":"Rough Draft Links"};
   const dash=new DOMParser().parseFromString(await (await fetch('/dashboard')).text(),'text/html');
   const links=[...dash.querySelectorAll('a')].filter(a=>/read more/i.test(a.textContent)).map(a=>a.getAttribute('href'));
   const out=['category\turl\tda'];
   for(const href of links){const slug=href.replace(/^https?:\/\/[^/]+\//,'').replace(/\/$/,'');const d=new DOMParser().parseFromString(await (await fetch(href)).text(),'text/html');const tb=d.querySelector('table');if(!tb)continue;
     for(const tr of tb.querySelectorAll('tbody tr')){const c=[...tr.cells].map(x=>x.textContent.trim());
       if(slug==='seo-audit-sites')out.push(['SEO Audit Sites',c[1],''].join('\t')); else out.push([cats[slug]||slug,c[0],c[1]||''].join('\t'))}}
   copy(out.join('\n')); out.length-1
   ```
   The SEO Audit Sites table has no header row, so its first site (https://www.scamadviser.com) is read as the header:
   add it by hand. The run on 21-Dec-2026 returned 8,274 rows.
   If the repository adds or renames a category, add it to `cats` above and to `FIT` in `full-refresh/build-workbook.js`.
2. `node full-refresh.mjs shortlist` builds the workbook and writes `data/domains.txt` (domains to check).
3. **Majestic** (Toolzbuy > Majestic > Site Explorer). For each domain in `domains.txt`, read Trust Flow, Citation Flow,
   referring domains, primary topic and last crawl into `data/metrics.json` as
   `{"domain": {"tf": 37, "cf": 36, "rd": 15312, "topic": "Business/Directories", "lastCrawl": "2026-12-19 07:16:08"}}`.
   The shared account can rate-limit (it stopped after 169 domains on 22-Dec-2026); one lookup every 7 seconds or more got
   through 158 domains on 24-Dec-2026. The 327 domains shortlisted then all have data.
   The 112 added on 28-Dec-2026 (mostly press release sites) do not, because the Toolzbuy plan had expired: they were
   judged on Tranco rank, and 44 were left as "Check DA" by choice.
4. `node full-refresh.mjs auto` refreshes Tranco ranks and visits every shortlisted page (about 15 minutes).
5. Optional: sites that block robots can be opened in a browser and recorded in `data/chrome.json`;
   big platforms' standard terms are in `data/platforms.json`. Look at every newly
   qualified site before publishing: old Trust Flow hides hijacked or closed domains. Record those in `data/chrome.json` as
   `{"dead": true, "ti": "reason", "on": "24-Dec-2026"}` and they are listed as down.
6. `node full-refresh.mjs build` writes `data/Tritorc_Backlink_Qualification.xlsx`, prints an audit (totals, rules,
   source values), and writes the data into the dashboard page. Review the audit, commit the page, push to the branch.

The industrial register (`data/doc_backlinks.json`) comes from the marketing team's Word document
*TRITORC Free Industrial Backlink Opportunities*; regenerate it when that document changes.
