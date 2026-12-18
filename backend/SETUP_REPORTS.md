# Medium-wise & ROI reports (13 tabs)

Dashboard page **Medium-wise & ROI reports**: Device, Medium, Campaign, Keyword, Creative, Landing page, Geography, Product / service,
Industry, Funnel & quality, Attribution, Time and ROI summary. Every tab has the same layout as the Medium table: frozen identity columns,
range totals and ratios, then one column per day of the financial year, plus a summary (what is going right, wrong and what to do next).
**Nothing on these tabs is sample data.** A tab only has the columns its real source can fill; a tab with no data says so.

## Where each tab's numbers come from

| Tab | Source | Columns filled |
|---|---|---|
| Device | GA4, daily by device and visitor country | sessions, engaged sessions, engagement time, key events |
| Medium | Lead Desk + ERPNext + ad platforms (`/api/leaddesk/medium-daily`) | spends, leads, rejected, lost, pending, contact, quotes, sales |
| Campaign | `paid_rows` (Google Ads sheet, Meta, LinkedIn) + Lead Desk leads that carry an **Ad Campaign ID** | impressions, clicks, spend, conversions, leads, quotes, sales |
| Keyword | Lead Desk field **Google Ad Keywords** | leads, quotes, sales (impressions / clicks / spend per keyword need the Google Ads search-term feed: not connected) |
| Creative | Meta Marketing API at ad level (`paid_ad_rows`, job `metaads`) | impressions, reach, clicks, conversions, spend (Meta only; the Lead Desk cannot say which ad a lead came from) |
| Landing page | GA4, daily by landing page and source / medium | sessions, engagement, key events |
| Geography | GA4 by country / region + Lead Desk **Country** and **India State** | sessions, leads, quotes, sales |
| Product / service | Lead Desk **Main Category / Product Category / Product Name** | leads, RFQs, quotes, sales |
| Industry | Lead Desk **Industry Type / Customer Type** | leads, RFQs, quotes, sales |
| Funnel & quality | Lead Desk + ERPNext + ad spend | see the definitions below |
| Attribution | GA4 first-user vs session source / medium / campaign | sessions, engaged sessions, key events, assisted sessions |
| Time | GA4 by hour block and weekday + Lead Desk leads per weekday | sessions, leads, quotes, sales |
| ROI summary | Lead Desk + ERPNext + ad spend, by team and channel | spend, leads, RFQs, quotes, sales, ROAS, CAC |

Not available in any feed, so not shown: gross profit / marketing ROI (ROAS is shown instead), the time of day a lead arrived (the Lead Desk keeps the date only),
leads by device, and per-ad data for Google Ads and LinkedIn.

## Definitions (Funnel & quality)

* **Spam** = Junk disposition, or a rejection reason mentioning spam / junk / invalid / fake. **Duplicate** = rejection reason "duplicate".
* **Rejected** = rejected, junk or unqualified for any other reason. **Valid** = none of those.
* **MQL** = valid lead graded A, B or C in the Lead Desk ("ABC Lead Qualification", not D, not ungraded), or already worked by sales. **SQL** = valid lead the sales team has worked: contact established, quoted, won or lost, or an RFQ source.
* **RFQ** = valid lead where the customer asked for a quotation (source contains RFQ / "Get a Quote" / quote form) or a quote was sent.
* Quotes and sales use the same rules as the Medium table (ERPNext quotations and sales orders first, the Lead Desk values otherwise).

Web traffic has no team in GA4, so it is assigned from the visitor's country: India = Domestic, UAE / Saudi Arabia / Qatar / Oman / Kuwait / Bahrain = UAE,
United States and Canada = USA, European countries = Europe, Latin America = LATAM, Asia-Pacific = APAC, anything else = "Other countries"
(`teamOfCountry` in `src/jobs/ga4dims.js`). Paid / Organic comes from the GA4 default channel group.

## Backend

* `GET /api/leaddesk/report-daily?report=<tab>&from=YYYY-MM-DD&to=YYYY-MM-DD` (gzip when the browser accepts it). Code: `src/reports.js`.
* Daily jobs (in the `deep` group, which the *Daily ingest* workflow already runs; the same secrets are used):
  * `npm run ingest -- ga4dims` fills `ga4_dim_daily` (device, geography, landing page, hour, touch; last `GA4_DIM_DAYS` = 400 days; about a minute).
  * `npm run ingest -- metaads` fills `paid_ad_rows` (Meta ads per day; last `META_AD_DAYS` = 120 days).
* The Lead Desk tabs need `LEADDESK_KEY` (and `ERP_URL`, `ERP_KEY`, `ERP_SECRET` for ERPNext), exactly as the Medium table already does.

## Importing an ad report by hand (when a feed is behind)

If the Google Ads sheet script or an ad API is not up to date, export a daily campaign report from the platform and load it:

```
node --env-file=.env src/jobs/paidimport.js <file.csv> google --dry    # check first: nothing is written
node --env-file=.env src/jobs/paidimport.js <file.csv> google          # then load it
```

* Google Ads: a campaign report segmented by **Day**, with the columns Day, Account, Campaign, Campaign ID, Campaign type, Currency code, Impressions, Clicks, Cost, Conversions. Download as .csv.
* Meta: Ads Reporting, breakdown **Day**, level Campaign, export CSV. Use `meta` as the platform.
* Rows are matched on date + platform + account + campaign id, so loading the same file twice, or overlapping files, updates instead of duplicating. Account labels and campaign ids already stored are reused.
* The database is shared, so a load from any computer reaches the dashboard on Render. The scheduled feeds keep working next to it.
