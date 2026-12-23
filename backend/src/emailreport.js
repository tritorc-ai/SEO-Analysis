// The SEO report by email: the summary itself, the saved recipients, "send now", and the automatic send on the 1st of the month.
// Figures come from the same calculations Ask Claude uses (ask.js runTool), so they match the dashboard. Setup: SETUP_EMAIL.md.
// Routes live under /api/ask-report because nginx's "location /api/ask" (a prefix) already adds who is signed in for those paths.
import { EMAIL_RE, MailError, mailConfig, mailReady, sendMail } from './mailer.js';

export const MAX_RECIPIENTS = 20, MAX_NOW = 10, SEND_HOUR = 10;     // 10 am India time
const RETRY_MS = 60 * 60e3, MAX_TRIES = 6;                            // a failed monthly send is tried again hourly, not every tick (repeated bad sign-ins can lock a mailbox)
const E = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const err = (status, m) => Object.assign(new Error(m), { status });
const iso = (d) => d.toISOString().slice(0, 10), shift = (s, n) => iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
const nice = (s, o = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
const ist = (now) => { const d = new Date(now.getTime() + 330 * 60e3); return { day: iso(d), dom: d.getUTCDate(), hour: d.getUTCHours() }; };

/** "month" = last full calendar month against the month before; "30" = the 30 days to yesterday against the 30 before. */
export function periodOf(kind, now) {
  const today = ist(now).day;
  if (kind === '30') { const to = shift(today, -1), from = shift(to, -29); return { kind, from, to, prev: { from: shift(from, -30), to: shift(from, -1) }, label: nice(from) + ' to ' + nice(to), versus: 'the 30 days before' }; }
  const [y, m] = today.split('-').map(Number), at = (k, d) => iso(new Date(Date.UTC(y, m - 1 + k, d)));
  const from = at(-1, 1), to = at(0, 0), pf = at(-2, 1);
  return { kind: 'month', from, to, prev: { from: pf, to: at(-1, 0) }, label: nice(from, { month: 'long', year: 'numeric' }), versus: nice(pf, { month: 'long', year: 'numeric' }) };
}

const n0 = (v) => Math.round(v).toLocaleString('en-IN'), n1 = (v) => (Math.round(v * 10) / 10).toLocaleString('en-IN');
// key, label, format, kind of change: % = percent, pt = difference in points, pos = difference in rank (lower is better)
const KPIS = [['sessions', 'Website visits (sessions)', n0, '%'], ['avg_daily_users', 'Average daily users', n0, '%'], ['organic_sessions', 'Visits from organic search', n0, '%'], ['engagement_rate_pct', 'Engagement rate', (v) => n1(v) + '%', 'pt'],
  ['search_clicks', 'Google search clicks', n0, '%'], ['search_impressions', 'Google search impressions', n0, '%'], ['ctr_pct', 'Click-through rate', (v) => (Math.round(v * 100) / 100) + '%', 'pt'], ['avg_position', 'Average Google position', n1, 'pos'],
  ['form_submissions', 'Form submissions', n0, '%'], ['quote_requests', 'Quote requests', n0, '%'], ['whatsapp_clicks', 'WhatsApp clicks', n0, '%'], ['phone_clicks', 'Phone clicks', n0, '%'], ['file_downloads', 'Catalogue downloads', n0, '%'], ['uptime_pct', 'Website uptime', (v) => (Math.round(v * 100) / 100) + '%', 'pt']];

function changeOf(cur, prev, kind) {
  if (cur == null || prev == null || (kind === '%' && !prev)) return null;
  const d = kind === '%' ? ((cur - prev) / prev) * 100 : cur - prev, r = Math.round(d * 10) / 10;
  if (!r) return { good: null, text: 'no change' };
  return { good: kind === 'pos' ? r < 0 : r > 0, text: (r > 0 ? '▲ ' : '▼ ') + Math.abs(r) + (kind === '%' ? '%' : kind === 'pt' ? ' points' : ' places') };
}

/** Everything the email shows, as plain data. */
export async function reportData(state, runTool, p) {
  const [cur, prev, queries, pages, cwv, audit, critical] = await Promise.all([
    runTool('site_overview', { from: p.from, to: p.to }, state), runTool('site_overview', { from: p.prev.from, to: p.prev.to }, state),
    runTool('queries', { brand: 'exclude', limit: 5 }, state), runTool('pages', { limit: 5 }, state), runTool('core_web_vitals', { device: 'mobile' }, state),
    runTool('audit', { show: 'both', limit: 1 }, state), runTool('audit', { show: 'issues', severity: 'Critical', limit: 5 }, state)]);
  const kpis = KPIS.filter(([k]) => cur.current[k] != null).map(([k, label, f, kind]) => ({ label, value: f(cur.current[k]), change: changeOf(cur.current[k], prev.current[k], kind) }));
  const daily = state.live.daily || {}, days = Object.keys(daily).sort(), lastOf = (f) => days.filter((d) => daily[d][f] != null).pop() || null, notes = [];
  for (const [f, name] of [['sessions', 'Google Analytics'], ['clicks', 'Google Search Console']]) { const l = lastOf(f); if (!l || l < p.to) notes.push(name + (l ? ' data runs up to ' + nice(l) + ', so the end of this period is not complete yet.' : ' has no data yet.')); }
  const first = days[0]; if (first && first > p.prev.from) notes.push('Data starts on ' + nice(first) + ', so the comparison period is not complete.');
  return { period: p, kpis, notes, hasData: kpis.length > 0,
    channels: cur.sessions_by_channel.slice(0, 6), queries: (queries.rows || []).filter((r) => r.clicks > 0), pages: (pages.rows || []).filter((r) => r.clicks > 0),
    speed: { ...cwv.page_counts_by_status, site: cwv.site_wide_field_data }, audit: audit.scores || {}, issues: { open: audit.issues ? audit.issues.matching : 0, critical: critical.issues ? critical.issues.matching : 0, rows: critical.issues ? critical.issues.rows : [] } };
}

export function reportHtml(d, dashboardUrl) {
  const c = 'padding:7px 8px;border-bottom:1px solid #e5e7eb;font-size:13px;', r = c + 'text-align:right;white-space:nowrap;', table = (rows) => '<table role="presentation" style="width:100%;border-collapse:collapse">' + rows + '</table>';
  const h = (t, s) => '<h3 style="margin:24px 0 6px;font-size:14px;color:#111827">' + E(t) + (s ? ' <span style="font-weight:400;color:#6b7280;font-size:12px">' + E(s) + '</span>' : '') + '</h3>';
  const th = (...x) => '<tr>' + x.map((t, i) => '<td style="' + (i ? r : c) + 'color:#6b7280;font-size:11px">' + E(t) + '</td>').join('') + '</tr>';
  const chg = (x) => (x ? '<span style="color:' + (x.good == null ? '#6b7280' : x.good ? '#15803d' : '#b91c1c') + '">' + E(x.text) + '</span>' : '<span style="color:#6b7280">no comparison</span>');
  const list = (title, sub, head, rows) => (rows.length ? h(title, sub) + table(th(...head) + rows.map((x) => '<tr>' + x.map((v, i) => '<td style="' + (i ? r : c + 'word-break:break-word;') + '">' + E(v) + '</td>').join('') + '</tr>').join('')) : '');
  const sp = d.speed, own = sp.good + sp.needs_improvement + sp.poor;
  const facts = [
    ...(own ? ['Mobile speed (Core Web Vitals): ' + sp.good + ' pages good, ' + sp.needs_improvement + ' need improvement, ' + sp.poor + ' poor.'] : sp.site ? ['Mobile speed (Core Web Vitals), whole site: ' + String(sp.site.status).replace(/_/g, ' ') + '.'] : []),
    ...(d.audit.mean != null ? ['On-page SEO score: ' + d.audit.mean + ' out of 100 on average across ' + n0(d.audit.pages_scored) + ' pages; ' + n0(d.audit.pages_below_threshold) + ' pages are below ' + d.audit.threshold + '.'] : []),
    n0(d.issues.open) + ' SEO issues are open, ' + n0(d.issues.critical) + ' of them critical.'];
  return '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827"><div style="max-width:640px;margin:0 auto;padding:20px"><div style="background:#fff;border-radius:10px;padding:22px">'
    + '<h2 style="margin:0 0 2px;font-size:18px">TRITORC · Website SEO report</h2><div style="color:#6b7280;font-size:13px">' + E(d.period.label) + ' · compared with ' + E(d.period.versus) + '</div>'
    + h('At a glance') + (d.kpis.length ? table(d.kpis.map((k) => '<tr><td style="' + c + 'color:#374151">' + E(k.label) + '</td><td style="' + r + 'font-weight:600">' + E(k.value) + '</td><td style="' + r + '">' + chg(k.change) + '</td></tr>').join('')) : '<p style="font-size:13px">No traffic or search data was recorded for this period.</p>')
    + d.notes.map((t) => '<p style="margin:8px 0 0;font-size:12px;color:#92400e">' + E(t) + '</p>').join('')
    + list('Where visits came from', '', ['Channel', 'Sessions'], d.channels.map((x) => [x.channel, n0(x.sessions)]))
    + list('Top search terms', 'without the TRITORC name, latest 28 days', ['Search term', 'Clicks', 'Position'], d.queries.map((x) => [x.query, n0(x.clicks), x.avg_position == null ? '-' : n1(x.avg_position)]))
    + list('Top pages from Google', 'latest 28 days', ['Page', 'Clicks', 'Impressions'], d.pages.map((x) => [x.path, n0(x.clicks), n0(x.impressions)]))
    + h('Website health', 'today') + '<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.6">' + facts.map((t) => '<li>' + E(t) + '</li>').join('') + '</ul>'
    + list('Critical issues to fix first', '', ['Issue', 'Page'], d.issues.rows.map((x) => [x.type, x.path])).replace(/white-space:nowrap;/g, '')
    + '<p style="margin:24px 0 0"><a href="' + E(dashboardUrl) + '" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;font-size:13px;padding:10px 18px;border-radius:6px">Open the SEO dashboard</a></p>'
    + '<div style="margin-top:20px;color:#6b7280;font-size:11px">Sent from the TRITORC SEO dashboard.</div></div></div></body></html>';
}
const reportText = (d, url) => ['TRITORC website SEO report: ' + d.period.label, 'Compared with ' + d.period.versus, '', ...d.kpis.map((k) => k.label + ': ' + k.value + (k.change ? ' (' + k.change.text + ')' : '')), '', ...d.notes, 'Open the dashboard: ' + url].join('\n');

export function parseEmails(v, max) {
  const list = [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) throw err(400, 'Add at least one email address.');
  const bad = list.find((x) => x.length > 200 || !EMAIL_RE.test(x)); if (bad) throw err(400, '"' + bad.slice(0, 80) + '" is not a valid email address.');
  if (list.length > max) throw err(400, 'At most ' + max + ' addresses at a time.');
  return list;
}

export function createEmailReport({ getDb, getState, runTool, identity, siteId = 'tritorc', env = process.env, now = () => new Date(), send = sendMail }) {
  const url = (env.DASHBOARD_URL || 'https://seodashboard.tritorc.com').replace(/\/+$/, '');
  const people = async () => (await getDb()).collection('report_recipients'), logs = async () => (await getDb()).collection('report_sends');
  const id = (email) => siteId + ':' + email, clean = (r) => ({ email: r.email, monthly: r.monthly !== false });
  const recipients = async () => (await (await people()).find({ siteId }).sort({ addedAt: 1 }).toArray()).map(clean);

  async function build(kind, test) {
    const d = await reportData(await getState(), runTool, periodOf(kind, now()));
    return { data: d, subject: (test ? '[Test] ' : '') + 'TRITORC website SEO report · ' + d.period.label, html: reportHtml(d, url), text: reportText(d, url) };
  }
  async function deliver(kind, to, what, by, test) {
    const m = await build(kind, test); if (!m.data.hasData) throw err(409, 'There is no data for ' + m.data.period.label + ' yet, so nothing was sent.');
    const r = await send({ to, subject: m.subject, html: m.html, text: m.text }, env), sent = to.length - r.rejected.length;
    await (await logs()).insertOne({ siteId, kind: test ? 'test' : 'manual', status: 'sent', what: what + ' · ' + m.data.period.label, at: now(), to: sent, by }).catch((e) => console.error('report log:', e.message));   // the email has gone: a log problem must not look like a failed send
    return { sent, rejected: r.rejected };
  }

  /** The automatic send. Safe to call often and from several servers: the month's record is claimed in the database before anything is sent. */
  async function tick() {
    const t = ist(now()); if (!(mailReady(env) && ((t.dom === 1 && t.hour >= SEND_HOUR) || t.dom === 2 || t.dom === 3))) return 'not due';   // the 2nd and 3rd catch up after an outage
    const to = (await recipients()).filter((r) => r.monthly).map((r) => r.email); if (!to.length) return 'nobody';
    const p = periodOf('month', now()), key = siteId + ':monthly:' + p.from.slice(0, 7), col = await logs(), at = now();
    const base = { siteId, kind: 'monthly', what: 'Monthly report · ' + p.label };
    try { await col.insertOne({ _id: key, ...base, status: 'sending', at, tries: 1, to: 0, by: 'automatic' }); }
    catch (e) {
      if (e.code !== 11000) throw e;
      const r = await col.updateOne({ _id: key, status: 'failed', tries: { $lt: MAX_TRIES }, at: { $lt: new Date(at.getTime() - RETRY_MS) } }, { $set: { status: 'sending', at }, $inc: { tries: 1 } });
      if (!r.modifiedCount) return 'done';                         // sent, being sent, or waiting for the next try. A crash in mid-send stays "sending": better one missed email than two
    }
    try {
      const m = await build('month'); if (!m.data.hasData) throw err(409, 'No data for ' + p.label + ' yet');
      const r = await send({ to, subject: m.subject, html: m.html, text: m.text }, env);
      await col.updateOne({ _id: key }, { $set: { status: 'sent', at: now(), to: to.length - r.rejected.length }, $unset: { error: '' } }); return 'sent';
    } catch (e) { await col.updateOne({ _id: key, status: 'sending' }, { $set: { status: 'failed', at: now(), error: String(e.message).slice(0, 300) } }); return 'failed'; }
  }
  function start() { const run = () => tick().catch((e) => console.error(new Date().toISOString(), 'monthly report:', e.message)); setTimeout(run, 90_000).unref(); setInterval(run, 10 * 60e3).unref(); }

  /* ---------- HTTP ---------- */
  const reply = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
  async function body(req) {
    if (!(req.headers['content-type'] || '').includes('application/json')) throw err(415, 'Bad request');
    const ch = []; let n = 0; for await (const c of req) { n += c.length; if (n > 20_000) throw err(413, 'Request too large'); ch.push(c); }
    try { const j = JSON.parse(Buffer.concat(ch).toString() || '{}'); if (j && typeof j === 'object') return j; } catch { /* below */ } throw err(400, 'Bad request');
  }
  const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } };
  const kindOf = (v) => (v === '30' ? '30' : 'month');
  function nextSend() { const t = ist(now()), [y, m] = t.day.split('-').map(Number); return nice(iso(new Date(Date.UTC(y, t.dom === 1 && t.hour < SEND_HOUR ? m - 1 : m, 1)))); }
  async function status() {
    const rows = await (await logs()).find({ siteId }).sort({ at: -1 }).limit(10).toArray();
    return { canEdit: true, mailReady: mailReady(env), from: mailConfig(env).from, next: nextSend(), month: periodOf('month', now()).label, recipients: await recipients(), recent: rows.map((r) => ({ at: r.at, what: r.what, kind: r.kind, status: r.status, to: r.to, by: r.by, error: r.error })) };
  }

  async function handle(req, res, u) {
    const p = u.pathname.replace(/\/+$/, ''), m = req.method; if (!/^\/api\/ask-report(\/|$)/.test(p)) return false;
    try {
      const who = identity(req), can = who.signedIn && (who.role === 'admin' || who.role === 'editor');
      if (p === '/api/ask-report' && m === 'GET') return reply(res, 200, can ? await status() : { canEdit: false, signedIn: who.signedIn });
      if (!can) throw err(403, who.signedIn ? 'Only administrators and editors can do this.' : 'Open the dashboard through its normal address and sign in first.');
      if (m !== 'GET' && !sameOrigin(req)) throw err(403, 'Request blocked (it did not come from the dashboard page).');
      if (p === '/api/ask-report/preview' && m === 'GET') { const x = await build(kindOf(u.searchParams.get('period'))); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(x.html); return true; }
      if (p === '/api/ask-report/recipients' && ['POST', 'PATCH', 'DELETE'].includes(m)) {
        const j = await body(req), col = await people();
        if (m === 'POST') {
          const add = parseEmails(j.emails, MAX_RECIPIENTS), have = new Set((await recipients()).map((r) => r.email)), fresh = add.filter((e) => !have.has(e));
          if (have.size + fresh.length > MAX_RECIPIENTS) throw err(400, 'The list can hold at most ' + MAX_RECIPIENTS + ' addresses.');
          for (const email of fresh) await col.updateOne({ _id: id(email) }, { $setOnInsert: { siteId, email, monthly: true, addedBy: who.id, addedAt: now() } }, { upsert: true });
        } else { const [email] = parseEmails([j.email], 1); if (m === 'DELETE') await col.deleteOne({ _id: id(email) }); else await col.updateOne({ _id: id(email) }, { $set: { monthly: !!j.monthly } }); }
        return reply(res, 200, await status());
      }
      if (p === '/api/ask-report/send' && m === 'POST') { const j = await body(req); return reply(res, 200, await deliver(kindOf(j.period), parseEmails(j.to, MAX_NOW), 'Report sent by hand', who.id, false)); }
      if (p === '/api/ask-report/test' && m === 'POST') {
        const to = (await recipients()).filter((r) => r.monthly).map((r) => r.email); if (!to.length) throw err(400, 'Tick "Monthly report" for at least one person first.');
        return reply(res, 200, await deliver('month', to, 'Test', who.id, true));
      }
      throw err(404, 'Not found');
    } catch (e) {
      if (e.status || e instanceof MailError) return reply(res, e.status, { error: e.message });
      console.error(new Date().toISOString(), 'email report error:', e.message); return reply(res, 500, { error: 'Something went wrong on the server. Please try again.' });
    }
  }
  return { handle, tick, start, build };
}
