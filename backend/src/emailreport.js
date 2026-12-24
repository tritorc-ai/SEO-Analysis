// The SEO report by email: the summary itself, the saved recipients, "send now", and the automatic send on the days an admin or editor chose (schedule.js).
// Figures come from the same calculations Ask Claude uses (ask.js runTool), so they match the dashboard. Setup: SETUP_EMAIL.md.
// Routes live under /api/ask-report because nginx's "location /api/ask" (a prefix) already adds who is signed in for those paths.
import { EMAIL_RE, MailError, mailConfig, mailReady, sendMail } from './mailer.js';
import { reportHtml, reportText, n0, n1 } from './emailhtml.js';
import { checkDates, cleanSchedule, datesOf, describe, describeDates, dueSlot, nextSlot, slotText, today } from './schedule.js';
export { reportHtml };

export const MAX_RECIPIENTS = 20, MAX_NOW = 10;
export const DEFAULT_SCHEDULE = { on: true, freq: 'monthly', dom: 1, time: '10:00', range: 'month' };   // until someone changes it: the 1st at 10 am India time, last month
const RETRY_MS = 60 * 60e3, MAX_TRIES = 6;                            // a failed automatic send is tried again hourly, not every tick (repeated bad sign-ins can lock a mailbox)
const err = (status, m) => Object.assign(new Error(m), { status });
const iso = (d) => d.toISOString().slice(0, 10), shift = (s, n) => iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
const nice = (s, o = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });

/** The dates of a report and of the time before it. kind: month, week, 7, 30 or custom (with from and to). */
export function periodOf(kind, now, from, to) {
  const d = datesOf(kind, now, from, to), days = Math.round((Date.parse(d.to) - Date.parse(d.from)) / 864e5) + 1, prev = { from: d.prevFrom, to: d.prevTo };
  if (kind === 'month') return { kind, from: d.from, to: d.to, prev, label: nice(d.from, { month: 'long', year: 'numeric' }), versus: nice(prev.from, { month: 'long', year: 'numeric' }) };
  return { kind, from: d.from, to: d.to, prev, label: d.from === d.to ? nice(d.from) : nice(d.from) + ' to ' + nice(d.to), versus: kind === 'week' ? 'the week before' : days === 1 ? 'the day before' : 'the ' + days + ' days before' };
}

// key, label, format, kind of change, short name when it is also a headline tile: % = percent, pt = difference in points, pos = difference in rank (lower is better)
const KPIS = [['sessions', 'Website visits (sessions)', n0, '%', 'Website visits'], ['avg_daily_users', 'Average daily users', n0, '%'], ['organic_sessions', 'Visits from organic search', n0, '%'], ['engagement_rate_pct', 'Engagement rate', (v) => n1(v) + '%', 'pt'],
  ['search_clicks', 'Google search clicks', n0, '%', 'Google clicks'], ['search_impressions', 'Google search impressions', n0, '%'], ['ctr_pct', 'Click-through rate', (v) => (Math.round(v * 100) / 100) + '%', 'pt'], ['avg_position', 'Average Google position', n1, 'pos', 'Google position'],
  ['form_submissions', 'Form submissions', n0, '%', 'Form submissions'], ['quote_requests', 'Quote requests', n0, '%'], ['whatsapp_clicks', 'WhatsApp clicks', n0, '%'], ['phone_clicks', 'Phone clicks', n0, '%'], ['file_downloads', 'Catalogue downloads', n0, '%'], ['uptime_pct', 'Website uptime', (v) => (Math.round(v * 100) / 100) + '%', 'pt']];

function changeOf(cur, prev, kind) {
  if (cur == null || prev == null || (kind === '%' && !prev)) return null;
  const d = kind === '%' ? ((cur - prev) / prev) * 100 : cur - prev, q = kind === 'pt' && Math.abs(d) < 1 ? 100 : 10, r = Math.round(d * q) / q;
  if (!r) return { good: null, text: 'no change' };
  return { good: kind === 'pos' ? r < 0 : r > 0, text: kind === 'pos' ? Math.abs(r) + (Math.abs(r) === 1 ? ' place ' : ' places ') + (r < 0 ? 'better' : 'worse') : (r > 0 ? '▲ ' : '▼ ') + Math.abs(r).toLocaleString('en-IN') + (kind === '%' ? '%' : ' points') };
}

/** Everything the email shows, as plain data. A source that is missing or fails only leaves out its own section. */
export async function reportData(state, runTool, p) {
  const opt = async (name, args) => { try { const r = await runTool(name, args, state); return r && !r.error ? r : {}; } catch { return {}; } }, range = { from: p.from, to: p.to };
  const [cur, prev, queries, chances, pages, falling, cwv, audit, critical, trend, paid, clSite, clPages, ai, status] = await Promise.all([
    runTool('site_overview', range, state), runTool('site_overview', { from: p.prev.from, to: p.prev.to }, state),
    opt('queries', { brand: 'exclude', limit: 8 }), opt('queries', { brand: 'exclude', min_position: 8, max_position: 20, sort_by: 'impressions', limit: 5 }), opt('pages', { limit: 8 }), opt('pages', { sort_by: 'clicks_change', order: 'asc', limit: 5 }),
    opt('core_web_vitals', { device: 'mobile', limit: 1 }), opt('audit', { show: 'both', limit: 1 }), opt('audit', { show: 'issues', severity: 'Critical', limit: 3 }), opt('trend', { metric: 'sessions', group_by: 'week', ...range }),
    opt('paid_summary', { ...range, group_by: 'platform' }), opt('clarity', { view: 'site' }), opt('clarity', { view: 'pages', sort_by: 'dead_clicks', limit: 1 }), opt('aeo_geo', { limit: 1 }), opt('site_status', {})]);
  const kpis = KPIS.filter(([k]) => cur.current[k] != null).map(([key, label, f, kind, short]) => ({ key, label, short, value: f(cur.current[key]), before: prev.current[key] == null ? '-' : f(prev.current[key]), change: changeOf(cur.current[key], prev.current[key], kind) }));
  const daily = state.live.daily || {}, days = Object.keys(daily).sort(), lastOf = (f) => days.filter((d) => daily[d][f] != null).pop() || null, notes = [];
  for (const [f, name] of [['sessions', 'Google Analytics'], ['clicks', 'Google Search Console']]) { const l = lastOf(f); if (!l || l < p.to) notes.push(name + (l ? ' data runs up to ' + nice(l) + ', so the end of this period is not complete yet.' : ' has no data yet.')); }
  const first = days[0]; if (first && first > p.prev.from) notes.push('Data starts on ' + nice(first) + ', so the comparison period is not complete.');

  const weeks = (trend.rows || []).filter((w) => w.value != null && w.days > 0).map((w) => { const a = w.period_start < p.from ? p.from : w.period_start, z = shift(w.period_start, 6) > p.to ? p.to : shift(w.period_start, 6), dm = { day: 'numeric', month: 'short' }; return { label: a === z ? nice(a, dm) : nice(a, dm) + ' to ' + nice(z, dm), perDay: w.value / w.days }; });
  const channels = (cur.sessions_by_channel || []).slice(0, 6), au = cur.audience_latest_window || {}, share = (t, l) => (l && l.length ? [t + l.slice(0, 4).map((x) => x.name + ' ' + n0(x.share_pct) + '%').join(', ') + '.'] : []);
  const money = (cu, v) => (v == null ? '-' : (cu && cu !== '?' ? cu + ' ' : '') + v.toLocaleString('en-IN', { maximumFractionDigits: 2 })), names = { google: 'Google Ads', meta: 'Meta (Facebook, Instagram)', linkedin: 'LinkedIn' };
  const fresh = clSite.site && clSite.site.sessions > 0 && clSite.latest_snapshot_date >= shift(p.to, -3) && !(clSite.hours_since_fetch > 24 * 7), w = fresh && (clPages.rows || [])[0];   // old behaviour data is left out rather than shown as current
  const losers = (falling.rows || []).filter((r) => r.clicks != null && r.clicks_prev != null && r.clicks_prev - r.clicks >= Math.max(5, r.clicks_prev * 0.1));   // small wobbles are not news
  const issues = { open: audit.issues ? audit.issues.matching : 0, critical: critical.issues ? critical.issues.matching : 0, rows: critical.issues ? critical.issues.rows : [] };

  const health = [], add = (label, text, tone) => health.push({ label, text, tone });
  const sp = cwv.page_counts_by_status || {}, site = cwv.site_wide_field_data, word = (x) => String(x).replace(/_/g, ' '), sc = audit.scores || {}, up = status.uptime_pct || {}, ssl = status.ssl_certificate;
  const slow = site ? [site.lcp_seconds > 2.5 && 'main content appears in ' + site.lcp_seconds + ' s (good is 2.5 s or less)', site.inp_ms > 200 && 'reacts to a tap in ' + site.inp_ms + ' ms (good is 200 ms or less)', site.cls > 0.1 && 'layout shift is ' + site.cls + ' (good is 0.1 or less)'].filter(Boolean) : [];   // only what misses the target
  if (site) add('Mobile speed for real visitors, whole site', word(site.status) + (slow.length ? ': ' + slow.join('; ') : ''), site.status === 'good' ? 'good' : site.status === 'poor' ? 'bad' : 'warn');
  if (sp.good + sp.needs_improvement + sp.poor > 0) add('Pages with their own speed data', sp.good + ' good, ' + sp.needs_improvement + ' need improvement, ' + sp.poor + ' poor', sp.poor ? 'warn' : 'good');
  if (sc.mean != null) add('On-page SEO score', sc.mean + ' out of 100 on average; ' + n0(sc.pages_below_threshold) + ' of ' + n0(sc.pages_scored) + ' pages are below ' + sc.threshold, sc.mean >= sc.threshold ? 'good' : 'warn');
  if (audit.issues) add('Open SEO issues', n0(issues.open) + ', of which ' + n0(issues.critical) + ' critical', issues.critical ? 'bad' : issues.open ? 'warn' : 'good');
  if (ai.mean_aeo != null && ai.mean_geo != null) add('Ready for AI answers (ChatGPT, Google AI)', 'answers ' + n0(ai.mean_aeo) + ', trust facts ' + n0(ai.mean_geo) + ' out of 100 (pass is ' + ai.pass_threshold + ')', Math.min(ai.mean_aeo, ai.mean_geo) >= ai.pass_threshold ? 'good' : 'warn');
  if (up.last_30_days != null) add('Uptime, last 30 days', up.last_30_days + '%', up.last_30_days >= 99.9 ? 'good' : 'warn');
  if (ssl) add('Security certificate', ssl.days_left < 0 ? 'expired on ' + nice(ssl.expires) : 'valid until ' + nice(ssl.expires) + ' (' + ssl.days_left + ' days)', ssl.days_left <= 7 ? 'bad' : ssl.days_left <= 21 ? 'warn' : 'good');

  // plain sentences, each built only from a number shown further down
  const K = Object.fromEntries(kpis.map((k) => [k.key, k])), summary = [], pct = (k) => k.change.text.replace(/^[▲▼] /, ''), moved = (k) => (!k.change ? '' : k.change.good == null ? ', the same as before' : (k.change.good ? ', up ' : ', down ') + pct(k) + ' on ' + p.versus);
  if (K.sessions) summary.push('The website had ' + K.sessions.value + ' visits' + moved(K.sessions) + '.');
  if (K.search_clicks) summary.push('Google search brought ' + K.search_clicks.value + ' clicks' + moved(K.search_clicks) + (K.avg_position ? '. The average position is ' + K.avg_position.value + (K.avg_position.change && K.avg_position.change.good != null ? ' (' + K.avg_position.change.text + ')' : '') : '') + '.');
  if (K.form_submissions) summary.push('Visitors sent ' + K.form_submissions.value + ' forms' + moved(K.form_submissions) + '.');
  if (channels[0] && K.sessions) summary.push(channels[0].channel + ' was the biggest source of visits, with ' + n0(channels[0].sessions) + '.');
  if (issues.critical) summary.push('Needs attention: ' + n0(issues.critical) + ' critical SEO ' + (issues.critical === 1 ? 'issue is' : 'issues are') + ' open.');

  const actions = issues.rows.map((x) => ({ title: 'Fix: ' + x.type, where: x.path, how: x.fix || '' }));
  if (ssl && ssl.days_left <= 21) actions.unshift({ title: ssl.days_left < 0 ? 'Renew the security certificate now' : 'Check that the security certificate renews', where: 'Valid until ' + nice(ssl.expires) });
  if (losers[0]) actions.push({ title: 'Look into the page that lost the most Google clicks', where: losers[0].path, how: 'From ' + n0(losers[0].clicks_prev) + ' to ' + n0(losers[0].clicks) + ' clicks' + (losers[0].position_prev != null && losers[0].avg_position != null ? '; position ' + n1(losers[0].position_prev) + ' to ' + n1(losers[0].avg_position) : '') + '.' });
  const c0 = (chances.rows || [])[0]; if (c0) actions.push({ title: 'Improve the page for "' + c0.query + '"', where: c0.top_page, how: 'Shown ' + n0(c0.impressions) + ' times at position ' + n1(c0.avg_position) + ', with ' + n0(c0.clicks) + (c0.clicks === 1 ? ' click.' : ' clicks.') });

  return { period: p, kpis, notes, hasData: kpis.length > 0, summary, weeks, channels, audience: [...share('Devices: ', au.device), ...share('Top countries: ', au.country)],
    queries: (queries.rows || []).filter((r) => r.clicks > 0), chances: chances.rows || [], pages: (pages.rows || []).filter((r) => r.clicks > 0).map((r) => ({ ...r, change: changeOf(r.clicks, r.clicks_prev, '%') })), losers,
    paid: (paid.rows || []).map((r) => ({ name: names[r.group] || r.group, spend: money(r.currency, r.spend), clicks: r.clicks, cpc: money(r.currency, r.cpc), conversions: r.conversions })),
    clarity: fresh ? { date: nice(clSite.latest_snapshot_date), sessions: clSite.site.sessions, rage: clSite.site.rage_clicks_sessions_pct, dead: clSite.site.dead_clicks_sessions_pct, quick: clSite.site.quickbacks_sessions_pct, worst: w && w.dead_clicks_sessions_pct > 0 ? { path: w.path, pct: w.dead_clicks_sessions_pct } : null } : null,
    issues, health, actions };
}

export function parseEmails(v, max) {
  const list = [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) throw err(400, 'Add at least one email address.');
  const bad = list.find((x) => x.length > 200 || !EMAIL_RE.test(x)); if (bad) throw err(400, '"' + bad.slice(0, 80) + '" is not a valid email address.');
  if (list.length > max) throw err(400, 'At most ' + max + ' addresses at a time.');
  return list;
}

export function createEmailReport({ getDb, getState, runTool, identity, siteId = 'tritorc', env = process.env, now = () => new Date(), send = sendMail }) {
  const url = (env.DASHBOARD_URL || 'https://seodashboard.tritorc.com').replace(/\/+$/, '');
  const settings = async () => (await getDb()).collection('report_settings');
  const people = async () => (await getDb()).collection('report_recipients'), logs = async () => (await getDb()).collection('report_sends');
  const id = (email) => siteId + ':' + email, clean = (r) => ({ email: r.email, monthly: r.monthly !== false });
  const recipients = async () => (await (await people()).find({ siteId }).sort({ addedAt: 1 }).toArray()).map(clean);

  async function schedule() { const [d] = await (await settings()).find({ _id: siteId + ':schedule' }).toArray(); return d ? { s: d.schedule, savedAt: d.savedAt, by: d.by } : { s: DEFAULT_SCHEDULE, savedAt: 0, by: '' }; }

  async function build(period, test) {
    const d = await reportData(await getState(), runTool, period);
    return { data: d, subject: (test ? '[Test] ' : '') + 'TRITORC website SEO report · ' + d.period.label, html: reportHtml(d, url), text: reportText(d, url) };
  }
  async function deliver(period, to, what, by, test) {
    const m = await build(period, test); if (!m.data.hasData) throw err(409, 'There is no data for ' + m.data.period.label + ' yet, so nothing was sent.');
    const r = await send({ to, subject: m.subject, html: m.html, text: m.text }, env), sent = to.length - r.rejected.length;
    await (await logs()).insertOne({ siteId, kind: test ? 'test' : 'manual', status: 'sent', what: what + ' · ' + m.data.period.label, at: now(), to: sent, by }).catch((e) => console.error('report log:', e.message));   // the email has gone: a log problem must not look like a failed send
    return { sent, rejected: r.rejected };
  }

  /** The automatic send. Safe to call often and from several servers: the record of this planned time is claimed in the database before anything is sent. */
  async function tick() {
    if (!mailReady(env)) return 'not due';
    const { s, savedAt } = await schedule(), slot = dueSlot(s, now(), savedAt); if (slot == null) return 'not due';
    const to = (await recipients()).filter((r) => r.monthly).map((r) => r.email); if (!to.length) return 'nobody';
    const p = periodOf(s.range, new Date(slot), s.from, s.to), key = siteId + ':auto:' + new Date(slot).toISOString(), col = await logs(), at = now();   // dates count from the planned time, also when it goes out late
    const base = { siteId, kind: 'monthly', what: 'Automatic report · ' + p.label };
    try { await col.insertOne({ _id: key, ...base, status: 'sending', at, tries: 1, to: 0, by: 'automatic' }); }
    catch (e) {
      if (e.code !== 11000) throw e;
      const r = await col.updateOne({ _id: key, status: 'failed', tries: { $lt: MAX_TRIES }, at: { $lt: new Date(at.getTime() - RETRY_MS) } }, { $set: { status: 'sending', at }, $inc: { tries: 1 } });
      if (!r.modifiedCount) return 'done';                         // sent, being sent, or waiting for the next try. A crash in mid-send stays "sending": better one missed email than two
    }
    try {
      const m = await build(p); if (!m.data.hasData) throw err(409, 'No data for ' + p.label + ' yet');
      const r = await send({ to, subject: m.subject, html: m.html, text: m.text }, env);
      await col.updateOne({ _id: key }, { $set: { status: 'sent', at: now(), to: to.length - r.rejected.length }, $unset: { error: '' } }); return 'sent';
    } catch (e) { await col.updateOne({ _id: key, status: 'sending' }, { $set: { status: 'failed', at: now(), error: String(e.message).slice(0, 300) } }); return 'failed'; }
  }
  function start() { const run = () => tick().catch((e) => console.error(new Date().toISOString(), 'automatic report:', e.message)); setTimeout(run, 90_000).unref(); setInterval(run, 60e3).unref(); }

  /* ---------- HTTP ---------- */
  const reply = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
  async function body(req) {
    if (!(req.headers['content-type'] || '').includes('application/json')) throw err(415, 'Bad request');
    const ch = []; let n = 0; for await (const c of req) { n += c.length; if (n > 20_000) throw err(413, 'Request too large'); ch.push(c); }
    try { const j = JSON.parse(Buffer.concat(ch).toString() || '{}'); if (j && typeof j === 'object') return j; } catch { /* below */ } throw err(400, 'Bad request');
  }
  const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } };
  const pick = (o) => { const k = String(o.period || 'month'); if (k === 'custom') { const d = checkDates(o.from, o.to, shift(today(now()), -1)); return periodOf(k, now(), d.from, d.to); } return periodOf(['7', '30', 'week'].includes(k) ? k : 'month', now()); };
  // what the next automatic report will cover; without a next one, what the schedule means today
  async function planned() { const { s } = await schedule(), n = nextSlot(s, now()); return periodOf(s.range, n == null ? now() : new Date(n), s.from, s.to); }
  // a test or preview shows the dates the schedule means today, unless other dates are asked for
  async function testDates(j) { if (j.period && j.period !== 'schedule') return j; const { s } = await schedule(); return s.range === 'custom' ? { period: 'custom', from: s.from, to: s.to < today(now()) ? s.to : shift(today(now()), -1) } : { period: s.range }; }
  async function status() {
    const rows = await (await logs()).find({ siteId }).sort({ at: -1 }).limit(10).toArray(), { s, by } = await schedule(), next = nextSlot(s, now());
    return { canEdit: true, mailReady: mailReady(env), from: mailConfig(env).from, schedule: s, scheduleBy: by, when: describe(s), covers: describeDates(s), next: next == null ? null : slotText(next), nextCovers: next == null ? null : (await planned()).label, today: today(now()), month: periodOf('month', now()).label, recipients: await recipients(), recent: rows.map((r) => ({ at: r.at, what: r.what, kind: r.kind, status: r.status, to: r.to, by: r.by, error: r.error })) };
  }

  async function handle(req, res, u) {
    const p = u.pathname.replace(/\/+$/, ''), m = req.method; if (!/^\/api\/ask-report(\/|$)/.test(p)) return false;
    try {
      const who = identity(req), can = who.signedIn && (who.role === 'admin' || who.role === 'editor');
      if (p === '/api/ask-report' && m === 'GET') return reply(res, 200, can ? await status() : { canEdit: false, signedIn: who.signedIn });
      if (!can) throw err(403, who.signedIn ? 'Only administrators and editors can do this.' : 'Open the dashboard through its normal address and sign in first.');
      if (m !== 'GET' && !sameOrigin(req)) throw err(403, 'Request blocked (it did not come from the dashboard page).');
      if (p === '/api/ask-report/preview' && m === 'GET') { const x = await build(pick(await testDates(Object.fromEntries(u.searchParams)))); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(x.html); return true; }
      if (p === '/api/ask-report/recipients' && ['POST', 'PATCH', 'DELETE'].includes(m)) {
        const j = await body(req), col = await people();
        if (m === 'POST') {
          const add = parseEmails(j.emails, MAX_RECIPIENTS), have = new Set((await recipients()).map((r) => r.email)), fresh = add.filter((e) => !have.has(e));
          if (have.size + fresh.length > MAX_RECIPIENTS) throw err(400, 'The list can hold at most ' + MAX_RECIPIENTS + ' addresses.');
          for (const email of fresh) await col.updateOne({ _id: id(email) }, { $setOnInsert: { siteId, email, monthly: true, addedBy: who.id, addedAt: now() } }, { upsert: true });
        } else { const [email] = parseEmails([j.email], 1); if (m === 'DELETE') await col.deleteOne({ _id: id(email) }); else await col.updateOne({ _id: id(email) }, { $set: { monthly: !!j.monthly } }); }
        return reply(res, 200, await status());
      }
      if (p === '/api/ask-report/schedule' && m === 'PUT') {
        const s = cleanSchedule(await body(req), now());
        await (await settings()).updateOne({ _id: siteId + ':schedule' }, { $set: { siteId, schedule: s, savedAt: now(), by: who.id } }, { upsert: true });
        return reply(res, 200, await status());
      }
      if (p === '/api/ask-report/send' && m === 'POST') { const j = await body(req); return reply(res, 200, await deliver(pick({ period: j.period, ...j.dates }), parseEmails(j.to, MAX_NOW), 'Report sent by hand', who.id, false)); }
      if (p === '/api/ask-report/test' && m === 'POST') {
        const to = (await recipients()).filter((r) => r.monthly).map((r) => r.email); if (!to.length) throw err(400, 'Tick "Automatic report" for at least one person first.');
        return reply(res, 200, await deliver(pick(await testDates(await body(req))), to, 'Test', who.id, true));
      }
      throw err(404, 'Not found');
    } catch (e) {
      if (e.status || e instanceof MailError) return reply(res, e.status, { error: e.message });
      console.error(new Date().toISOString(), 'email report error:', e.message); return reply(res, 500, { error: 'Something went wrong on the server. Please try again.' });
    }
  }
  return { handle, tick, start, build };
}
