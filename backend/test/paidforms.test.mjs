import test from 'node:test';
import assert from 'node:assert/strict';
import { countForms, createPaidForms, istDay } from '../src/paidforms.js';

const lead = (id, o = {}) => ({ id, received_at: '2026-12-10T10:00:00.000Z', name: 'Secret Name', email: 'secret@x.com', phone: '+9715550000', company: 'SecretCo', message: 'secret text', country: 'India', campaign_id: null, has_gclid: false, landing_path: '/gcc/en/tool', status: 'new', first_reply_at: null, is_test: false, ...o });
const db = (camps = []) => async () => ({ collection: () => ({ aggregate: () => ({ toArray: async () => camps.map(([c, p]) => ({ _id: { c, p } })) }) }) });
const site = (all, o = {}) => { const calls = []; return { calls, f: async (u, q) => { calls.push([u, q]); if (o.fail && o.fail()) return { ok: false, status: o.fail(), json: async () => ({}) }; const p = new URL(u).searchParams, c = +p.get('cursor'), n = o.size || +p.get('limit'); return { ok: true, status: 200, json: async () => ({ leads: all.slice(c, c + n), next_cursor: c + n < all.length ? c + n : null, total: all.length }) }; } }; };

test('days are Indian days', () => { assert.equal(istDay('2026-12-10T18:29:00Z'), '2026-12-10'); assert.equal(istDay('2026-12-10T18:30:00Z'), '2026-12-11'); assert.equal(istDay('x'), ''); });
test('source: known campaign first, then the Google click tag, otherwise unknown', () => {
  const m = new Map([['11', 'meta'], ['22', 'google']]), p = (o) => countForms([lead(1, o)], m).rows[0].platform;
  assert.equal(p({ campaign_id: '11' }), 'meta'); assert.equal(p({ campaign_id: '22' }), 'google'); assert.equal(p({ has_gclid: true, campaign_id: '99' }), 'google');
  assert.equal(p({ campaign_id: '99' }), 'unknown'); assert.equal(p({ referrer: 'https://www.google.com/' }), 'unknown');
});
test('tests, spam and repeats are not counted; equal ones are added up; reply minutes kept', () => {
  const r = countForms([lead(1), lead(1), lead(2), lead(3, { is_test: true }), lead(4, { status: 'spam' }), lead(5, { status: 'contacted', first_reply_at: '2026-12-10T10:45:00Z' }), lead(6, { status: 'contacted', first_reply_at: '2026-12-09T10:45:00Z' })]);
  assert.equal(r.tests, 1); assert.deepEqual(r.rows.map((x) => [x.status, x.n, x.replies]), [['new', 2, []], ['contacted', 2, [45]]]);
});
test('no personal details leave the server, all pages are read, and the answer is kept 10 minutes', async () => {
  let t = Date.parse('2026-12-28T06:00:00Z'); const s = site([1, 2, 3, 4, 5].map((i) => lead(i)), { size: 2 }), api = createPaidForms({ key: 'k', getDb: db(), siteId: 's', fetchImpl: s.f, now: () => t });
  const [a] = await Promise.all([api.get(), api.get()]);
  assert.equal(a.rows[0].n, 5); assert.equal(s.calls.length, 3); assert.equal(s.calls[0][1].headers.Authorization, 'Bearer k'); assert.doesNotMatch(JSON.stringify(a), /secret|555/i);
  await api.get(); assert.equal(s.calls.length, 3); t += 11 * 60e3; await api.get(); assert.equal(s.calls.length, 6);
});
test('no key, a refused key, and the last good numbers when the website is down', async () => {
  assert.deepEqual(await createPaidForms({ key: '', getDb: db() }).get(), { ready: false, reason: 'no key' });
  let t = Date.parse('2026-12-28T06:00:00Z'), code = 401; const s = site([lead(1)], { fail: () => code }), api = createPaidForms({ key: 'k', getDb: db(), fetchImpl: s.f, now: () => t });
  assert.match((await api.get()).reason, /did not accept/); await api.get(); assert.equal(s.calls.length, 1, 'waits a minute before trying again');
  t += 61e3; code = 0; assert.equal((await api.get()).ready, true);
  t += 11 * 60e3; code = 500; const last = await api.get(); assert.equal(last.rows.length, 1); assert.match(last.stale, /500/);
});
