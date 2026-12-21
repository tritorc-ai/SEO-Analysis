// Shared test data: an in-memory MongoDB with the documents state.js reads, and a small paid-advertising feed.
export const NOW = new Date('2026-12-21T10:00:00Z'), SITE = 'tritorc';
const d = (s) => new Date(s + 'T00:00:00Z');
const addDays = (s, n) => new Date(d(s).getTime() + n * 864e5).toISOString().slice(0, 10);

/* ---- an in-memory MongoDB with just the calls buildState makes ---- */
export function fakeDb(c) {
  const cursor = (rows) => { let r = rows.slice(); const o = { sort(s) { const [k, dir] = Object.entries(s)[0]; r.sort((a, b) => (a[k] < b[k] ? -dir : a[k] > b[k] ? dir : 0)); return o; }, limit(n) { r = r.slice(0, n); return o; }, toArray: async () => r }; return o; };
  return { collection: (n) => ({ find: () => cursor(c[n] || []), findOne: async () => (c[n] || [])[0] || null }) };
}
export function fixture() {
  const c = { pages: [], ga4_daily: [], gsc_daily: [], page_metrics: [], queries: [], lighthouse_runs: [], cwv_field: [], page_audits: [], issues: [], audience_snapshots: [], sync_log: [], sites: [{ siteId: SITE, url: 'https://www.tritorc.com', brandTerms: 'tritorc,tritork' }], uptime_daily: [], uptime_monitors: [] };
  const P = [['/', 'Homepage', 1], ['/products/hydraulic-torque-wrench', 'Product', 1], ['/products/bolt-tensioners', 'Product', 2], ['/blog/what-is-hot-tapping', 'Blog', 3]];
  for (const [path_, group, pri] of P) c.pages.push({ siteId: SITE, path: path_, group, priority: pri, region: 'Global', title: 'TRITORC ' + path_, targetKeyword: path_ === '/' ? null : 'torque wrench', indexStatus: 'Indexed', inRegistry: true });
  // 60 days to 2026-12-20; the last 30 days are better than the 30 before
  for (let i = 60; i >= 1; i--) {
    const day = addDays('2026-12-21', -i), recent = i <= 30;
    c.ga4_daily.push({ siteId: SITE, date: d(day), users: recent ? 200 : 100, newUsers: 80, sessions: recent ? 300 : 150, engagedSessions: recent ? 150 : 60, engagementSeconds: 6000, keyEvents: 2, channels: { 'Organic Search': recent ? 120 : 50, Direct: 100, 'Paid Search': 20 }, events: { form_submit: recent ? 3 : 1, quote_request: 1, file_download: 2, whatsapp_click: null, phone_click: null } });
    c.gsc_daily.push({ siteId: SITE, date: d(day), clicks: recent ? 40 : 20, impressions: recent ? 2000 : 1500, positionSum: (recent ? 2000 : 1500) * (recent ? 9 : 12) });
    if (i <= 20) c.uptime_daily.push({ siteId: SITE, monitorId: '1', date: d(day), uptimePct: i === 5 ? 98.5 : 100, avgResponseMs: 150 });
  }
  const we = d('2026-12-20'), wp = d('2026-11-22');
  const pm = (path_, src, end, o) => c.page_metrics.push({ siteId: SITE, path: path_, source: src, windowEnd: end, ...o });
  pm('/', 'gsc', we, { clicks: 300, impressions: 9000, positionSum: 9000 * 8 }); pm('/', 'gsc', wp, { clicks: 250, impressions: 8000, positionSum: 8000 * 9 });
  pm('/products/hydraulic-torque-wrench', 'gsc', we, { clicks: 120, impressions: 8000, positionSum: 8000 * 11 }); pm('/products/hydraulic-torque-wrench', 'gsc', wp, { clicks: 200, impressions: 9000, positionSum: 9000 * 7 });
  pm('/products/bolt-tensioners', 'gsc', we, { clicks: 15, impressions: 3000, positionSum: 3000 * 15 });
  pm('/', 'ga4', we, { sessions: 900, engagedSessions: 500, views: 1500, organicSessions: 400, paidSessions: 50, formSubmits: 6 }); pm('/', 'ga4', wp, { sessions: 800, engagedSessions: 400 });
  pm('/products/hydraulic-torque-wrench', 'ga4', we, { sessions: 400, engagedSessions: 180, views: 600, organicSessions: 250, paidSessions: 10 });
  const q = (query, path_, clicks, impressions, position) => c.queries.push({ siteId: SITE, windowEnd: we, query, path: path_, clicks, impressions, position });
  q('tritorc', '/', 90, 400, 1.2); q('hydraulic torque wrench', '/products/hydraulic-torque-wrench', 60, 3000, 6); q('hydraulic torque wrench price', '/products/hydraulic-torque-wrench', 5, 2500, 14.5);
  q('bolt tensioner', '/products/bolt-tensioners', 3, 1800, 12); q('call us +91 98765 43210', '/', 0, 100, 30); q('old', '/', 1, 1, 3); c.queries.push({ siteId: SITE, windowEnd: wp, query: 'stale window row', path: '/', clicks: 1, impressions: 1, position: 1 });
  for (const [path_, p, s] of [['/', 70, 95], ['/products/hydraulic-torque-wrench', 45, 90]]) c.lighthouse_runs.push({ siteId: SITE, path: path_, strategy: 'mobile', runAt: d('2026-12-19'), performance: p, seo: s });
  c.cwv_field.push({ siteId: SITE, scope: 'origin', formFactor: 'phone', fetchedAt: d('2026-12-19'), source: 'crux', lcpSeconds: 3.0, inpMs: 180, cls: 0.05 });
  c.cwv_field.push({ siteId: SITE, scope: 'url', path: '/products/hydraulic-torque-wrench', formFactor: 'phone', fetchedAt: d('2026-12-19'), source: 'crux', lcpSeconds: 4.6, inpMs: 250, cls: 0.12 });
  c.cwv_field.push({ siteId: SITE, scope: 'url', path: '/', formFactor: 'phone', fetchedAt: d('2026-12-19'), source: 'rum', lcpSeconds: 2.1, inpMs: 150, cls: 0.02 });
  c.page_audits.push({ siteId: SITE, runId: 'r1', path: '/', scores: { crawl: 1, meta: 0.9, content: 0.8, links: 1, schema: 0.5, other: 1 } });
  c.page_audits.push({ siteId: SITE, runId: 'r1', path: '/products/hydraulic-torque-wrench', scores: { crawl: 1, meta: 0.4, content: 0.5, links: 0.6, schema: 0, other: 0.8 } });
  const is = (key, path_, type, sev, status, ev) => c.issues.push({ siteId: SITE, issueKey: key, path: path_, type, severity: sev, status, owner: 'SEO', firstSeen: d('2026-11-01'), lastSeen: d('2026-12-19'), evidence: ev, fix: 'Fix it' });
  is('ISS-1', '/products/hydraulic-torque-wrench', 'Missing meta description', 'Warning', 'Open', 'No description. Contact sales@tritorc.com or +91 22 4000 1234'); is('ISS-2', '/', 'Broken internal link (404)', 'Critical', 'Open', 'Link returns 404'); is('ISS-3', '/', 'Duplicate title tag', 'Warning', 'Resolved', 'x');
  c.audience_snapshots.push({ siteId: SITE, windowEnd: we, device: { mobile: 0.6, desktop: 0.4 }, country: { India: 0.5, UAE: 0.2 } });
  c.sync_log.push({ siteId: SITE, source: 'ga4', status: 'ok', finishedAt: new Date('2026-12-21T04:00:00Z') }, { siteId: SITE, source: 'gsc', status: 'ok', finishedAt: new Date('2026-12-20T04:00:00Z') });
  c.uptime_monitors.push({ siteId: SITE, monitorId: '1', sslExpires: new Date('2027-01-05T00:00:00Z') });
  return c;
}
export const PAID = { currency: 'INR', rows: [
  { date: '2026-12-10', platform: 'meta', account: 'Tritorc Group', campaign: 'Hydraulic-torque-wrench', campaign_id: '1', type: 'OUTCOME_LEADS', currency: 'INR', impressions: 40000, clicks: 800, spend: 4000, conversions: 5, lead_form_submissions: 4, landing_page_views: 300 },
  { date: '2026-12-11', platform: 'meta', account: 'Tritorc Group', campaign: 'Hydraulic-torque-wrench', campaign_id: '1', type: 'OUTCOME_LEADS', currency: 'INR', impressions: 10000, clicks: 200, spend: 1000, conversions: 1, lead_form_submissions: 1, landing_page_views: 80 },
  { date: '2026-12-12', platform: 'linkedin', account: 'Tritorc UAE', campaign: 'Webinar', campaign_id: '2', type: 'LEAD_GEN', currency: 'USD', impressions: 5000, clicks: 50, spend: 120.5, conversions: 0, lead_form_submissions: 0 }],
  payments: [{ date: '2026-12-01', platform: 'meta', account: 'Tritorc Group', amount: 50000, currency: 'INR', reference: 'x' }] };

