import './env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { cfg } = await import('../src/config.js');
const { createClarityDaily } = await import('../src/claritydaily.js');
cfg.clarity = { token: 'test-token', minHours: 12, dailyCalls: 10 };

// just enough of MongoDB for the Clarity jobs
function fakeDb() {
  const data = {}, eq = (a, b) => (a instanceof Date && b instanceof Date ? +a === +b : a === b);
  const hit = (d, q) => Object.entries(q).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) && '$lt' in v ? d[k] < v.$lt : eq(d[k], v)));
  const collection = (n) => {
    const rows = (data[n] ||= []);
    const updateOne = async (q, u, o = {}) => { let d = rows.find((x) => hit(x, q)); if (!d && o.upsert) rows.push(d = { ...q }); if (d) { Object.assign(d, u.$set || {}); for (const [k, v] of Object.entries(u.$inc || {})) d[k] = (d[k] || 0) + v; } };
    return { updateOne, findOne: async (q) => rows.find((x) => hit(x, q)) || null, insertOne: async (d) => { rows.push(d); },
      find: (q) => { let r = rows.filter((x) => hit(x, q)); const c = { sort: (s) => { const [[k, v]] = Object.entries(s); r = [...r].sort((a, b) => (a[k] - b[k]) * v); return c; }, limit: (l) => { r = r.slice(0, l); return c; }, next: async () => r[0] || null, toArray: async () => r }; return c; },
      bulkWrite: async (ops) => { for (const { updateOne: x } of ops) await updateOne(x.filter, x.update, { upsert: x.upsert }); },
      deleteMany: async (q) => { for (let i = rows.length - 1; i >= 0; i--) if (hit(rows[i], q)) rows.splice(i, 1); } };
  };
  return { data, collection };
}
// 100 sessions a day, all on Mobile
function fakeClarity() {
  const api = { calls: 0, fail: 0 };
  api.fetch = async (url) => {
    api.calls++; if (api.fail > 0) { api.fail--; return { ok: false, status: 429 }; }
    const p = new URL(url).searchParams, s = 100 * +p.get('numOfDays'), dim = p.get('dimension1');
    const tag = dim === 'Device' ? { Device: 'Mobile' } : dim === 'Channel' ? { Channel: 'Direct' } : dim === 'URL' ? { Url: 'https://www.tritorc.com/a' } : {};
    return { ok: true, status: 200, json: async () => [{ metricName: 'Traffic', information: [{ ...tag, totalSessionCount: s, totalBotSessionCount: 0, distinctUserCount: s }] }, { metricName: 'RageClickCount', information: [{ ...tag, sessionsCount: s, sessionsWithMetricPercentage: 2, pagesViews: s, subTotal: s }] }] };
  };
  return api;
}
const setup = () => { const db = fakeDb(), api = fakeClarity(), clock = { t: new Date('2026-12-23T18:05:00Z') }; return { db, api, clock, job: createClarityDaily({ getDb: async () => db, fetch: api.fetch, now: () => clock.t }) }; };
const days = (db) => (db.data.clarity_snapshots || []).filter((s) => s.windowDays === 1).map((s) => s.date.toISOString().slice(0, 10)).sort();

test('first night stores three days with devices and stays inside the 10-call limit', async () => {
  const { db, api, job } = setup(); await job.tick();
  assert.deepEqual(days(db), ['2026-12-21', '2026-12-22', '2026-12-23']);
  assert.ok(db.data.clarity_snapshots.filter((s) => s.windowDays === 1).every((s) => s.sessions === 100 && s.deviceBehaviour.length === 1));
  assert.equal(api.calls, 9); assert.equal(db.data.clarity_pages.length, 1);
});
test('runs once a day, adds one day each night and keeps the older ones', async () => {
  const { db, api, clock, job } = setup(); await job.tick();
  clock.t = new Date('2026-12-23T22:00:00Z'); assert.equal(await job.tick(), null);
  clock.t = new Date('2026-12-24T10:00:00Z'); assert.equal(await job.tick(), null);
  clock.t = new Date('2026-12-24T18:05:00Z'); await job.tick();
  assert.equal(api.calls, 14); assert.deepEqual(days(db), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
});
test('a missed night is filled in the next night', async () => {
  const { db, clock, job } = setup(); await job.tick();
  clock.t = new Date('2026-12-25T18:05:00Z'); await job.tick();
  assert.deepEqual(days(db), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
});
test('a failed night is logged and retried an hour later, not every tick', async () => {
  const { db, api, clock, job } = setup(); api.fail = 2; await job.tick();
  assert.equal(days(db).length, 0); assert.equal(db.data.sync_log.filter((x) => x.status === 'error').length, 2);
  clock.t = new Date('2026-12-23T18:15:00Z'); assert.equal(await job.tick(), null);
  clock.t = new Date('2026-12-23T19:06:00Z'); await job.tick();
  assert.ok(days(db).includes('2026-12-23')); assert.ok(api.calls <= 10);
});
test('does nothing without a token', async () => {
  const { api, job } = setup(), keep = cfg.clarity.token; cfg.clarity.token = ''; assert.equal(await job.tick(), null); cfg.clarity.token = keep; assert.equal(api.calls, 0);
});
