import './env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cleanEntry, createMediumCost, googleByMonth, metaByMonth, monthsBetween } from '../src/mediumcost.js';
import { fetchMeta } from '../src/jobs/paid.js';

const row = (o) => ({ platform: 'meta', date: '2026-12-03', inr: 100, reach: 50, clicks: 5, messages: 2, conversions: 1, ...o });
test('months', () => { assert.deepEqual(monthsBetween('2026-11', '2027-02'), ['2026-11', '2026-12', '2027-01', '2027-02']); assert.deepEqual(monthsBetween('2026-12', '2026-12'), ['2026-12']); });
test('Meta: sums per month; an incomplete figure is null, not a part of the total', () => {
  const m = metaByMonth([row(), row({ inr: 50.5, clicks: 1 }), row({ date: '2026-11-30', messages: undefined }), row({ platform: 'google', inr: 999 })]);
  assert.deepEqual(m['2026-12'], { cost: 150.5, outreach: 100, messages: 4, clicks: 6, leads: 2 }); assert.deepEqual(Object.keys(metaByMonth([row(), row({ date: '2026-12-04' })], [], 10)), ['2026-12-03', '2026-12-04']); assert.equal(m['2026-11'].messages, null); assert.equal(m['2026-11'].cost, 100);
  assert.equal(metaByMonth([row()], ['AED'])['2026-12'].cost, null);
});
test('Google Ads: all regions and each one; a missing exchange rate leaves out only its own cost', () => {
  const g = (account, o) => row({ platform: 'google', account, impressions: 100, ...o }), G = 'Tritorc GCC · 843-499-6890', I = 'Tritorc India · 447-676-3100';
  const m = googleByMonth([g(G), g(G, { date: '2026-12-04', inr: 0.55 }), g(I, { inr: 40, clicks: 2 }), g(I, { date: '2026-11-30' }), row()]);
  assert.deepEqual(m['2026-12'], { all: { cost: 140.55, clicks: 12, shown: 300 }, regions: { GCC: { cost: 100.55, clicks: 10, shown: 200 }, India: { cost: 40, clicks: 2, shown: 100 } } }); assert.deepEqual(Object.keys(m['2026-11'].regions), ['India']);
  const x = googleByMonth([g(G, { inr: null }), g(G), g(I)])['2026-12']; assert.equal(x.all.cost, null); assert.equal(x.regions.GCC.cost, null); assert.equal(x.regions.GCC.clicks, 10); assert.equal(x.regions.India.cost, 100);
});
test('typed numbers', () => {
  assert.deepEqual(cleanEntry({ cost: '12,500.555', outreach: '', messages: '0', clicks: 7 }), { cost: 12500.56, outreach: null, messages: 0, clicks: 7 });
  for (const b of [{ cost: 'abc' }, { cost: -1 }, { clicks: '1.5' }, { messages: Infinity }]) assert.throws(() => cleanEntry(b));
});
test('chat counts are read from Meta', async () => {
  const f = async () => ({ ok: true, status: 200, json: async () => DATA, text: async () => JSON.stringify(DATA) }), DATA = ({ data: [{ campaign_id: '1', date_start: '2026-12-01', spend: '10', reach: '5', inline_link_clicks: '2', actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '4' }] }, { campaign_id: '2', date_start: '2026-12-01', spend: '1' }] });
  const r = await fetchMeta({ accounts: ['1'], ver: 'v1', token: 'x' }, 'a', 'b', f); assert.deepEqual(r.map((x) => x.messages), [4, 0]);
});
test('page data: who may see and change it, and what is saved', async (t) => {
  const store = [], none = { find: () => ({ toArray: async () => [] }) }, col = { find: (f) => ({ toArray: async () => store.filter((d) => d.month >= f.month.$gte && d.month <= f.month.$lte) }), updateOne: async (f, u) => { let d = store.find((x) => x._id === f._id); if (!d) store.push(d = { ...f }); Object.assign(d, u.$set); } };
  let paid = async () => ({ rows: [row()], fxMissing: [] });
  const c = createMediumCost({ getDb: async () => ({ collection: (n) => (n === 'medium_prices' ? none : col) }), identity: (q) => ({ id: 'sam', role: q.headers.role || '', signedIn: !!q.headers.role }), now: () => new Date('2026-12-24T06:00:00Z'), paid: (...a) => paid(...a), brevo: { ready: false } });
  const s = http.createServer(async (q, a) => { if (!await c.handle(q, a, new URL(q.url, 'http://x'))) { a.writeHead(404); a.end(); } }); await new Promise((k) => s.listen(0, '127.0.0.1', k)); t.after(() => s.close());
  const call = async (m, q, b, role = 'editor', h = {}) => { const r = await fetch('http://127.0.0.1:' + s.address().port + '/api/ask-cost' + q, { method: m, headers: { ...(role && { role }), 'Content-Type': 'application/json', ...h }, body: b && JSON.stringify(b) }); return { code: r.status, j: await r.json() }; };
  assert.equal((await call('GET', '', null, '')).code, 403); assert.equal((await call('PUT', '', { month: '2026-12', whatsapp: { cost: 1 } }, 'viewer')).code, 403);
  let r = await call('GET', '', null, 'viewer'); assert.equal(r.j.canEdit, false); assert.equal(r.j.months.length, 1); assert.equal(r.j.months[0].email, null); assert.equal(r.j.months[0].meta.cost, 100);
  assert.equal((await call('PUT', '', { month: '2026-12', email: { cost: '1000', messages: '4000' }, whatsapp: { cost: 'x' } })).code, 400); assert.equal(store.length, 0);
  assert.equal((await call('PUT', '', { month: '2027-01', email: { cost: 1 } })).code, 400); assert.equal((await call('PUT', '', { month: '2026-12', email: { cost: 1 } }, 'admin', { origin: 'https://evil.example' })).code, 403);
  assert.equal((await call('PUT', '', { month: '2026-12', email: { cost: '1000', messages: '4000' } })).code, 200);
  r = await call('GET', '?from=2026-10&to=2026-12'); assert.deepEqual(r.j.months.map((m) => !!m.email), [false, false, true]); assert.deepEqual([r.j.months[2].email.cost, r.j.months[2].email.messages, r.j.months[2].email.clicks], [1000, 4000, null]);
  assert.equal((await call('GET', '?from=2020-01&to=2026-12')).code, 400); assert.equal(r.j.metaDays, undefined);
  r = await call('GET', '?from=2026-10&to=2026-12&days=1'); assert.equal(r.j.today, '2026-12-24'); assert.deepEqual(Object.keys(r.j.metaDays), ['2026-12-03']); assert.equal(r.j.metaDays['2026-12-03'].cost, 100); assert.equal(r.j.metaRead, true);
  assert.equal((await call('GET', '?from=2026-08&to=2026-12&days=1')).code, 400);
  paid = async () => ({ rows: [row(), row({ platform: 'google', account: 'Tritorc APAC · 535-950-9268' })], fxMissing: ['AED'], skipped: [row({ platform: 'google', account: 'Tritorc GCC · 843-499-6890', currency: 'AED', inr: null })] });
  r = await call('GET', '?days=1'); assert.deepEqual(r.j.regions, ['APAC', 'GCC']); assert.equal(r.j.months[0].meta.cost, 100); assert.equal(r.j.months[0].google.all.cost, null); assert.equal(r.j.googleDays['2026-12-03'].regions.APAC.cost, 100); assert.match(r.j.notes[0], /Google Ads.*AED/);
  paid = async () => { throw new Error('down'); }; r = await call('GET', ''); assert.equal(r.code, 200); assert.equal(r.j.months[0].meta, null); assert.match(r.j.notes[0], /Meta/); assert.equal(r.j.metaRead, false);
});
