// Tests for the emailed SEO report. No real mailbox and no database: Outlook is a small local SMTP server, MongoDB an in-memory fake.
import './env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SMTPServer } from 'smtp-server';
import { buildState } from '../src/state.js';
import { createAsk } from '../src/ask.js';
import { createEmailReport, periodOf, reportData, reportHtml, parseEmails } from '../src/emailreport.js';
import { cleanSchedule, datesOf, dueSlot, nextSlot, slotText } from '../src/schedule.js';
import { explain, sendMail, mailConfig } from '../src/mailer.js';
import { fakeDb, fixture } from './fixture.mjs';

const S = await buildState(fakeDb(fixture())), NOW = new Date('2026-12-21T10:00:00Z');
const ask = createAsk({ getState: async () => S, dataDir: 'unused-test-dir', env: { ASK_PROXY_SECRET: 'sekret' }, now: () => NOW });
const ENV = { SMTP_USER: 'reports@example.com', SMTP_PASS: 'test-only' };

function memDb() {
  const store = {}, hit = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? '$lt' in v && d[k] < v.$lt : d[k] === v));
  return { store, collection: (n) => { const c = store[n] ||= []; return {
    find: (f) => { let r = c.filter((d) => hit(d, f)); const o = { sort: (s) => { const [k, dir] = Object.entries(s)[0]; r.sort((a, b) => (a[k] - b[k]) * dir); return o; }, limit: (x) => { r = r.slice(0, x); return o; }, toArray: async () => r }; return o; },
    insertOne: async (d) => { if (d._id && c.some((x) => x._id === d._id)) throw Object.assign(new Error('dup'), { code: 11000 }); c.push({ ...d }); },
    updateOne: async (f, u, o = {}) => { let d = c.find((x) => hit(x, f)); if (!d) { if (!o.upsert) return { modifiedCount: 0 }; c.push({ ...f, ...u.$setOnInsert, ...u.$set }); return { modifiedCount: 0 }; } Object.assign(d, u.$set); for (const [k, v] of Object.entries(u.$inc || {})) d[k] += v; for (const k of Object.keys(u.$unset || {})) delete d[k]; return { modifiedCount: 1 }; },
    deleteOne: async (f) => { const i = c.findIndex((x) => hit(x, f)); if (i >= 0) c.splice(i, 1); } }; } };
}
function mk({ at = NOW, env = ENV, fail } = {}) {
  const db = memDb(), sent = [], clock = { at, fail };
  const r = createEmailReport({ getDb: async () => db, getState: async () => S, runTool: ask.runTool, identity: ask.identity, env, now: () => clock.at, send: async (m) => { await new Promise((k) => setTimeout(k, 5)); if (clock.fail) throw new Error('smtp down'); sent.push(m); return { rejected: [] }; } });
  return { r, db, sent, clock };
}
async function serve(t, r) {
  const s = http.createServer(async (q, a) => { if (!await r.handle(q, a, new URL(q.url, 'http://x'))) { a.writeHead(404); a.end(); } }); await new Promise((k) => s.listen(0, '127.0.0.1', k)); t.after(() => s.close());
  const base = 'http://127.0.0.1:' + s.address().port;
  return async (method, path, body, role = 'editor', extra = {}) => { const x = await fetch(base + '/api/ask-report' + path, { method, body: body && JSON.stringify(body), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(role ? { 'x-tritorc-user': 'sam', 'x-tritorc-role': role, 'x-tritorc-proxy': 'sekret' } : {}), ...extra } }); const text = await x.text(); let j = null; try { j = JSON.parse(text); } catch { /* html */ } return { code: x.status, j, text }; };
}

test('periods: last month, year change, India time, 30 days', () => {
  const m = periodOf('month', NOW); assert.deepEqual([m.from, m.to, m.prev.from, m.prev.to, m.label], ['2026-11-01', '2026-11-30', '2026-10-01', '2026-10-31', 'November 2026']);
  assert.equal(periodOf('month', new Date('2027-01-01T05:00:00Z')).from, '2026-12-01');
  assert.equal(periodOf('month', new Date('2026-12-31T19:00:00Z')).from, '2026-12-01');       // already 1 January in India
  assert.equal(periodOf('month', new Date('2027-03-01T05:00:00Z')).to, '2027-02-28');
  const d = periodOf('30', NOW); assert.deepEqual([d.from, d.to, d.prev.from, d.prev.to], ['2026-11-21', '2026-12-20', '2026-10-22', '2026-11-20']);
});
test('figures, direction of change and escaping', async () => {
  const d = await reportData(S, ask.runTool, periodOf('30', NOW)), k = Object.fromEntries(d.kpis.map((x) => [x.label, x]));
  assert.equal(k['Website visits (sessions)'].value, '9,000'); assert.deepEqual(k['Website visits (sessions)'].change, { good: true, text: '▲ 100%' });
  assert.deepEqual(k['Average Google position'].change, { good: true, text: '3 places better' }); assert.equal(k['WhatsApp clicks'], undefined);
  assert.ok(d.queries.every((x) => !/tritorc/i.test(x.query))); assert.equal(d.issues.critical, 1);
  d.queries[0].query = '<img src=x onerror=alert(1)>'; const h = reportHtml(d, 'https://seodashboard.tritorc.com'); assert.ok(!h.includes('<img') && h.includes('&lt;img')); assert.ok(!/undefined|NaN|\[object/.test(h));
});
test('fuller report: sections, plain summary, and a missing source only drops its own section', async () => {
  const d = await reportData(S, ask.runTool, periodOf('30', NOW)), h = reportHtml(d, 'https://seodashboard.tritorc.com');
  assert.match(d.summary[0], /9,000 visits, up 100% on the 30 days before/); assert.equal(d.weeks.length, 5); assert.ok(d.weeks.every((w) => Math.round(w.perDay) === 300));
  assert.deepEqual(d.losers.map((x) => x.path), ['/products/hydraulic-torque-wrench']); assert.ok(d.actions.some((a) => /Broken internal link/.test(a.title)) && /certificate/.test(d.actions[0].title));
  for (const t of ['Summary', 'Visits week by week', 'Search terms close to page one', 'Pages that lost clicks', 'How visitors behaved', 'Website health', 'What to do next']) assert.ok(h.includes(t), t);
  assert.match(d.health[0].text, /^needs improvement: main content appears in 3 s \(good is 2.5 s or less\)$/);
  const small = await reportData(S, async (n, a, s) => (n === 'pages' ? { rows: [{ path: '/', clicks: 1071, clicks_prev: 1093 }] } : n === 'core_web_vitals' ? { page_counts_by_status: {}, site_wide_field_data: { status: 'needs_improvement', lcp_seconds: 2.2, inp_ms: 260, cls: 0.05 } } : ask.runTool(n, a, s)), periodOf('30', NOW));
  assert.equal(small.losers.length, 0); assert.equal(small.health[0].text, 'needs improvement: reacts to a tap in 260 ms (good is 200 ms or less)');
  assert.ok(!h.includes('Paid advertising')); assert.ok(!/undefined|NaN|\[object|null/.test(h)); assert.ok(h.length < 100_000);   // Gmail cuts mails off at about 102 KB
  const paid = { rows: [{ group: 'google', currency: 'INR', spend: 125000.5, clicks: 900, cpc: 138.89, conversions: 12 }] };
  const h2 = reportHtml(await reportData(S, async (n, a, s) => (n === 'paid_summary' ? paid : ask.runTool(n, a, s)), periodOf('30', NOW)), 'x'); assert.ok(h2.includes('Paid advertising') && h2.includes('INR 1,25,000.5'));
  const bare = await reportData(S, async (n, a, s) => { if (n !== 'site_overview') throw new Error('down'); return ask.runTool(n, a, s); }, periodOf('30', NOW)); assert.ok(bare.hasData); assert.ok(!/undefined|NaN|null/.test(reportHtml(bare, 'x')));
  assert.equal((await reportData(S, ask.runTool, periodOf('month', new Date('2027-02-01T05:00:00Z')))).clarity, null);          // old Clarity data is not passed off as current
});
test('says so when the period is not complete', async () => { const d = await reportData(S, ask.runTool, periodOf('month', NOW)); assert.ok(d.notes.some((x) => /Data starts on/.test(x))); });
test('address checks', () => {
  assert.deepEqual(parseEmails('A@x.com, b@y.com;a@x.com', 10), ['a@x.com', 'b@y.com']);
  for (const bad of ['', 'nope', 'a@b', 'a@x.com\r\nBcc:z', 'a<b>@x.com']) assert.throws(() => parseEmails(bad, 10));
});
test('monthly send: only when due, once, even with two servers', async () => {
  const x = mk({ at: new Date('2027-01-01T04:00:00Z') }); x.db.collection('report_recipients').insertOne({ _id: '1', siteId: 'tritorc', email: 'a@x.com', monthly: true, addedAt: 1 }); await x.db.collection('report_recipients').insertOne({ _id: '2', siteId: 'tritorc', email: 'off@x.com', monthly: false, addedAt: 2 });
  assert.equal(await x.r.tick(), 'not due'); x.clock.at = new Date('2027-01-01T04:31:00Z');
  assert.deepEqual((await Promise.all([x.r.tick(), x.r.tick()])).sort(), ['done', 'sent']); assert.equal(await x.r.tick(), 'done');
  assert.equal(x.sent.length, 1); assert.deepEqual(x.sent[0].to, ['a@x.com']); assert.match(x.sent[0].subject, /December 2026/);
  x.clock.at = new Date('2027-01-04T05:00:00Z'); assert.equal(await x.r.tick(), 'not due');
});
test('monthly send: a failure is retried hourly, at most 6 times; nobody listed sends nothing', async () => {
  const x = mk({ at: new Date('2027-01-01T05:00:00Z'), fail: true }); assert.equal(await x.r.tick(), 'nobody');
  await x.db.collection('report_recipients').insertOne({ _id: '1', siteId: 'tritorc', email: 'a@x.com', monthly: true, addedAt: 1 });
  assert.equal(await x.r.tick(), 'failed'); assert.equal(await x.r.tick(), 'done');
  const step = () => { x.clock.at = new Date(x.clock.at.getTime() + 61 * 60e3); return x.r.tick(); };
  for (let i = 0; i < 5; i++) assert.equal(await step(), 'failed'); assert.equal(await step(), 'done');
  const y = mk({ at: new Date('2027-01-01T05:00:00Z'), fail: true }); await y.db.collection('report_recipients').insertOne({ _id: '1', siteId: 'tritorc', email: 'a@x.com', monthly: true, addedAt: 1 });
  await y.r.tick(); y.clock.fail = false; y.clock.at = new Date('2027-01-01T06:30:00Z'); assert.equal(await y.r.tick(), 'sent');
});
test('only signed-in administrators and editors', async (t) => {
  const x = mk(), c = await serve(t, x.r);
  for (const role of [null, 'viewer']) { const g = await c('GET', '', null, role); assert.equal(g.j.canEdit, false); assert.equal(g.j.recipients, undefined);
    for (const [m, p, b] of [['POST', '/send', { to: 'a@x.com' }], ['POST', '/test', {}], ['POST', '/recipients', { emails: 'a@x.com' }], ['GET', '/preview', null]]) assert.equal((await c(m, p, b, role)).code, 403); }
  assert.equal((await c('GET', '', null, 'admin', { 'x-tritorc-proxy': 'guess' })).j.canEdit, false);
  assert.equal((await c('POST', '/send', { to: 'a@x.com' }, 'admin', { origin: 'https://evil.example' })).code, 403); assert.equal(x.sent.length, 0);
});
test('add, untick, remove, send, test, preview', async (t) => {
  const x = mk(), c = await serve(t, x.r);
  let r = await c('POST', '/recipients', { emails: 'A@x.com, b@x.com' }); assert.equal(r.code, 200); assert.equal(r.j.recipients.length, 2); assert.equal((await c('POST', '/recipients', { emails: 'a@x.com' })).j.recipients.length, 2);
  assert.equal((await c('POST', '/recipients', { emails: Array.from({ length: 19 }, (_, i) => 'p' + i + '@x.com') })).code, 400);
  assert.equal((await c('PATCH', '/recipients', { email: 'b@x.com', monthly: false })).j.recipients.find((z) => z.email === 'b@x.com').monthly, false);
  assert.equal((await c('POST', '/test', {})).j.sent, 1); assert.deepEqual(x.sent[0].to, ['a@x.com']); assert.match(x.sent[0].subject, /^\[Test\]/);
  assert.equal((await c('POST', '/send', { to: ['z@x.com'], period: '30' })).j.sent, 1); assert.equal((await c('POST', '/send', { to: Array.from({ length: 11 }, (_, i) => i + '@x.com') })).code, 400);
  assert.equal((await c('DELETE', '/recipients', { email: 'a@x.com' })).j.recipients.length, 1);
  const p = await c('GET', '/preview?period=month'); assert.equal(p.code, 200); assert.match(p.text, /November 2026/);
  r = await c('GET', ''); assert.equal(r.j.recent.length, 2); assert.equal(r.j.next, 'Friday 1 January 2027 at 10 am'); assert.equal(r.j.nextCovers, 'December 2026'); assert.ok(!r.text.includes('test-only'));
});
test('real SMTP conversation: right sender and content; wrong password explained', async (t) => {
  const got = []; const s = new SMTPServer({ authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], onAuth: (a, _s, cb) => (a.password === 'test-only' ? cb(null, { user: a.username }) : cb(new Error('5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox'))),
    onData: (st, ses, cb) => { let b = ''; st.on('data', (z) => (b += z)); st.on('end', () => { got.push({ b, env: ses.envelope }); cb(); }); } });
  s.on('error', () => {}); await new Promise((k) => s.listen(0, '127.0.0.1', k)); t.after(() => new Promise((k) => s.close(k)));
  const env = { ...ENV, SMTP_HOST: '127.0.0.1', SMTP_PORT: s.server.address().port };
  const r = await sendMail({ to: ['a@x.com', 'b@x.com'], subject: 'Hi', html: '<b>x</b>', text: 'x' }, env); assert.equal(r.rejected.length, 0);
  assert.equal(got[0].env.mailFrom.address, 'reports@example.com'); assert.equal(got[0].env.rcptTo.length, 2); assert.match(got[0].b, /From: TRITORC SEO Dashboard <reports@example\.com>/);
  await assert.rejects(sendMail({ to: ['a@x.com'], subject: 'Hi', html: 'x' }, { ...env, SMTP_PASS: 'wrong-one' }), (e) => /Authenticated SMTP/.test(e.message) && !e.message.includes('wrong-one'));
  await assert.rejects(sendMail({ to: ['a@x.com'], subject: 'x', html: 'x' }, {}), /not set up/);
});
test('defaults to Outlook over STARTTLS', () => { const c = mailConfig(ENV); assert.deepEqual([c.host, c.port, c.from], ['smtp.office365.com', 587, 'reports@example.com']); assert.match(explain({ code: 'EAUTH' }, c), /did not accept the sign-in/); });

/* ---------- the schedule ---------- */
const T = (s) => new Date(s + '+05:30'), sch = (o) => cleanSchedule({ on: true, freq: 'weekly', weekday: 1, time: '08:00', range: 'week', ...o }, T('2026-12-24T12:00:00'));
test('schedule: next and due times, in India time', () => {
  const nx = (o, at) => slotText(nextSlot(sch(o), T(at)));
  assert.equal(nx({}, '2026-12-24T12:00:00'), 'Monday 28 December 2026 at 8 am'); assert.equal(nx({}, '2026-12-28T08:00:00'), 'Monday 4 January 2027 at 8 am');
  assert.equal(nx({ freq: 'daily', time: '00:15' }, '2026-12-31T23:59:00'), 'Friday 1 January 2027 at 12:15 am');
  assert.equal(nx({ freq: 'monthly', dom: 31, time: '18:30' }, '2027-02-01T10:00:00'), 'Sunday 28 February 2027 at 6:30 pm');
  assert.equal(nx({ freq: 'monthly', dom: 1 }, '2026-12-24T12:00:00'), 'Friday 1 January 2027 at 8 am');
  assert.equal(nextSlot(sch({ freq: 'once', date: '2026-12-26' }), T('2026-12-27T00:00:00')), null); assert.equal(nextSlot(sch({ on: false }), NOW), null);
  const due = (o, at, saved = 0) => { const x = dueSlot(sch(o), T(at), saved); return x == null ? null : slotText(x); };
  assert.equal(due({}, '2026-12-28T07:59:00'), null); assert.equal(due({}, '2026-12-28T08:00:00'), 'Monday 28 December 2026 at 8 am');
  assert.equal(due({}, '2026-12-29T20:00:00'), 'Monday 28 December 2026 at 8 am'); assert.equal(due({}, '2026-12-30T08:00:00'), null);        // catches up for two days, not longer
  assert.equal(due({ freq: 'daily', time: '09:00' }, '2026-12-25T21:30:00'), null);
  assert.equal(due({}, '2026-12-28T10:00:00', T('2026-12-28T09:00:00')), null);                                                            // saving a schedule never sends at once
});
test('schedule: dates covered', () => {
  const d = (k, at) => { const x = datesOf(k, T(at)); return [x.from, x.to, x.prevFrom, x.prevTo]; };
  assert.deepEqual(d('week', '2026-12-28T08:00:00'), ['2026-12-21', '2026-12-27', '2026-12-14', '2026-12-20']); assert.deepEqual(d('week', '2026-12-27T08:00:00'), ['2026-12-14', '2026-12-20', '2026-12-07', '2026-12-13']);
  assert.deepEqual(d('7', '2027-01-01T00:10:00'), ['2026-12-25', '2026-12-31', '2026-12-18', '2026-12-24']); assert.deepEqual(d('month', '2027-01-01T00:10:00'), ['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30']);
  const p = periodOf('custom', NOW, '2026-12-01', '2026-12-10'); assert.deepEqual([p.prev.from, p.prev.to, p.versus], ['2026-11-21', '2026-11-30', 'the 10 days before']);
});
test('schedule: wrong input gets a clear answer', () => {
  for (const [o, m] of [[{ freq: 'hourly' }, /how often/], [{ time: '25:00' }, /time/], [{ weekday: 9 }, /day of the week/], [{ freq: 'monthly', dom: 0 }, /day of the month/], [{ range: 'all' }, /which dates/], [{ range: 'custom', from: '2026-12-01', to: '2026-12-02' }, /Once/], [{ freq: 'once', date: '2026-12-24', time: '11:00' }, /already passed/], [{ freq: 'once', date: '2026-02-30' }, /Choose the date/],
    [{ freq: 'once', date: '2026-12-28', range: 'custom', from: '2026-12-10', to: '2026-12-01' }, /before/], [{ freq: 'once', date: '2026-12-28', range: 'custom', from: '2026-12-10', to: '2026-12-28' }, /27 December 2026 at the latest/]]) assert.throws(() => sch(o), m, JSON.stringify(o));
});
test('schedule: saved over HTTP, sent on the chosen day for the chosen dates, once', async (t) => {
  const x = mk({ at: T('2026-12-24T12:00:00') }), c = await serve(t, x.r); await c('POST', '/recipients', { emails: 'a@x.com' });
  assert.equal((await c('PUT', '/schedule', {}, 'viewer')).code, 403); assert.equal((await c('PUT', '/schedule', { freq: 'daily', time: 'x' })).code, 400);
  let r = await c('PUT', '/schedule', { on: true, freq: 'once', date: '2026-12-26', time: '15:00', range: 'custom', from: '2026-12-01', to: '2026-12-15' });
  assert.equal(r.code, 200); assert.equal(r.j.next, 'Saturday 26 December 2026 at 3 pm'); assert.equal(r.j.nextCovers, '1 Dec 2026 to 15 Dec 2026');
  assert.equal(await x.r.tick(), 'not due'); x.clock.at = T('2026-12-26T15:00:30'); assert.deepEqual((await Promise.all([x.r.tick(), x.r.tick()])).sort(), ['done', 'sent']);
  assert.match(x.sent[0].subject, /1 Dec 2026 to 15 Dec 2026/); x.clock.at = T('2027-01-01T10:05:00'); assert.equal(await x.r.tick(), 'not due');     // the old monthly send no longer applies
  r = await c('PUT', '/schedule', { on: false, freq: 'daily', time: '09:00', range: '7' }); assert.equal(r.j.next, null); x.clock.at = T('2027-01-02T09:01:00'); assert.equal(await x.r.tick(), 'not due');
  assert.equal((await c('POST', '/send', { to: ['b@x.com'], period: 'custom', dates: { from: '2026-12-02', to: '2026-12-08' } })).code, 200); assert.match(x.sent[1].subject, /2 Dec 2026 to 8 Dec 2026/); assert.deepEqual(x.sent[1].to, ['b@x.com']);
  assert.equal((await c('POST', '/send', { to: ['b@x.com'], period: 'custom', dates: {} })).code, 400); assert.equal((await c('GET', '/preview?period=schedule')).code, 200);
});
