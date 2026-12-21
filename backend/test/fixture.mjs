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
  const c = { pages: [], ga4_daily: [], gsc_daily: [], page_metrics: [], queries: [], lighthouse_runs: [], cwv_field: [], page_audits: [], issues: [], audience_snapshots: [], sync_log: [], sites: [{ siteId: SITE, url: 'https://www.tritorc.com', brandTerms: 'tritorc,tritork' }], uptime_daily: [], uptime_monitors: [], clarity_snapshots: [], clarity_pages: [] };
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
  // AEO / GEO scores and yes/no signals come from the crawler with the audit
  Object.assign(c.page_audits[0].scores, { aeo: 0.9, geo: 0.6 });
  c.page_audits[0].signals = { aeo: { qHead: true, shortAns: true, faqSchema: true, lists: true, sections: true, opening: true }, geo: { entitySchema: true, brand: true, author: false, date: false, trust: true, facts: true, sources: false, sameAs: false } };
  Object.assign(c.page_audits[1].scores, { aeo: 0.4, geo: 0.5 });
  c.page_audits[1].signals = { aeo: { qHead: false, shortAns: false, faqSchema: false, lists: true, sections: true, opening: true }, geo: { entitySchema: true, brand: true, author: false, date: true, trust: true, facts: true, sources: true, sameAs: true } };
  c.issues.push({ siteId: SITE, issueKey: 'ISS-4', path: '/', type: 'llms.txt file missing', severity: 'Warning', status: 'Open', owner: 'SEO', firstSeen: d('2026-12-01'), lastSeen: d('2026-12-19'), evidence: 'No /llms.txt found', fix: 'Add llms.txt' });
  // Microsoft Clarity: a 3-day snapshot, two daily 24-hour snapshots and per-page rows
  const cf = (sessionsPct, total) => ({ sessionsPct, pageViews: total, total });
  const cl = (o) => ({ sessions: 1000, botSessions: 30, users: 800, pagesPerSession: 1.8, scrollDepth: 55.5, totalTime: 95, activeTime: 40, rageClicks: cf(1.2, 15), deadClicks: cf(6.5, 90), quickbacks: cf(3, 40), excessiveScroll: cf(0.5, 5), scriptErrors: cf(0.1, 2), errorClicks: cf(0.2, 3), ...o });
  c.clarity_snapshots.push({ siteId: SITE, windowDays: 3, date: d('2026-12-21'), fetchedAt: new Date('2026-12-21T04:30:00Z'), ...cl({}), browsers: [{ name: 'Chrome', sessions: 700 }], devices: [{ name: 'Mobile', sessions: 600 }, { name: 'PC', sessions: 400 }], os: [{ name: 'Android', sessions: 500 }], countries: [{ name: 'India', sessions: 600 }], referrers: [{ name: 'google.com', sessions: 300 }], popular: [{ name: 'https://www.tritorc.com/', sessions: 400 }],
    channels: [{ channel: 'OrganicSearch', ...cl({ sessions: 600 }) }, { channel: 'DirectTraffic', ...cl({ sessions: 300, rageClicks: cf(2, 10) }) }] });
  c.clarity_snapshots.push({ siteId: SITE, windowDays: 1, date: d('2026-12-20'), fetchedAt: new Date('2026-12-20T04:30:00Z'), ...cl({ sessions: 300 }), deviceBehaviour: [{ device: 'Mobile', sessions: 200, rageClicks: cf(2, 5), deadClicks: cf(9, 20), quickbacks: cf(4, 8) }] });
  c.clarity_snapshots.push({ siteId: SITE, windowDays: 1, date: d('2026-12-21'), fetchedAt: new Date('2026-12-21T04:30:00Z'), ...cl({ sessions: 320, rageClicks: cf(1.5, 6) }) });
  c.clarity_pages.push({ siteId: SITE, path: '/', date: d('2026-12-21'), ...cl({ sessions: 400 }) }, { siteId: SITE, path: '/products/hydraulic-torque-wrench', date: d('2026-12-21'), ...cl({ sessions: 150, rageClicks: cf(4.5, 12), scrollDepth: 30 }) }, { siteId: SITE, path: '/tiny', date: d('2026-12-21'), ...cl({ sessions: 5, rageClicks: cf(50, 3) }) });
  c.sync_log.push({ siteId: SITE, source: 'ga4', status: 'ok', finishedAt: new Date('2026-12-21T04:00:00Z') }, { siteId: SITE, source: 'gsc', status: 'ok', finishedAt: new Date('2026-12-20T04:00:00Z') });
  c.uptime_monitors.push({ siteId: SITE, monitorId: '1', sslExpires: new Date('2027-01-05T00:00:00Z') });
  return c;
}
// Saved SEO checklist ticks (the page defines the parameters; ids such as "D10" follow the page's numbering)
export const CHECKLIST = { items: [
  { page: '__site__', item: 'A1', mode: 'm', done: true, note: 'GTM installed', by: 'Simran', at: '2026-12-18T10:00:00.000Z' },
  { page: '/products/hydraulic-torque-wrench', item: 'F1', mode: 'm', done: true, note: null, by: 'Rohit', at: '2026-12-19T09:00:00.000Z' },
  { page: '/products/hydraulic-torque-wrench', item: 'F2', mode: 'm', done: false, note: 'Title too long. Call 98765 43210', by: 'Rohit', at: '2026-12-20T09:00:00.000Z' },
  { page: '/', item: '_page', mode: null, done: null, note: null, by: null, at: '2026-12-01T00:00:00.000Z' }] };
// Lighthouse audits per page (collection lighthouse_audits, as returned by cwvaudit.getAudits)
export const SPEED_DOC = (strategy) => ({ path: '/products/hydraulic-torque-wrench', strategy, runAt: '2026-12-19T00:00:00.000Z', performance: strategy === 'mobile' ? 45 : 70, seo: 90, lcpMs: 4600, cls: 0.12, tbtMs: 300, fcpMs: 2000, lcpElement: [{ what: 'img.hero · <img src="/hero.png">' }], lcpPhases: [{ phase: 'Load delay', ms: 1200 }],
  audits: [{ id: 'uses-optimized-images', title: 'Efficiently encode images', kind: 'images', value: 'Potential savings of 400 KiB', score: 0.3, impacts: ['LCP'], savingsMs: 800, savingsBytes: 400000, items: [{ what: '/hero.png' }] }, { id: 'render-blocking-resources', title: 'Eliminate render-blocking resources', kind: 'css', score: 0.4, impacts: ['FCP'], savingsMs: 300, items: [] }] });
export const SPEED_SUMMARY = { pages: { '/products/hydraulic-torque-wrench': { mobile: { n: 2, bad: 2, at: '2026-12-19', perf: 45 }, desktop: { n: 1, bad: 0, at: '2026-12-19', perf: 70 } }, '/': { mobile: { n: 1, bad: 1, at: '2026-12-19', perf: 70 } } }, common: [{ id: 'uses-optimized-images', title: 'Efficiently encode images', kind: 'images', pages: 2 }] };
// Medium-wise / ROI report feeds as returned by leaddesk.mediumDaily and reports.reportDaily (rupees)
export const REPORTS = {
  medium: { currency: 'INR', rows: [
    { date: '2026-12-02', type: 'Paid', team: 'Domestic', medium: 'Google Ads', spends: 50000, leads: 10, rejected: 2, lost: 0, feedback_pending: 3, contact_established: 4, quotes: 3, quote_value: 900000, sales: 1, sales_value: 400000 },
    { date: '2026-12-09', type: 'Paid', team: 'Domestic', medium: 'Google Ads', spends: 30000, leads: 6, rejected: 1, lost: 1, feedback_pending: 1, contact_established: 2, quotes: 1, quote_value: 100000, sales: 0, sales_value: 0 },
    { date: '2026-12-10', type: 'Organic', team: 'UAE', medium: 'Website', spends: 0, leads: 20, rejected: 4, lost: 1, feedback_pending: 5, contact_established: 6, quotes: 4, quote_value: 700000, sales: 2, sales_value: 1500000 }],
    sources: { leaddesk: { leads: 500, at: '2026-12-21T04:00:00.000Z' }, erpnext: { connected: true, at: '2026-12-21T04:00:00.000Z', error: null, unmatchedByDay: { '2026-12-05': [2, 250000], '2026-10-01': [9, 999] } } } },
  roi: { currency: 'INR', report: 'roi', rows: [{ date: '2026-12-02', type: 'Paid', team: 'Domestic', channel: 'Google Ads', leads: 10, valid: 8, rfq: 4, quotes: 3, qval: 900000, sales: 1, sval: 400000, spends: 50000 }, { date: '2026-12-10', type: 'Organic', team: 'UAE', channel: 'Website', leads: 20, valid: 16, quotes: 4, qval: 700000, sales: 2, sval: 1500000 }], sources: {}, notes: ['Definitions: valid = not spam, duplicate or rejected.'] },
  campaign: { error: 'Lead Desk: LEADDESK_KEY is not set in .env', rows: [] } };
export const PAID = { currency: 'INR', rows: [
  { date: '2026-12-10', platform: 'meta', account: 'Tritorc Group', campaign: 'Hydraulic-torque-wrench', campaign_id: '1', type: 'OUTCOME_LEADS', currency: 'INR', impressions: 40000, clicks: 800, spend: 4000, conversions: 5, lead_form_submissions: 4, landing_page_views: 300 },
  { date: '2026-12-11', platform: 'meta', account: 'Tritorc Group', campaign: 'Hydraulic-torque-wrench', campaign_id: '1', type: 'OUTCOME_LEADS', currency: 'INR', impressions: 10000, clicks: 200, spend: 1000, conversions: 1, lead_form_submissions: 1, landing_page_views: 80 },
  { date: '2026-12-12', platform: 'linkedin', account: 'Tritorc UAE', campaign: 'Webinar', campaign_id: '2', type: 'LEAD_GEN', currency: 'USD', impressions: 5000, clicks: 50, spend: 120.5, conversions: 0, lead_form_submissions: 0 }],
  payments: [{ date: '2026-12-01', platform: 'meta', account: 'Tritorc Group', amount: 50000, currency: 'INR', reference: 'x' }] };

