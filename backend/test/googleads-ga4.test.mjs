import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGoogleGa4, fetchGoogleSheetThenGa4, runPaid } from '../src/jobs/paid.js';
import { cfg, ymd, addDays, dayDate } from '../src/config.js';

const APAC = 'Tritorc APAC · 535-950-9268', GCC = 'Tritorc GCC · 843-499-6890';
const ga = (day, cust, name, cid, camp, cost, clk = 1, imp = 10) => ({ dimensionValues: [day, cust, name, cid, camp, 'Search'].map((value) => ({ value })), metricValues: [cost, clk, imp].map((v) => ({ value: String(v) })) });
const stored = [
  { date: dayDate('2026-12-01'), account: APAC, currency: 'INR', cid: '11', campaign: 'A' },
  { date: dayDate('2026-12-01'), account: GCC, currency: 'AED', cid: '22', campaign: 'G' },
  { date: dayDate('2026-12-18'), account: APAC, currency: 'INR', cid: 'name:by-hand', campaign: 'By Hand' }
];
const post = (calls = []) => async (url, b) => {
  calls.push(b); const k = b.currencyCode === 'AED' ? 1 / 25 : 1;
  return { metadata: { currencyCode: b.currencyCode || 'INR' }, rows: [
    ga('20261219', '535-950-9268', 'x', '11', 'A', 100 * k, 2, 20), ga('20261219', '8434996890', 'x', '22', 'G', 250 * k, 3, 30),
    ga('20261218', '5359509268', 'x', '99', 'by hand', 50 * k), ga('20261219', '1112223333', 'New one', '33', 'N', 70 * k),
    ga('20261219', '(not set)', '(not set)', '(not set)', '(organic)', 0, 0, 0)] };
};

test('each account keeps its own label and currency; nothing is counted twice', async () => {
  const calls = [], r = await fetchGoogleGa4('1', '2026-12-18', '2026-12-28', stored, post(calls));
  assert.equal(calls.length, 2);
  assert.deepEqual(r.map((x) => [x.date, x.account, x.cid, x.currency, x.spend, x.clicks]).sort(), [
    ['2026-12-18', APAC, 'name:by-hand', 'INR', 50, 1], ['2026-12-19', APAC, '11', 'INR', 100, 2],
    ['2026-12-19', GCC, '22', 'AED', 10, 3], ['2026-12-19', 'New one · 111-222-3333', '33', 'INR', 70, 1]].sort());
  assert.ok(r.every((x) => x.type === 'SEARCH'));
  assert.ok(r.every((x) => !('conversions' in x)));
});
const sheet = (d) => async () => ({ values: [[d, '5359509268', 'Tritorc APAC', 'INR', '11', 'A', 'SEARCH', 5, 1, 9, 2]] });
const P = { google: { sheetId: 's' } }, ex = async () => stored;
test('a fresh sheet is used alone; an old one is filled from the next day; analytics starts inside the window', async () => {
  let calls = []; assert.equal((await fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, sheet('2026-12-28'), post(calls))).length, 1); assert.equal(calls.length, 0);
  calls = []; await fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, sheet('2026-12-10'), post(calls)); assert.equal(calls[0].dateRanges[0].startDate, '2026-12-11');
  calls = []; await fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, sheet('2026-11-12'), post(calls)); assert.equal(calls[0].dateRanges[0].startDate, '2026-11-24');
});
test('one source failing does not lose the other; both failing is an error', async () => {
  const bad = async () => { throw new Error('boom'); };
  assert.equal((await fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, sheet('2026-11-12'), bad)).length, 1);
  assert.equal((await fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, bad, post())).length, 4);
  await assert.rejects(fetchGoogleSheetThenGa4(P, '1', '2026-11-24', '2026-12-29', ex, bad, bad), /boom/);
});
test('the job never writes conversions for analytics rows, so stored ones stay', async () => {
  let ops = []; const col = { createIndex: async () => {}, bulkWrite: async (o) => { ops = o; }, find: () => ({ sort: () => ({ toArray: async () => stored }) }) };
  cfg.paid.google.sheetId = 's'; cfg.paid.meta.token = ''; cfg.paid.linkedin.token = ''; cfg.ga4Property = '1';
  const msg = await runPaid({ collection: () => col }, null, sheet(ymd(addDays(new Date(), -40))), post());
  assert.match(msg, /google 5 rows/); assert.equal(ops.filter((o) => 'conversions' in o.updateOne.update.$set).length, 1);
});
