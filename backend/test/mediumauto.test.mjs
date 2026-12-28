import './env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import http from 'node:http';
import { createBrevo, istMonth, getV4 } from '../src/brevo.js';
import { cleanPrice, createMediumCost, priceCost, priceFor } from '../src/mediumcost.js';

const NOW = new Date('2026-12-28T06:00:00Z');
function memDb() {
  const all = {}, hit = (d, f) => Object.entries(f).every(([k, v]) => (v && typeof v === 'object' ? (!v.$gte || d[k] >= v.$gte) && (!v.$lte || d[k] <= v.$lte) && (!v.$in || v.$in.includes(d[k])) : d[k] === v));
  return { all, collection: (n) => { const c = (all[n] ||= []); return { find: (f) => ({ toArray: async () => c.filter((d) => hit(d, f)) }), updateOne: async (f, u) => { let d = c.find((x) => x._id === f._id); if (!d) c.push(d = { ...f }); Object.assign(d, u.$set); } }; } };
}
const camp = (id, sentDate, s) => ({ id, sentDate, statistics: s ? { globalStats: s } : {} });
function fakeBrevo(list, detail = {}, fail, others = []) {
  const calls = [], extra = [];
  return { calls, extra, f: async (url, o) => {
    const u = new URL(url), id = /emailCampaigns\/(\d+)/.exec(u.pathname), st = u.searchParams.get('status');
    if (!id && st !== 'sent') { extra.push(u); assert.equal(st, null, 'Brevo refuses "rejected" as a filter'); assert.equal(u.searchParams.get('startDate'), null, 'with dates it lists sent campaigns only'); const o = +u.searchParams.get('offset'); return { ok: true, status: 200, headers: new Headers(), json: async () => ({ campaigns: others.slice(o, o + 100).map(({ statistics, ...c }) => c) }) }; }
    calls.push(u); assert.equal(o.method, undefined); assert.equal(o.headers['api-key'], 'k');
    const ans = (status, j, h = {}) => ({ ok: status < 300, status, headers: new Headers(h), json: async () => j }), x = fail && fail(calls.length); if (x) return Array.isArray(x) ? ans(x[0], { message: 'no' }, x[1]) : ans(x, { message: 'no' });
    if (id) return ans(200, camp(+id[1], '', detail[id[1]]));
    const from = +u.searchParams.get('offset'); return ans(200, { campaigns: list.slice(from, from + 100), count: list.length });
  } };
}
const make = (b, db = memDb(), o = {}) => ({ db, api: createBrevo({ key: 'k', getDb: async () => db, fetchImpl: b.f, now: () => NOW, pause: async () => {}, later: () => {}, ...o }) });
const keptOnes = (db) => (db.all.medium_brevo || []).filter((d) => d._id !== 'list');

test('Brevo: totals per month in Indian time, all pages, and the date range asked for', async () => {
  assert.equal(istMonth('2026-11-30T18:29:59Z'), '2026-11'); assert.equal(istMonth('2026-11-30T18:30:00Z'), '2026-12'); assert.equal(istMonth(''), '');
  const list = Array.from({ length: 120 }, (_, i) => camp(i + 1, '2026-12-05T10:00:00Z', { sent: 10, delivered: 9, uniqueClicks: 1 })); list.push(camp(999, '2026-11-10T10:00:00Z', { sent: 5, delivered: 4, uniqueClicks: 0 }));
  const b = fakeBrevo(list), { api } = make(b), r = await api.byMonth('2026-11', '2026-12');
  assert.deepEqual(r.months, { '2026-12': { outreach: 1080, messages: 1200, clicks: 120, campaigns: 120 }, '2026-11': { outreach: 4, messages: 5, clicks: 0, campaigns: 1 } }); assert.equal(b.calls.length, 2);
  const p = b.calls[0].searchParams; assert.equal(p.get('status'), 'sent'); assert.equal(p.get('startDate'), '2025-06-30T18:30:00.000Z', 'one list for every month the page can show'); assert.ok(p.get('endDate') < NOW.toISOString());
  await api.byMonth('2026-11', '2026-12'); await api.byMonth('2026-07', '2026-12'); assert.equal(b.calls.length, 2, 'other months use the same list');
});
test('Brevo: campaigns older than the list statistics are read once and kept', async () => {
  const old = camp(7, '2026-03-05T10:00:00Z', { sent: 0 }), b = fakeBrevo([old], { 7: { sent: 100, delivered: 90, uniqueClicks: 8 } }), { api, db } = make(b);
  assert.deepEqual((await api.byMonth('2026-03', '2026-03')).months['2026-03'], { outreach: 90, messages: 100, clicks: 8, campaigns: 1 }); assert.equal(b.calls.length, 2);
  const c = fakeBrevo([old]), again = make(c, db); assert.equal((await again.api.byMonth('2026-03', '2026-03')).months['2026-03'].messages, 100); assert.equal(c.calls.length + c.extra.length, 0, 'a restart asks Brevo nothing');
});
test('Brevo: missing numbers are never shown as 0 or as part of a month', async () => {
  let r = await make(fakeBrevo([camp(1, '2026-12-05T10:00:00Z', null)])).api.byMonth('2026-12', '2026-12'); assert.deepEqual(r, { months: {}, blank: 1, unread: 0 });
  r = await make(fakeBrevo([camp(1, '2026-03-05T10:00:00Z')], { 1: { sent: 1, delivered: 1 } }), memDb(), { budgetMs: -1 }).api.byMonth('2026-03', '2026-03'); assert.deepEqual(r, { months: {}, blank: 0, unread: 1 });
});
test('Brevo: a campaign stopped partway counts what really went out, once, and one that never started is ignored', async () => {
  const c = (id, status, at, createdAt = at) => ({ id, status, scheduledAt: at, createdAt }), g = { sent: 2127, delivered: 699, softBounces: 140, hardBounces: 161, uniqueClicks: 317 };
  const detail = { 864: g, 3: { sent: 0 }, 4: { sent: 50, delivered: 0 }, 2: { sent: 20, delivered: 15, uniqueClicks: 2 } }, sent = camp(1, '2026-12-05T10:00:00Z', { sent: 10, delivered: 9, uniqueClicks: 1 });
  const others = [c(1, 'sent', '2026-12-05T10:00:00Z'), c(8, 'draft', '', '2026-12-05T10:00:00Z'), c(2, 'archive', '2026-12-06T10:00:00Z'), c(864, 'rejected', '2026-12-02T15:00:00.000+05:30'), c(3, 'suspended', '2026-12-03T09:30:00Z'), c(4, 'cancelled', '2026-12-03T09:30:00Z'), c(6, 'rejected', '2026-10-02T09:30:00Z')];
  const b = fakeBrevo([sent], detail, null, others), db = memDb();
  assert.deepEqual(await make(b, db).api.byMonth('2026-12', '2026-12'), { months: { '2026-12': { outreach: 723, messages: 1030, clicks: 320, campaigns: 3 } }, blank: 0, unread: 0 }); assert.equal(b.calls.length, 6, 'the list and five stopped ones'); assert.equal(keptOnes(db).length, 0, 'recent ones can still change, so they are not kept');
  const old = fakeBrevo([], { 9: g }, null, [c(9, 'rejected', '2026-03-05T10:00:00Z')]), odb = memDb(); assert.equal((await make(old, odb).api.byMonth('2026-03', '2026-03')).months['2026-03'].messages, 1000); assert.equal(keptOnes(odb)[0].sent, 1000);
  const many = fakeBrevo([], { 500: g }, null, [...Array.from({ length: 150 }, (_, i) => c(1000 + i, 'draft', '', '2026-12-01T00:00:00Z')), c(500, 'rejected', '2026-12-01T10:00:00Z'), ...Array.from({ length: 250 }, (_, i) => c(i + 1, 'sent', '2024-01-01T00:00:00Z'))]);
  assert.equal((await make(many).api.byMonth('2026-12', '2026-12')).months['2026-12'].outreach, 699); assert.equal(many.extra.length, 2, 'stops once campaigns are over a year older');
});
test('Brevo: waits when it is busy, says when the key is refused, and tries again after an error', async () => {
  const one = [camp(1, '2026-12-05T10:00:00Z', { sent: 2, delivered: 2, uniqueClicks: 1 })];
  assert.equal((await make(fakeBrevo(one, {}, (n) => n < 3 && 429)).api.byMonth('2026-12', '2026-12')).months['2026-12'].messages, 2);
  const { api } = make(fakeBrevo(one, {}, (n) => n === 1 && 401)); await assert.rejects(api.byMonth('2026-12', '2026-12'), /did not accept/); assert.equal((await api.byMonth('2026-12', '2026-12')).months['2026-12'].clicks, 1);
});
test('prices', () => {
  assert.deepEqual(cleanPrice({ plan: '1,500', perMessage: '0.8631' }), { plan: 1500, perMessage: 0.8631 }); assert.throws(() => cleanPrice({ plan: 'x' })); assert.throws(() => cleanPrice({ perMessage: -1 }));
  const l = [{ medium: 'whatsapp', from: '2026-10', plan: 100, perMessage: 1 }, { medium: 'whatsapp', from: '2026-12', plan: 200, perMessage: null }, { medium: 'sms', from: '2026-01', plan: 5, perMessage: null }];
  assert.equal(priceFor(l, 'whatsapp', '2026-09'), null); assert.equal(priceFor(l, 'whatsapp', '2026-11').plan, 100); assert.equal(priceFor(l, 'whatsapp', '2027-01').plan, 200);
  assert.equal(priceCost(l[0], 10), 110); assert.equal(priceCost(l[0], null), null); assert.equal(priceCost(l[1], null), 200); assert.equal(priceCost({ plan: null, perMessage: null }, 5), null); assert.equal(priceCost(null, 5), null);
});
test('page data: typed beats automatic, saved prices give the cost, and an outage leaves the rest working', async (t) => {
  let mail = async () => ({ months: { '2026-12': { outreach: 900, messages: 1000, clicks: 50 } }, blank: 0, unread: 0 });
  const db = memDb(), c = createMediumCost({ getDb: async () => db, identity: (q) => ({ id: 'sam', role: q.headers.role, signedIn: true }), now: () => NOW, paid: async () => ({ rows: [], fxMissing: [] }), brevo: { ready: true, byMonth: () => mail() } });
  const s = http.createServer((q, a) => c.handle(q, a, new URL(q.url, 'http://x'))); await new Promise((k) => s.listen(0, '127.0.0.1', k)); t.after(() => s.close());
  const call = async (m, p, b, role = 'editor') => { const r = await fetch(`http://127.0.0.1:${s.address().port}/api/ask-cost${p}`, { method: m, headers: { role, 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }); return { code: r.status, j: await r.json() }; };
  assert.equal((await call('PUT', '/prices', { month: '2026-12', email: { plan: 1 } }, 'viewer')).code, 403); assert.equal((await call('GET', '/prices')).code, 405);
  assert.equal((await call('PUT', '/prices', { month: '2026-12', email: { plan: '2,000' }, whatsapp: { plan: '', perMessage: 'x' } })).code, 400); assert.equal(db.all.medium_prices, undefined);
  assert.equal((await call('PUT', '/prices', { month: '2026-12', email: { plan: '2,000' }, whatsapp: { plan: '100', perMessage: '0.5' } })).code, 200);
  let m = (await call('GET', '')).j.months[0]; assert.deepEqual(m.email, { cost: 2000, outreach: 900, messages: 1000, clicks: 50 }); assert.equal(m.whatsapp, null, 'per-message cost needs the number delivered'); assert.equal(m.typed.email.messages, null);
  await call('PUT', '', { month: '2026-12', email: { clicks: '40' }, whatsapp: { messages: '148', outreach: '134' } });
  const r = (await call('GET', '?from=2026-11&to=2026-12')).j; m = r.months[1]; assert.deepEqual(m.email, { cost: 2000, outreach: 900, messages: 1000, clicks: 40 }); assert.deepEqual(m.whatsapp, { cost: 167, outreach: 134, messages: 148, clicks: null }); assert.equal(r.months[0].email, null); assert.equal(r.prices.whatsapp.perMessage, 0.5); assert.equal(r.prices.sms, undefined, 'SMS is not on the page');
  mail = async () => { throw new Error('Brevo did not accept the saved key'); }; const d = await call('GET', ''); assert.equal(d.code, 200); assert.equal(d.j.months[0].email.messages, null); assert.match(d.j.notes[0], /did not accept/);
});

const html = fs.readFileSync(new URL('../../dashboard/TRITORC_Website_SEO_Dashboard.html', import.meta.url), 'utf8'), part = (a) => html.split(`// ${a}-BEGIN`)[1].split(`// ${a}-END`)[0];
const { WAX, xlsxBuild } = vm.runInNewContext(part('WAX') + '\n' + part('XLSX') + '\n;({WAX,xlsxBuild})', { TextDecoder, TextEncoder, DecompressionStream, Response, Blob, DataView, Uint8Array, ArrayBuffer, document: {}, URL });
const buf = (s) => new TextEncoder().encode(s).buffer, plain = (o) => JSON.parse(JSON.stringify(o)), T = { total: 5, sent: 3, delivered: 2, read: 1, failed: 2, pending: 0, other: 0 };
test('Pabbly export: CSV', async () => {
  assert.deepEqual(plain(WAX.csv('\ufeffa;b\r\n"x;""1""\ny";2\r\n\r\n')), [['a', 'b'], ['x;"1"\ny', '2']]);
  assert.deepEqual(plain(await WAX.file(buf('Name,Mobile,Status,Error\n"Rao, A",1,Read,\nB,2,delivered,\nC,3,SENT,\nD,4,Failed,"not on ""WhatsApp"""\nE,5,failed,x\n'))), T);
  assert.deepEqual(plain(await WAX.file(buf('Campaign: IEW\nName,Broadcast Status,Message Status\nA,Sent,Read\nB,Sent,Delivered\nC,Sent,Sent\nD,Sent,Failed\nE,Sent,Failed\n'))), T, 'the per-person status is used');
  await assert.rejects(WAX.file(buf('Name,Mobile\nA,1\n')), /No column/); await assert.rejects(WAX.file(buf('Status\nRead\nRead\nRead\nRead\nRead\nBanana\n')), /1 of 6 rows/); await assert.rejects(WAX.file(buf('')), /No column/);
});
test('Pabbly export: Excel, stored and compressed', async () => {
  const x = await (xlsxBuild([{ name: 'S', rows: [['Name', 'Status'], ['A & <b>', 'Read'], ['B', 'Delivered'], ['C', 'Sent'], ['D', 'Failed'], ['E', 'Failed']] }])).arrayBuffer(); assert.deepEqual(plain(await WAX.file(x)), T);
  const { deflateRawSync } = await import('node:zlib'), enc = (s) => Buffer.from(s), parts = [], cen = []; let off = 0;
  for (const [name, text] of [['xl/sharedStrings.xml', '<sst><si><t>Status</t></si><si><r><t>Re</t></r><r><t>ad</t></r></si><si><t>Delivered</t></si><si><t>Sent</t></si><si><t>Failed</t></si></sst>'], ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1"/><c r="C1" t="s"><v>0</v></c></row>' + [1, 2, 3, 4, 4].map((v, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>5</v></c><c r="B${i + 2}" s="1"/><c r="C${i + 2}" t="s"><v>${v}</v></c></row>`).join('') + '</sheetData></worksheet>']]) {
    const d = deflateRawSync(enc(text)), n = enc(name), l = Buffer.alloc(30), c = Buffer.alloc(46); l.writeUInt32LE(0x04034b50); l.writeUInt16LE(8, 8); l.writeUInt16LE(n.length, 26); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42); parts.push(l, n, d); cen.push(c, n); off += 30 + n.length + d.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(2, 10); end.writeUInt32LE(off, 16); const z = Buffer.concat([...parts, ...cen, end]);
  assert.deepEqual(plain(await WAX.file(z.buffer.slice(z.byteOffset, z.byteOffset + z.length))), T);
});

test('Brevo is reached over IPv4 only, and the answer reads like a fetch answer', async () => {
  let family, from; const srv = http.createServer((q, r) => { from = q.socket.remoteFamily; r.writeHead(q.headers['api-key'] === 'k' ? 200 : 401, { 'x-sib-ratelimit-reset': '7' }); r.end('{"name":"\u20b9"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://localhost:${srv.address().port}/`, via = (u, o, cb) => { family = o.family; return http.get(u, o, cb); };
  try {
    const ok = await getV4(url, { headers: { 'api-key': 'k' }, signal: AbortSignal.timeout(5000) }, via); assert.equal(family, 4); assert.equal(from, 'IPv4'); assert.equal(ok.ok, true); assert.deepEqual(await ok.json(), { name: '\u20b9' }); assert.equal(ok.headers.get('X-Sib-Ratelimit-Reset'), '7');
    const no = await getV4(url, { headers: {} }, via); assert.equal(no.ok, false); assert.equal(no.status, 401);
  } finally { srv.close(); }
  await assert.rejects(getV4(url, {}, via));
});

test('Brevo: the hourly limit is respected, shared with other tools, and never empties the page', async () => {
  let clock = NOW.getTime(); const o = { now: () => new Date(clock) }, head = (left) => ({ 'x-sib-ratelimit-remaining': String(left), 'x-sib-ratelimit-reset': '3000' });
  const rows = Array.from({ length: 30 }, (_, i) => camp(i + 1, '2026-03-05T10:00:00Z')).concat(camp(99, '2026-12-05T10:00:00Z', { sent: 10, delivered: 9, uniqueClicks: 1 })), all = Object.fromEntries(rows.map((r) => [r.id, { sent: 2, delivered: 1 }]));
  let left = 60; const base = fakeBrevo(rows, all), counting = { ...base, f: async (u, x) => { const r = await base.f(u, x); left--; return { ...r, headers: new Headers(head(left)), json: r.json, ok: r.ok, status: r.status }; } };
  const jobs = [], db = memDb(), { api } = make(counting, db, { ...o, later: (fn, wait) => jobs.push({ fn, wait }) });
  let r = await api.byMonth('2026-03', '2026-12'); assert.ok(left >= 36 && left <= 40, 'stops with about 40 left: ' + left); assert.ok(r.unread > 0); assert.equal(r.months['2026-03'], undefined, 'no part of a month'); assert.equal(r.months['2026-12'].messages, 10);
  assert.equal(jobs.length, 1); assert.ok(jobs[0].wait > 2900e3, 'goes on after the hour'); const used = left; await api.byMonth('2026-03', '2026-12'); assert.equal(left, used, 'a reload costs nothing'); assert.equal(jobs.length, 1);
  clock += 3100e3; left = 100; jobs[0].fn(); await new Promise((k) => setTimeout(k, 50)); r = await api.byMonth('2026-03', '2026-12'); assert.equal(r.unread, 0); assert.equal(r.months['2026-03'].messages, 60);
  // limit reached: no waiting, no more requests, and the last list is shown with its time
  const no = fakeBrevo([], {}, () => [429, head(0)]); clock += 3600e3; const hit = make(no, db, o).api; r = await hit.byMonth('2026-12', '2026-12'); assert.equal(r.months['2026-12'].messages, 10); assert.ok(r.staleAt < clock); await hit.byMonth('2026-11', '2026-12'); assert.equal(no.calls.length, 1);
  await assert.rejects(make(fakeBrevo([], {}, () => [429, head(0)]), memDb(), o).api.byMonth('2026-12', '2026-12'), (e) => e.busyFor === 50);
});
