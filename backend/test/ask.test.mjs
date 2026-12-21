// Tests for Ask Claude. No real key and no database: the tools run on a state built by the real buildState() from an in-memory fake of MongoDB,
// and Anthropic is replaced by a tiny local server (ANTHROPIC_BASE_URL). Run with:  npm test   (inside backend/)
import './env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildState } from '../src/state.js';
import { createAsk, maskText, maskDeep, fit, compact, dashboardDefs } from '../src/ask.js';
import { NOW, fakeDb, fixture, PAID, CHECKLIST, SPEED_DOC, SPEED_SUMMARY, REPORTS } from './fixture.mjs';

let S; const db = fakeDb(fixture());
const DEPS = { getState: async () => S, getPaid: async () => PAID, getChecklist: async () => CHECKLIST, getReport: async (r) => REPORTS[r] || { error: 'unknown report', rows: [] },
  getSpeed: async (p) => (p ? (p === '/products/hydraulic-torque-wrench' ? [SPEED_DOC('mobile'), SPEED_DOC('desktop')] : []) : SPEED_SUMMARY) };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ask-test-'));
const mk = (extra = {}) => createAsk({ ...DEPS, dataDir: tmp(), env: { ASK_PROXY_SECRET: 'sekret', ...extra.env }, now: () => NOW, ...extra.opts });
test.before(async () => { S = await buildState(db); });

/* ---- masking and size ---- */
test('masks e-mails and phone numbers but keeps dates and short numbers', () => {
  assert.equal(maskText('mail sales@tritorc.com now'), 'mail [email] now');
  assert.equal(maskText('call +91 98765 43210 or 022-4000-1234'), 'call [phone] or [phone]');
  assert.equal(maskText('2026-12-20 to 2026-12-21 and 12345'), '2026-12-20 to 2026-12-21 and 12345');
  assert.deepEqual(maskDeep({ a: ['x@y.com', 5], b: { c: 'ok' } }), { a: ['[email]', 5], b: { c: 'ok' } });
});
test('fit shortens the longest list and keeps valid JSON', () => {
  const o = { total: 500, rows: Array.from({ length: 500 }, (_, i) => ({ i, t: 'x'.repeat(50) })) }, s = fit(o, 3000), j = JSON.parse(s);
  assert.ok(s.length <= 3000 && j.truncated && j.rows.length < 500 && j.total === 500);
});

/* ---- the tools, against the real state shape ---- */
test('state shape is what the tools expect', () => { assert.ok(S.live.pages['/'] && S.live.daily['2026-12-20'] && S.live.queries.length && S.live.issues.length); });
test('site_overview: current vs previous period, right arithmetic', async () => {
  const a = createAsk({ ...DEPS, dataDir: tmp(), env: {}, now: () => NOW }), r = await a.runTool('site_overview', { days: 30 }, S);
  assert.deepEqual(r.period, { from: '2026-11-21', to: '2026-12-20', days: 30 }); assert.equal(r.previous_period.from, '2026-10-22');
  assert.equal(r.current.sessions, 9000); assert.equal(r.previous.sessions, 4500); assert.equal(r.change.sessions, 100);
  assert.equal(r.current.search_clicks, 1200); assert.equal(r.current.ctr_pct, 2); assert.equal(r.current.avg_position, 9); assert.equal(r.change.avg_position, -3);
  assert.equal(r.current.avg_daily_users, 200); assert.equal(r.current.organic_sessions, 3600); assert.equal(r.current.engagement_rate_pct, 50);
  assert.equal(r.current.form_submissions, 90); assert.equal(r.current.whatsapp_clicks, null); assert.equal(r.sessions_by_channel[0].channel, 'Organic Search'); assert.equal(r.sessions_by_channel[0].sessions, 3600);
  assert.ok(r.current.uptime_pct > 99 && r.current.uptime_pct < 100); assert.equal(r.audience_latest_window.device[0].share_pct, 60);
});
test('trend: weekly and monthly buckets, users averaged', async () => {
  const a = mk(), w = await a.runTool('trend', { metric: 'sessions', group_by: 'month', from: '2026-11-01', to: '2026-12-20' }, S);
  assert.equal(w.rows.length, 2); assert.equal(w.rows[1].period_start, '2026-12'); assert.equal(w.rows[1].value, 300 * 20);
  const u = await a.runTool('trend', { metric: 'users', group_by: 'week', days: 14 }, S); assert.ok(u.rows.every((x) => x.value === 200));
  assert.match((await a.runTool('trend', { metric: 'nope' }, S)).error, /metric must be/);
  assert.equal((await a.runTool('trend', { metric: 'avg_position', group_by: 'month', days: 30 }, S)).rows.length >= 1, true);
});
test('pages: sorting, change and filters', async () => {
  const a = mk(), r = await a.runTool('pages', { sort_by: 'clicks_change', order: 'asc' }, S);
  assert.equal(r.rows[0].path, '/products/hydraulic-torque-wrench'); assert.equal(r.rows[0].clicks, 120); assert.equal(r.rows[0].clicks_prev, 200); assert.equal(r.rows[0].clicks_change_pct, -40); assert.equal(r.rows[0].avg_position, 11);
  const p2 = await a.runTool('pages', { min_position: 8, max_position: 20, min_impressions: 1000, sort_by: 'impressions' }, S); assert.deepEqual(p2.rows.map((x) => x.path), ['/', '/products/hydraulic-torque-wrench', '/products/bolt-tensioners']);
  assert.equal((await a.runTool('pages', { group: 'blog' }, S)).total_matches, 1);
  assert.equal((await a.runTool('pages', { path_contains: 'products' }, S)).rows.length, 2);
});
test('queries: brand filter, grouping, weighted position, window', async () => {
  const a = mk(), r = await a.runTool('queries', { brand: 'exclude', min_position: 8, max_position: 20, min_impressions: 1000, sort_by: 'impressions' }, S);
  assert.deepEqual(r.rows.map((x) => x.query), ['hydraulic torque wrench price', 'bolt tensioner']); assert.equal(r.rows[0].avg_position, 14.5);
  const g = await a.runTool('queries', { text: 'hydraulic' }, S); assert.equal(g.total_matches, 2); assert.equal(g.rows[0].top_page, '/products/hydraulic-torque-wrench');
  assert.equal((await a.runTool('queries', { text: 'stale' }, S)).total_matches, 0, 'only the latest window');
  assert.equal((await a.runTool('queries', { brand: 'only' }, S)).rows[0].query, 'tritorc');
});
test('page_detail: scores, Lighthouse, CWV source, queries, issues; URL and partial paths', async () => {
  const a = mk(), r = await a.runTool('page_detail', { path: 'https://www.tritorc.com/products/hydraulic-torque-wrench/' }, S);
  assert.equal(r.path, '/products/hydraulic-torque-wrench'); assert.equal(r.audit_component_scores_0_to_100.meta, 40); assert.equal(r.audit_score_0_to_100, 57.5); // (25*1+20*.4+15*.5+15*.6+15*0+10*.8)/100
  assert.equal(r.lighthouse.mobile.performance, 45); assert.equal(r.lighthouse.desktop, null); assert.equal(r.core_web_vitals.mobile.status, 'poor'); assert.match(r.core_web_vitals.mobile.source, /this page/);
  assert.equal(r.top_queries[0].query, 'hydraulic torque wrench'); assert.equal(r.issues[0].id, 'ISS-1');
  assert.match((await a.runTool('page_detail', { path: '/' }, S)).core_web_vitals.mobile.source, /this page/);
  assert.equal((await a.runTool('page_detail', { path: '/products/bolt-tensioners' }, S)).core_web_vitals.mobile.source.startsWith('site-wide'), true);
  assert.ok((await a.runTool('page_detail', { path: 'products' }, S)).candidates.length === 2); assert.ok((await a.runTool('page_detail', { path: '/nope' }, S)).error);
});
test('core_web_vitals: statuses and counts, site-wide values flagged', async () => {
  const a = mk(), r = await a.runTool('core_web_vitals', { device: 'mobile' }, S);
  assert.equal(r.page_counts_by_status.poor, 1); assert.equal(r.page_counts_by_status.good, 1); assert.equal(r.page_counts_by_status.site_wide_only, 2); assert.equal(r.site_wide_field_data.lcp_seconds, 3);
  assert.deepEqual(r.rows.map((x) => x.path).sort(), ['/', '/products/hydraulic-torque-wrench']);
  assert.equal((await a.runTool('core_web_vitals', { status: 'poor' }, S)).rows.length, 1); assert.equal((await a.runTool('core_web_vitals', { include_site_wide: true }, S)).rows.length, 4);
  assert.equal((await a.runTool('core_web_vitals', { device: 'desktop' }, S)).page_counts_by_status.good, 0);
});
test('audit: scores and issue log, e-mail kept out by masking at the loop level', async () => {
  const a = mk(), r = await a.runTool('audit', {}, S);
  assert.equal(r.scores.pages_scored, 2); assert.equal(r.scores.lowest_pages[0].path, '/products/hydraulic-torque-wrench'); assert.equal(r.scores.lowest_pages[0].weakest_component, 'schema'); assert.equal(r.scores.pages_below_threshold, 1);
  assert.equal(r.issues.matching, 3); assert.equal(r.issues.rows[0].severity, 'Critical'); assert.equal(r.issues.by_status.Resolved, 1);
  assert.equal((await a.runTool('audit', { show: 'issues', status: 'all' }, S)).issues.matching, 4); assert.equal((await a.runTool('audit', { show: 'issues', severity: 'warning', issue_type: 'meta' }, S)).issues.matching, 1);
  assert.match(JSON.stringify(a.maskDeep(await a.runTool('audit', { show: 'issues' }, S))), /\[email\].*\[phone\]/);
});
test('paid_summary: separate currencies, grouping, filters, empty range', async () => {
  const a = mk(), r = await a.runTool('paid_summary', { from: '2026-12-01', to: '2026-12-20' }, S);
  const inr = r.totals_by_currency.find((x) => x.currency === 'INR'), usd = r.totals_by_currency.find((x) => x.currency === 'USD');
  assert.equal(inr.spend, 5000); assert.equal(inr.clicks, 1000); assert.equal(inr.ctr_pct, 2); assert.equal(inr.cpc, 5); assert.equal(inr.cost_per_conversion, 833.33); assert.equal(usd.spend, 120.5); assert.equal(r.rows.length, 2); assert.equal(r.funds_added_in_range.length, 1);
  assert.equal((await a.runTool('paid_summary', { from: '2026-12-01', to: '2026-12-20', group_by: 'campaign', platform: 'meta' }, S)).rows[0].group, 'meta / Hydraulic-torque-wrench');
  assert.equal((await a.runTool('paid_summary', { from: '2026-01-01', to: '2026-01-31' }, S)).rows.length, 0);
});
test('site_status: freshness, uptime, SSL, and what is not stored', async () => {
  const a = mk(), r = await a.runTool('site_status', {}, S);
  assert.equal(r.today, '2026-12-21'); assert.equal(r.daily_data.last_day, '2026-12-20'); assert.equal(r.background_refresh.find((x) => x.source === 'ga4').hours_ago, 6);
  assert.equal(r.ssl_certificate.expires, '2027-01-05'); assert.equal(r.ssl_certificate.days_left, 15); assert.equal(r.days_below_100_pct_in_last_30[0].uptime_pct, 98.5); assert.equal(r.paid_advertising.latest_row_date, '2026-12-12');
  assert.ok(r.not_in_this_dashboards_database.some((x) => /rank-tracking/.test(x)) && !r.not_in_this_dashboards_database.some((x) => /AEO|Clarity/.test(x)), 'what is now available is no longer listed as missing');
  assert.equal(r.other_data.aeo_geo.pages_scored, 2); assert.equal(r.other_data.clarity.latest_snapshot_date, '2026-12-21'); assert.equal(r.other_data.clarity.days_of_history, 2); assert.equal(r.other_data.backlink_export.domains, 1000); assert.match(r.other_data.medium_and_roi_reports, /available/);
});
test('there are 15 tools with unique names, all with a schema', () => { const a = mk(); assert.equal(a.tools.length, 15); assert.equal(new Set(a.tools.map((x) => x.name)).size, 15); for (const t of a.tools) assert.ok(t.name && t.description && t.input_schema.type === 'object'); });

/* ---- the dashboard's own wording (checklist, AEO/GEO signals, backlink export), read from the real HTML page ---- */
test('dashboardDefs reads the checklist, AEO/GEO signals and backlink export from the real dashboard page', () => {
  const d = dashboardDefs();
  assert.deepEqual(d.ok, { checklist: true, aeo: true, backlinks: true });
  assert.ok(d.ckl.length > 100 && d.ckcat.length === 9 && d.ckl.every((x) => /^[A-J]\d{1,2}$/.test(x.id)), 'ids fit what the checklist API stores');
  assert.ok(d.ckl.some((x) => x.s === 'p') && d.ckl.some((x) => x.s === 's') && d.ckl.some((x) => x.r) && d.ckl.some((x) => !x.r));
  assert.equal(d.aisig.aeo.length, 6); assert.equal(d.aisig.geo.length, 8); assert.equal(d.aisig.aeo[0].label, 'Question headings');
  assert.ok(d.bl.top.length >= 100 && d.bl.top[0].domain);
  assert.equal(dashboardDefs('/no/such/file.html').ok.checklist, false, 'a missing page degrades instead of crashing');
});

/* ---- tools for the AEO/GEO, checklist, Clarity, speed, backlinks and report pages ---- */
test('aeo_geo: scores, gaps, weak pages, site-wide checks', async () => {
  const a = mk(), r = await a.runTool('aeo_geo', {}, S);
  assert.equal(r.pages_scored, 2); assert.equal(r.mean_aeo, 65); assert.equal(r.mean_geo, 55); assert.equal(r.share_of_pages_passing_aeo_pct, 50); assert.equal(r.rows[0].path, '/products/hydraulic-torque-wrench'); assert.equal(r.rows[0].aeo, 40);
  assert.deepEqual(r.rows[0].missing_for_aeo, ['Question headings', 'Short answers', 'FAQ data']); assert.ok(r.most_common_gaps.geo.some((x) => x.signal === 'Author' && x.pages_missing_it === 2));
  assert.equal(r.site_wide_checks['llms.txt file present'].status, 'needs attention'); assert.equal(r.site_wide_checks['AI crawlers allowed in robots.txt'].status, 'ok');
  assert.equal((await a.runTool('aeo_geo', { sort_by: 'geo', order: 'desc' }, S)).rows[0].path, '/'); assert.equal((await a.runTool('aeo_geo', { weak_only: true, group: 'Homepage' }, S)).rows.length, 1);
  assert.equal((await a.runTool('aeo_geo', { group: 'Blog' }, S)).pages_scored, 0);
});
test('seo_checklist: summary, one page, filters, and the honest limit', async () => {
  const a = mk(), r = await a.runTool('seo_checklist', {}, S);
  assert.ok(r.parameters.total > 100 && r.by_category.length === 9 && /automatic check/.test(r.note)); assert.equal(r.saved_records_total, 4); assert.equal(r.pages_with_saved_items, 1); assert.equal(r.latest_changes[0].item, 'F2');
  assert.equal(r.latest_changes[0].parameter.length > 3, true); assert.ok(!JSON.stringify(a.maskDeep(r)).includes('98765'), 'phone numbers in notes are masked on the way out');
  const p = await a.runTool('seo_checklist', { path: '/products/hydraulic-torque-wrench/', category: 'on-page', status: 'all' }, S);
  assert.equal(p.page_has_saved_ticks, true); assert.equal(p.rows.find((x) => x.id === 'F1').status, 'done'); assert.equal(p.rows.find((x) => x.id === 'F2').status, 'pending'); assert.equal(p.rows.find((x) => x.id === 'F2').ticked_by, 'Rohit'); assert.ok(p.rows.every((x) => x.category === 'On-Page SEO'));
  assert.ok(p.rows.some((x) => x.status === 'automatic' && x.automatic_check), 'automatic parameters are not guessed');
  assert.equal((await a.runTool('seo_checklist', { path: '/', scope: 'site', status: 'done' }, S)).rows[0].id, 'A1');
  const none = createAsk({ getState: async () => S, getPaid: async () => PAID, dataDir: tmp(), env: {}, now: () => NOW }); assert.match((await none.runTool('seo_checklist', {}, S)).error, /not available/);
});
test('clarity: site, pages, trend, devices, and no data', async () => {
  const a = mk(), s = await a.runTool('clarity', {}, S);
  assert.equal(s.site.sessions, 1000); assert.equal(s.site.rage_clicks_sessions_pct, 1.2); assert.equal(s.site.avg_active_time_seconds, 40); assert.equal(s.devices[0].name, 'Mobile'); assert.equal(s.channels[0].channel, 'OrganicSearch'); assert.equal(s.hours_since_fetch, 5.5); assert.match(s.note, /1 to 3 days/);
  const p = await a.runTool('clarity', { view: 'pages' }, S); assert.deepEqual(p.rows.map((x) => x.path), ['/products/hydraulic-torque-wrench', '/'], 'tiny pages (under 20 sessions) are left out'); assert.equal(p.rows[0].rage_clicks_sessions_pct, 4.5);
  assert.equal((await a.runTool('clarity', { view: 'pages', sort_by: 'scroll_depth' }, S)).rows[0].path, '/products/hydraulic-torque-wrench'); assert.equal((await a.runTool('clarity', { view: 'pages', min_sessions: 1 }, S)).rows[0].path, '/tiny');
  const t = await a.runTool('clarity', { view: 'trend' }, S); assert.deepEqual(t.rows.map((x) => x.date), ['2026-12-20', '2026-12-21']); assert.equal(t.rows[1].rage_clicks_sessions_pct, 1.5);
  assert.equal((await a.runTool('clarity', { view: 'devices' }, S)).rows[0].devices[0].dead_clicks_sessions_pct, 9);
  assert.match((await a.runTool('clarity', {}, { live: {} })).error, /No Microsoft Clarity data/);
  const pd = await a.runTool('page_detail', { path: '/' }, S); assert.equal(pd.clarity_last_3_days.sessions, 400); assert.equal(pd.aeo_geo.aeo, 90); assert.deepEqual(pd.aeo_geo.missing_for_geo, ['Author', 'Date', 'Outside sources', 'Social profiles']);
});
test('speed_issues: one page and the all-pages summary', async () => {
  const a = mk(), r = await a.runTool('speed_issues', { path: '/products/hydraulic-torque-wrench' }, S);
  assert.equal(r.devices.length, 2); assert.equal(r.devices[0].performance, 45); assert.equal(r.devices[0].issues[0].id, 'uses-optimized-images'); assert.equal(r.devices[0].issues[0].saves_ms, 800); assert.equal(r.devices[0].lcp_phases[0].phase, 'Load delay');
  assert.equal((await a.runTool('speed_issues', { path: '/products/hydraulic-torque-wrench', device: 'desktop', kind: 'css' }, S)).devices[0].issues.length, 1); assert.equal((await a.runTool('speed_issues', { path: '/products/hydraulic-torque-wrench', device: 'desktop', kind: 'fonts' }, S)).devices[0].issues.length, 0);
  assert.match((await a.runTool('speed_issues', { path: '/nope' }, S)).error, /No speed audit/);
  const s = await a.runTool('speed_issues', {}, S); assert.equal(s.worst_pages[0].path, '/products/hydraulic-torque-wrench'); assert.equal(s.worst_pages[0].failing_audits, 2); assert.equal(s.most_common_issues_across_pages[0].pages, 2);
});
test('backlinks: the bundled export, filters and what it cannot know', async () => {
  const a = mk(), r = await a.runTool('backlinks', {}, S);
  assert.equal(r.referring_domains_listed, 1000); assert.equal(r.dofollow_domains + r.nofollow_domains, 1000); assert.ok(r.exported_on && r.provider && /older|as old as/i.test(r.note)); assert.ok(r.rows[0].authority >= r.rows[1].authority);
  const g = await a.runTool('backlinks', { text: 'github', attr: 'nofollow', limit: 3 }, S); assert.ok(g.rows.length >= 1 && g.rows.every((x) => /github/.test(x.domain) && /nofollow/.test(x.attr)));
  assert.ok((await a.runTool('backlinks', { min_authority: 90 }, S)).rows.every((x) => x.authority >= 90));
});
test('marketing_report: sums by medium, month and filters; derived ratios; errors pass through', async () => {
  const a = mk(), r = await a.runTool('marketing_report', { report: 'medium', from: '2026-12-01', to: '2026-12-20' }, S);
  assert.equal(r.grouped_by, 'medium'); assert.equal(r.rows[0].group, 'Google Ads'); assert.equal(r.rows[0].spends, 80000); assert.equal(r.rows[0].leads, 16); assert.equal(r.rows[0].cost_per_lead_inr, 5000); assert.equal(r.rows[0].sales_value_per_rupee_spent, 5);
  assert.equal(r.totals.leads, 36); assert.equal(r.totals.sales_value, 1900000); assert.deepEqual(r.erpnext_orders_not_linked_to_a_lead, { orders: 2, value_inr: 250000 }, 'only orders inside the range');
  assert.deepEqual(r.available_group_by, ['month', 'type', 'team', 'medium']); assert.equal(r.currency, 'INR');
  const m = await a.runTool('marketing_report', { report: 'medium', group_by: 'month', from: '2026-12-01', to: '2026-12-20' }, S); assert.deepEqual(m.rows.map((x) => x.group), ['2026-12']);
  const w = await a.runTool('marketing_report', { report: 'medium', group_by: 'team', where: { team: 'uae' }, from: '2026-12-01', to: '2026-12-20' }, S); assert.deepEqual(w.rows.map((x) => x.group), ['UAE']);
  assert.equal((await a.runTool('marketing_report', { report: 'medium', text: 'website', from: '2026-12-01', to: '2026-12-20' }, S)).totals.leads, 20);
  const roi = await a.runTool('marketing_report', { report: 'roi', from: '2026-12-01', to: '2026-12-20' }, S); assert.equal(roi.grouped_by, 'channel'); assert.equal(roi.rows[0].group, 'Google Ads'); assert.equal(roi.rows[0].cost_per_lead_inr, 6250); assert.match(roi.notes[0], /Definitions/);
  assert.match((await a.runTool('marketing_report', { report: 'medium', group_by: 'colour' }, S)).error, /group_by must be month or one of: type, team, medium/);
  assert.match((await a.runTool('marketing_report', { report: 'nope' }, S)).error, /report must be one of/); assert.match((await a.runTool('marketing_report', { report: 'campaign' }, S)).error, /LEADDESK_KEY/);
  const slow = createAsk({ ...DEPS, getReport: async () => { throw new Error('Lead Desk: 503'); }, dataDir: tmp(), env: {}, now: () => NOW }); await assert.rejects(slow.runTool('marketing_report', { report: 'roi' }, S), /503/, 'the loop turns a thrown tool error into a message for Claude');
});

/* ---- fake Anthropic and the HTTP routes ---- */
function fakeAnthropic(script) {
  const seen = []; const srv = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      const body = JSON.parse(Buffer.concat(ch).toString()); seen.push({ headers: req.headers, body, url: req.url });
      const out = script(body, seen.length); if (out.hang) return;   // hang: never answer
      setTimeout(() => { res.writeHead(out.status || 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out.json)); }, out.delay || 0);
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, seen, url: 'http://127.0.0.1:' + srv.address().port })));
}
async function app(extra = {}) {
  const fa = extra.fa || (await fakeAnthropic(() => ({ json: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })));
  const ask = createAsk({ ...DEPS, dataDir: extra.dir || tmp(), env: { ANTHROPIC_BASE_URL: fa.url, ASK_PROXY_SECRET: 'sekret', ...extra.env }, now: () => NOW });
  const srv = http.createServer(async (req, res) => { if (!(await ask.handle(req, res, new URL(req.url, 'http://x')))) { res.writeHead(404); res.end('{}'); } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); const base = 'http://127.0.0.1:' + srv.address().port;
  const call = async (method, p, body, who, hdrs = {}) => {
    const h = { 'content-type': 'application/json' }; if (who) Object.assign(h, { 'x-tritorc-proxy': 'sekret', 'x-tritorc-user': who.login, 'x-tritorc-name': encodeURIComponent(who.name || who.login), 'x-tritorc-role': who.role }); Object.assign(h, hdrs);
    const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null), text: '' };
  };
  return { call, fa, ask, close: () => { srv.close(); fa.srv.close(); } };
}
const ADMIN = { login: 'admin', name: 'Admin User', role: 'admin' }, VIEWER = { login: 'sahil', name: 'Sahil', role: 'viewer' };
const KEY = 'sk-ant-api03-TESTKEY-abcdefghijklmnop1234';

test('admin-only routes are enforced on the server; the key is never returned', async () => {
  const t = await app();
  try {
    assert.equal((await t.call('PUT', '/api/ask/settings', { key: KEY }, VIEWER)).status, 403);
    assert.equal((await t.call('PUT', '/api/ask/settings', { key: KEY })).status, 403, 'no identity');
    assert.equal((await t.call('PUT', '/api/ask/settings', { key: KEY }, { ...ADMIN }, { 'x-tritorc-proxy': 'wrong' })).status, 403, 'wrong proxy secret');
    assert.equal((await t.call('POST', '/api/ask/test', {}, VIEWER)).status, 403); assert.equal((await t.call('GET', '/api/ask/log', null, VIEWER)).status, 403);
    let st = await t.call('GET', '/api/ask/status', null, VIEWER); assert.equal(st.json.canConfigure, false); assert.equal(st.json.configured, false); assert.equal(st.json.keyHint, undefined);
    assert.equal((await t.call('PUT', '/api/ask/settings', { key: 'short' }, ADMIN)).status, 400);
    const put = await t.call('PUT', '/api/ask/settings', { key: KEY, model: 'claude-haiku-5-5', dailyLimit: 5 }, ADMIN); assert.equal(put.status, 200); assert.equal(put.json.keyHint, '…1234'); assert.ok(!JSON.stringify(put.json).includes(KEY));
    for (const who of [ADMIN, VIEWER, null]) { const s = await t.call('GET', '/api/ask/status', null, who); assert.ok(!JSON.stringify(s.json).includes(KEY)); }
    st = await t.call('GET', '/api/ask/status', null, ADMIN); assert.deepEqual([st.json.canConfigure, st.json.configured, st.json.model, st.json.keyHint, st.json.source], [true, true, 'claude-haiku-5-5', '…1234', 'saved']);
    assert.equal((await t.call('PUT', '/api/ask/settings', { dailyLimit: 99999 }, ADMIN)).status, 400);
    assert.equal((await t.call('PUT', '/api/ask/settings', { model: 'bad model!' }, ADMIN)).status, 400);
    const test_ = await t.call('POST', '/api/ask/test', {}, ADMIN); assert.equal(test_.json.ok, true); assert.equal(test_.json.reply, 'ok');
    assert.equal(t.fa.seen.at(-1).headers['x-api-key'], KEY); assert.equal(t.fa.seen.at(-1).headers['anthropic-version'], '2023-06-01'); assert.equal(t.fa.seen.at(-1).body.model, 'claude-haiku-5-5'); assert.equal(t.fa.seen.at(-1).url, '/v1/messages');
    const cross = await t.call('PUT', '/api/ask/settings', { enabled: false }, ADMIN, { origin: 'https://evil.example' }); assert.equal(cross.status, 403, 'cross-site request refused');
    const lg = await t.call('GET', '/api/ask/log', null, ADMIN); assert.equal(lg.status, 200); assert.ok(!JSON.stringify(lg.json).includes(KEY));
  } finally { t.close(); }
});
test('the saved key is in a private file only, and the log has no key', async () => {
  const dir = tmp(), t = await app({ dir });
  try {
    await t.call('PUT', '/api/ask/settings', { key: KEY }, ADMIN); await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).anthropicKey, KEY);
    for (const f of ['settings.json', 'usage.json', 'ask-log.jsonl']) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(KEY), f);
    const t2 = createAsk({ ...DEPS, dataDir: dir, env: {}, now: () => NOW }); assert.equal(t2.settings().model, 'claude-sonnet-5-5'); // restarts read the saved files
  } finally { t.close(); }
});
test('environment key wins over the saved one', async () => {
  const t = await app({ env: { ANTHROPIC_API_KEY: 'sk-ant-ENVKEY-0000000000000000wxyz' } });
  try { await t.call('PUT', '/api/ask/settings', { key: KEY }, ADMIN); const st = await t.call('GET', '/api/ask/status', null, ADMIN); assert.equal(st.json.source, 'environment'); assert.equal(st.json.keyHint, '…wxyz'); } finally { t.close(); }
});
test('tool-use loop: tools run, results are masked, answer returned, usage counted per person', async () => {
  let leaked = null;
  const fa = await fakeAnthropic((body, n) => {
    if (n === 1) return { json: { content: [{ type: 'tool_use', id: 't1', name: 'audit', input: { show: 'issues' } }, { type: 'tool_use', id: 't2', name: 'site_overview', input: { days: 7 } }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 20 } } };
    const results = body.messages.at(-1).content; leaked = results.map((r) => r.content).join(' ');
    return { json: { content: [{ type: 'text', text: 'Sessions are up.' }], stop_reason: 'end_turn', usage: { input_tokens: 300, output_tokens: 10 } } };
  });
  const t = await app({ fa, env: { ANTHROPIC_API_KEY: KEY } });
  try {
    const r = await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'How are we doing? my number is +91 98765 43210' }], context: { view: 'exec', page: '/products/bolt-tensioners' } }, VIEWER);
    assert.equal(r.status, 200); assert.equal(r.json.answer, 'Sessions are up.'); assert.deepEqual(r.json.tools.sort(), ['audit and issues', 'site overview']); assert.equal(r.json.used, 1);
    const first = fa.seen[0].body; assert.equal(first.tools.length, 15); const sysText = first.system.map((b) => b.text).join('\n'); assert.match(sysText, /Today is 2026-12-21/); assert.match(sysText, /Sahil/); assert.match(sysText, /Executive overview/); assert.match(sysText, /\/products\/bolt-tensioners/);
    assert.deepEqual(first.system.map((b) => !!b.cache_control), [true, false], 'the fixed prompt is cached, the per-question part is not'); assert.ok(!first.system[0].text.includes('2026-12-21') && !first.system[0].text.includes('Sahil'), 'nothing that changes per person is in the cached part'); assert.deepEqual(first.tools.map((x) => !!x.cache_control), [...Array(14).fill(false), true], 'cache breakpoint on the last tool');
    assert.match(sysText, /never invent|Never invent/i); assert.match(sysText, /missing, empty or old/); assert.match(sysText, /as few tools as you can/);
    assert.ok(leaked.includes('"matching":3') && leaked.includes('[email]') && leaked.includes('[phone]') && !leaked.includes('sales@tritorc.com') && !leaked.includes('4000 1234'));
    assert.ok(JSON.parse(JSON.parse(JSON.stringify(fa.seen[1].body.messages.at(-1).content))[0].content).issues, 'tool results are valid JSON');
    const used = await t.call('GET', '/api/ask/status', null, ADMIN); assert.equal(used.json.usedToday, 0, 'counted per person');
    const lg = (await t.call('GET', '/api/ask/log', null, ADMIN)).json; assert.equal(lg.rows[0].user, 'sahil'); assert.equal(lg.rows[0].in, 400); assert.ok(!lg.rows[0].q.includes('98765')); assert.deepEqual(lg.today, { sahil: 1 });
  } finally { t.close(); }
});
test('daily limit per person, switched off, no key, and the shared counter without identity', async () => {
  const t = await app({ env: { ANTHROPIC_API_KEY: KEY } });
  try {
    await t.call('PUT', '/api/ask/settings', { dailyLimit: 2 }, ADMIN); const q = { messages: [{ role: 'user', content: 'hi' }] };
    assert.equal((await t.call('POST', '/api/ask', q, VIEWER)).status, 200); assert.equal((await t.call('POST', '/api/ask', q, VIEWER)).status, 200);
    const over = await t.call('POST', '/api/ask', q, VIEWER); assert.equal(over.status, 429); assert.match(over.json.error, /your 2 Claude questions/);
    assert.equal((await t.call('POST', '/api/ask', q, { login: 'other', role: 'editor' })).status, 200, 'another person still has theirs');
    assert.equal((await t.call('POST', '/api/ask', q, null)).status, 200); assert.equal((await t.call('POST', '/api/ask', q, null)).status, 200); assert.equal((await t.call('POST', '/api/ask', q, null)).status, 429, 'shared counter');
    await t.call('PUT', '/api/ask/settings', { enabled: false }, ADMIN); const off = await t.call('POST', '/api/ask', q, ADMIN); assert.equal(off.status, 400); assert.match(off.json.error, /switched off/);
    assert.equal((await t.call('POST', '/api/ask', { messages: [] }, ADMIN)).status, 400);
  } finally { t.close(); }
  const t2 = await app(); try { const r = await t2.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN); assert.equal(r.status, 400); assert.match(r.json.error, /not set up/); } finally { t2.close(); }
});
test('friendly messages for 401, 404, 429, billing, 500 and no connection', async () => {
  const cases = [[401, {}, /did not accept the API key/], [403, {}, /did not accept the API key/], [404, { error: { message: 'model: x' } }, /does not know the model "claude-sonnet-5-5"/], [429, {}, /limiting requests/], [400, { error: { message: 'Your credit balance is too low' } }, /no credit left/], [500, {}, /busy or having a problem \(500\)/], [418, { error: { message: 'teapot' } }, /returned an error: teapot/]];
  for (const [status, json, re] of cases) {
    const fa = await fakeAnthropic(() => ({ status, json })), t = await app({ fa, env: { ANTHROPIC_API_KEY: KEY } });
    try { const r = await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN); assert.equal(r.status, 502, String(status)); assert.match(r.json.error, re, String(status)); assert.equal((await t.call('GET', '/api/ask/status', null, ADMIN)).json.usedToday, 0, 'a failed question is not counted'); } finally { t.close(); }
  }
  const dead = await fakeAnthropic(() => ({ json: {} })); const url = dead.url; dead.srv.close();
  const t = await app({ fa: { ...dead, srv: dead.srv, url }, env: { ANTHROPIC_API_KEY: KEY } });
  try { const r = await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN); assert.equal(r.status, 502); assert.match(r.json.error, /Could not reach Anthropic/); } finally { t.close(); }
});
test('a runaway tool loop stops at the round limit and an unknown tool is harmless', async () => {
  const fa = await fakeAnthropic(() => ({ json: { content: [{ type: 'tool_use', id: 'x', name: 'delete_everything', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } } }));
  const t = await app({ fa, env: { ANTHROPIC_API_KEY: KEY } });
  try { const r = await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN); assert.equal(r.status, 200); assert.match(r.json.answer, /step or time limit/); assert.equal(fa.seen.length, 8); assert.match(JSON.stringify(fa.seen[1].body.messages.at(-1)), /Unknown tool/); } finally { t.close(); }
});
test('a tool failure is reported to Claude, not to the browser as a crash', async () => {
  const fa = await fakeAnthropic((b, n) => (n === 1 ? { json: { content: [{ type: 'tool_use', id: 'x', name: 'pages', input: 'not an object' }], stop_reason: 'tool_use', usage: {} } } : { json: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: {} } }));
  const t = await app({ fa, env: { ANTHROPIC_API_KEY: KEY } });
  try { assert.equal((await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN)).json.answer, 'done'); } finally { t.close(); }
});
const OKJSON = { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } };
test('what people typed and earlier answers are masked before they go to Anthropic', async () => {
  const t = await app({ env: { ANTHROPIC_API_KEY: KEY } });
  try {
    const r = await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'Email me at boss@tritorc.com or call +91 98765 43210' }, { role: 'assistant', content: 'Sure, I will write to boss@tritorc.com and ring 022-4000-1234.' }, { role: 'user', content: 'and also sales@tritorc.com please' }] }, VIEWER);
    assert.equal(r.status, 200); const sent = JSON.stringify(t.fa.seen[0].body.messages);
    assert.ok(!/@tritorc\.com|98765|4000-1234/.test(sent), sent); assert.ok(sent.includes('[email]') && sent.includes('[phone]'));
    assert.ok(!JSON.stringify(t.fa.seen[0].body.system).includes('@'), 'a login that looks like an e-mail is masked in the system prompt too');
  } finally { t.close(); }
});
test('daily limit holds under parallel questions, and a failed question gives its slot back', async () => {
  const fa = await fakeAnthropic(() => ({ delay: 300, json: OKJSON })), t = await app({ fa, env: { ANTHROPIC_API_KEY: KEY } });
  try {
    await t.call('PUT', '/api/ask/settings', { dailyLimit: 1 }, ADMIN); const q = { messages: [{ role: 'user', content: 'hi' }] };
    const rs = await Promise.all([1, 2, 3, 4].map(() => t.call('POST', '/api/ask', q, VIEWER)));
    assert.deepEqual(rs.map((x) => x.status).sort(), [200, 429, 429, 429]); assert.equal(fa.seen.length, 1, 'only one question reached Anthropic');
    assert.equal((await t.call('GET', '/api/ask/status', null, VIEWER)).json.usedToday, 1);
  } finally { t.close(); }
  const bad = await fakeAnthropic((b, n) => (n === 1 ? { status: 401, json: {} } : { json: OKJSON })), t2 = await app({ fa: bad, env: { ANTHROPIC_API_KEY: KEY } });
  try {
    await t2.call('PUT', '/api/ask/settings', { dailyLimit: 1 }, ADMIN); const q = { messages: [{ role: 'user', content: 'hi' }] };
    assert.equal((await t2.call('POST', '/api/ask', q, VIEWER)).status, 502); assert.equal((await t2.call('GET', '/api/ask/status', null, VIEWER)).json.usedToday, 0);
    assert.equal((await t2.call('POST', '/api/ask', q, VIEWER)).status, 200, 'the slot was refunded'); assert.equal((await t2.call('POST', '/api/ask', { messages: [] }, VIEWER)).status, 400);
    assert.equal((await t2.call('GET', '/api/ask/status', null, VIEWER)).json.usedToday, 1, 'a rejected empty question takes no slot');
  } finally { t2.close(); }
});
test('the whole question stays inside its time budget: a hung API call, no retry when time is short, slow rounds', async () => {
  const env = { ANTHROPIC_API_KEY: KEY, ASK_DEADLINE_MS: '1500' }, q = { messages: [{ role: 'user', content: 'hi' }] };
  let fa = await fakeAnthropic(() => ({ hang: true })), t = await app({ fa, env }), t0 = Date.now();
  try { const r = await t.call('POST', '/api/ask', q, VIEWER); assert.equal(r.status, 502); assert.match(r.json.error, /Could not reach Anthropic/); assert.ok(Date.now() - t0 < 2500, 'aborted at the deadline, not after 120 s'); assert.equal((await t.call('GET', '/api/ask/status', null, VIEWER)).json.usedToday, 0); } finally { t.close(); }
  fa = await fakeAnthropic(() => ({ status: 500, json: {} })); t = await app({ fa, env }); t0 = Date.now();
  try { const r = await t.call('POST', '/api/ask', q, VIEWER); assert.equal(r.status, 502); assert.equal(fa.seen.length, 1, 'no retry: not enough time left'); assert.ok(Date.now() - t0 < 1200); } finally { t.close(); }
  fa = await fakeAnthropic(() => ({ delay: 500, json: { content: [{ type: 'tool_use', id: 'x', name: 'site_status', input: {} }], stop_reason: 'tool_use', usage: {} } })); t = await app({ fa, env }); t0 = Date.now();
  try { const r = await t.call('POST', '/api/ask', q, VIEWER); assert.equal(r.status, 200); assert.match(r.json.answer, /step or time limit/); assert.ok(Date.now() - t0 < 2300 && fa.seen.length < 8, 'stopped by the clock'); } finally { t.close(); }
});
test('a slow tool is cut off at the remaining time and its timer does not linger', async () => {
  let n = 0; const fa = await fakeAnthropic(() => (++n === 1 ? { json: { content: [{ type: 'tool_use', id: 'x', name: 'marketing_report', input: { report: 'roi' } }], stop_reason: 'tool_use', usage: {} } } : { json: OKJSON }));
  const ask = createAsk({ ...DEPS, getReport: () => new Promise(() => {}), dataDir: tmp(), env: { ANTHROPIC_BASE_URL: fa.url, ANTHROPIC_API_KEY: KEY, ASK_PROXY_SECRET: 'sekret', ASK_DEADLINE_MS: '5000' }, now: () => NOW });
  const srv = http.createServer((req, res) => ask.handle(req, res, new URL(req.url, 'http://x'))); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); const t0 = Date.now();
  try { const r = await fetch('http://127.0.0.1:' + srv.address().port + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) }); assert.equal(r.status, 200); assert.ok(Date.now() - t0 < 5600); assert.match(JSON.stringify(fa.seen[1].body.messages.at(-1)), /took too long/); } finally { srv.close(); fa.srv.close(); }
});
test('one corrupt line in the question log hides only that line', async () => {
  const dir = tmp(), t = await app({ dir, env: { ANTHROPIC_API_KEY: KEY } });
  try {
    await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'first' }] }, ADMIN); fs.appendFileSync(path.join(dir, 'ask-log.jsonl'), '{"at":"broken\n'); await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'second' }] }, ADMIN);
    const lg = (await t.call('GET', '/api/ask/log', null, ADMIN)).json; assert.deepEqual(lg.rows.map((x) => x.q), ['second', 'first']);
  } finally { t.close(); }
});
/* ---- speed: timing log, parallel tools, cached sources, compact results, state prefetch ---- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const twoTools = (b) => (typeof b.messages.at(-1).content === 'string' ? { json: { content: [{ type: 'tool_use', id: 'a', name: 'seo_checklist', input: {} }, { type: 'tool_use', id: 'b', name: 'speed_issues', input: {} }, { type: 'tool_use', id: 'c', name: 'site_overview', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 5000 } } } : { json: { ...OKJSON, usage: { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 5000 } } });
test('compact drops empty fields inside lists only', () => {
  assert.deepEqual(compact({ a: null, rows: [{ x: 1, y: null, z: '', w: 0, n: { q: null } }], t: { k: null } }), { a: null, rows: [{ x: 1, w: 0, n: { q: null } }], t: { k: null } });
});
async function plain(extraDeps, env, script) {
  const fa = await fakeAnthropic(script || twoTools), dir = tmp(), calls = {};
  const count = (k, fn, ms = 0) => async (...x) => { calls[k] = (calls[k] || 0) + 1; if (ms) await sleep(ms); return fn(...x); };
  const ask = createAsk({ ...DEPS, getChecklist: count('checklist', () => CHECKLIST, 400), getSpeed: count('speed', (p) => (p ? [] : SPEED_SUMMARY), 400), ...extraDeps(count), dataDir: dir, env: { ANTHROPIC_BASE_URL: fa.url, ANTHROPIC_API_KEY: KEY, ASK_PROXY_SECRET: 'sekret', ...env }, now: () => NOW });
  const srv = http.createServer((req, res) => ask.handle(req, res, new URL(req.url, 'http://x'))); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const post = (j) => fetch('http://127.0.0.1:' + srv.address().port + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(j) }).then((r) => r.json());
  return { fa, dir, calls, post: () => post({ messages: [{ role: 'user', content: 'x' }] }), close: () => { srv.close(); fa.srv.close(); }, log: () => fs.readFileSync(path.join(dir, 'ask-log.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)) };
}
test('tools of one step run side by side and in order; every step is timed in the log; cache tokens are counted', async () => {
  const p = await plain(() => ({}));
  try {
    const t0 = Date.now(), r = await p.post(), took = Date.now() - t0;
    assert.equal(r.answer, 'ok'); assert.ok(took < 750, 'two 400 ms sources ran together, took ' + took);
    const res = p.fa.seen[1].body.messages.at(-1).content; assert.deepEqual(res.map((x) => x.tool_use_id), ['a', 'b', 'c'], 'results keep the order of the calls'); assert.ok(JSON.parse(res[1].content).worst_pages);
    const row = p.log().at(-1); assert.equal(row.rounds_ms.length, 2); assert.deepEqual(row.tools_ms.map((x) => x.tool), ['seo_checklist', 'speed_issues', 'site_overview']); assert.ok(row.tools_ms[0].ms >= 350 && row.tools_ms[2].ms < 200);
    assert.ok(typeof row.state_ms === 'number' && row.ms >= 400 && row.in === 150 && row.out === 15 && row.tokens_cache_write === 5000 && row.tokens_cache_read === 5000);
  } finally { p.close(); }
});
test('slow sources are read once per minute and shared by repeated and parallel questions; failures are not kept', async () => {
  let p = await plain(() => ({}));
  try { await Promise.all([p.post(), p.post()]); await p.post(); assert.deepEqual([p.calls.checklist, p.calls.speed], [1, 1]); } finally { p.close(); }
  p = await plain(() => ({}), { ASK_CACHE_MS: '0' });
  try { await p.post(); await p.post(); assert.deepEqual([p.calls.checklist, p.calls.speed], [2, 2]); } finally { p.close(); }
  let n = 0; p = await plain((count) => ({ getChecklist: count('c2', async () => { if (++n === 1) throw new Error('db blip'); return CHECKLIST; }) }));
  try { await p.post(); await p.post(); assert.equal(p.calls.c2, 2, 'the failed read was tried again'); } finally { p.close(); }
});
test('the dashboard data loads while the first model call is under way', async () => {
  const fb = await fakeAnthropic((b, n) => (n === 1 ? { delay: 500, json: { content: [{ type: 'tool_use', id: 'z', name: 'site_overview', input: {} }], stop_reason: 'tool_use', usage: {} } } : { json: OKJSON }));
  const ask = createAsk({ ...DEPS, getState: async () => { await sleep(500); return S; }, dataDir: tmp(), env: { ANTHROPIC_BASE_URL: fb.url, ANTHROPIC_API_KEY: KEY, ASK_PROXY_SECRET: 'sekret' }, now: () => NOW });
  const srv = http.createServer((req, res) => ask.handle(req, res, new URL(req.url, 'http://x'))); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try { const t0 = Date.now(), r = await fetch('http://127.0.0.1:' + srv.address().port + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) }).then((x) => x.json()); assert.equal(r.answer, 'ok'); assert.ok(Date.now() - t0 < 850, 'slow state (500 ms) and the first model call (500 ms) overlapped: ' + (Date.now() - t0)); } finally { srv.close(); fb.srv.close(); }
});
test('max_tokens is 1200 even if an older settings file saved 1800; the model is unchanged', async () => {
  const dir = tmp(); fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'claude-sonnet-5-5', maxTokens: 1800, dailyLimit: 60, enabled: true }));
  const t = await app({ dir, env: { ANTHROPIC_API_KEY: KEY } });
  try { await t.call('POST', '/api/ask', { messages: [{ role: 'user', content: 'hi' }] }, ADMIN); assert.equal(t.fa.seen[0].body.max_tokens, 1200); assert.equal(t.fa.seen[0].body.model, 'claude-sonnet-5-5'); } finally { t.close(); }
});
