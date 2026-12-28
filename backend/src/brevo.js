// Email campaign totals per month, read from Brevo (read only) for the "Cost of medium" page. Only totals leave this module: no names or addresses.
// Counts marketing campaigns; automatic one-to-one e-mails (sign-in codes, reports) are not campaigns and are not counted.
// Campaigns Brevo stopped partway ("Rejected"), cancelled or archived count too when emails had already gone out. Clicks include bots: the API has no count without them.
// Brevo's campaign list has statistics for the last 6 months only, so older campaigns are read one by one, once, and kept in medium_brevo.
// Brevo allows about 100 requests an hour for the whole campaign API. So one list serves every month, it is kept in the database, RESERVE requests are always left
// for other tools, and older campaigns are read bit by bit in the background.
import https from 'node:https';

const BASE = 'https://api.brevo.com/v3', KEEP_MS = 30 * 60e3, RESERVE = 40, OLD_MS = 150 * 864e5, AT_ONCE = 4, STOPPED = ['rejected', 'suspended', 'cancelled', 'archive'], YEAR_MS = 366 * 864e5;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** The month in India (yyyy-mm) of a Brevo date-time. */
export const istMonth = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t + 330 * 60e3).toISOString().slice(0, 7) : ''; };
/** What a stopped campaign really sent: its "sent" can be the whole list, so it is what was delivered or bounced. */
const reallySent = (s, g) => { const out = s.delivered + (+g.softBounces || 0) + (+g.hardBounces || 0); return out > 0 ? { ...s, sent: Math.min(s.sent, out) } : null; };
const statsOf = (c, stopped) => { const s = totals(c); return s && stopped ? reallySent(s, c.statistics.globalStats) : s; };
const totals = (c) => { const g = (c.statistics || {}).globalStats; return g && +g.sent > 0 ? { sent: +g.sent, delivered: +g.delivered || 0, clicks: +(g.uniqueClicks ?? g.clickers) || 0 } : null; };

/** A GET over IPv4 only. Brevo blocks keys used from addresses it does not know, and it knows this server by its IPv4 address; plain fetch would go out over IPv6. */
export const getV4 = (url, { headers, signal } = {}, request = https.get) => new Promise((resolve, reject) => {
  request(url, { headers, signal, family: 4 }, (res) => {
    const parts = []; res.on('data', (d) => parts.push(d)); res.on('error', reject);
    res.on('end', () => resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, headers: { get: (n) => res.headers[n.toLowerCase()] ?? null }, json: async () => JSON.parse(Buffer.concat(parts).toString('utf8')) }));
  }).on('error', reject);
});

const unref = (fn, ms) => { setTimeout(fn, ms).unref(); };
export function createBrevo({ key = process.env.BREVO_API_KEY || '', getDb, fetchImpl = getV4, now = () => new Date(), pause = wait, budgetMs = 20_000, later = unref }) {
  let left = Infinity, resetAt = 0, full = false, list = null, loading = null, timer = false; const reading = new Map(), ms = () => now().getTime();
  const busy = () => Object.assign(new Error('Brevo: hourly limit reached'), { busyFor: Math.max(1, Math.ceil((resetAt - ms()) / 60e3)) });
  /** True while reading one more campaign would eat into what is left for other tools. */
  const tight = () => ms() < resetAt && (full || left <= RESERVE);
  async function get(path, params = {}) {
    for (let i = 0; ; i++) {
      if (full && ms() < resetAt) throw busy();
      const r = await fetchImpl(`${BASE}/${path}?${new URLSearchParams(params)}`, { headers: { 'api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      const h = (n) => { const v = r.headers.get('x-sib-ratelimit-' + n); return v == null || v === '' ? null : +v; }, secs = h('reset');
      if (secs != null) resetAt = ms() + secs * 1000; if (h('remaining') != null) left = h('remaining'); full = false;
      if (r.status === 429) { if ((secs ?? 2) <= 5 && i < 3) { await pause((secs || 2) * 1000); continue; } if (secs == null) resetAt = ms() + 60e3; full = true; throw busy(); }
      const j = await r.json().catch(() => null); if (r.ok && j) return j;
      throw Object.assign(new Error(r.status === 401 || r.status === 403 ? 'Brevo did not accept the saved key' : 'Brevo answered ' + r.status), { refused: r.status === 401 || r.status === 403 });
    }
  }
  const one = async (c) => statsOf(await get('emailCampaigns/' + c.id, { statistics: 'globalStats', excludeHtmlContent: 'true' }), STOPPED.includes(c.status) && c.status !== 'archive');
  const isOld = (c) => ms() - Date.parse(c.at) > OLD_MS;
  /** Every campaign that went out since `start` (yyyy-mm), with its totals unless it is old. */
  async function fetchList(start) {
    const items = [], seen = new Set(), limit = 100, first = Date.parse(`${start}-01T00:00:00+05:30`);
    const pages = async (which, take, enough = () => false) => { for (let offset = 0; offset < 5000; offset += limit) { const l = (await get('emailCampaigns', { ...which, excludeHtmlContent: 'true', sort: 'desc', limit, offset })).campaigns || []; for (const c of l) if (take(c) && !seen.has(c.id)) { seen.add(c.id); items.push({ id: c.id, status: c.status || 'sent', at: c.sentDate || c.scheduledAt || '', s: statsOf(c) }); } if (l.length < limit || enough(l.at(-1))) break; } };
    await pages({ status: 'sent', startDate: new Date(first).toISOString(), endDate: new Date(ms() - 1000).toISOString(), statistics: 'globalStats' }, () => true);
    // Brevo refuses "rejected" as a filter and gives only sent campaigns for a date range, so stopped ones are picked from the full list, newest first.
    // It ends a year before the first month: nothing waits longer than that between being written and being sent.
    await pages({}, (c) => STOPPED.includes(c.status), (c) => Date.parse(c.createdAt) < first - YEAR_MS);
    for (const c of items) if (STOPPED.includes(c.status) && istMonth(c.at) >= start && !isOld(c)) c.s = await one(c);
    return { start, at: ms(), items };
  }
  async function getList(start, col) {
    const good = (l) => l && l.start <= start, fresh = (l) => good(l) && ms() - l.at < KEEP_MS;
    if (fresh(list)) return list;
    if (!good(list)) { const d = (await col.find({ _id: 'list' }).toArray())[0]; if (good(d)) list = { start: d.start, at: d.at, items: d.items }; if (fresh(list)) return list; }
    if (loading) { await loading.catch(() => {}); if (fresh(list)) return list; }
    try { loading = fetchList(start); const l = await loading; list = l; await col.updateOne({ _id: 'list' }, { $set: l }, { upsert: true }); return l; }
    catch (e) { if (e.refused || !good(list)) throw e; return { ...list, stale: true }; } // the last good list beats nothing
    finally { loading = null; }
  }
  const back = (m, n) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 - n, 1)).toISOString().slice(0, 7);
  /** { months: { 'yyyy-mm': { outreach, messages, clicks, campaigns } }, blank, unread, staleAt? } */
  async function byMonth(from, to) {
    const usual = back(istMonth(now().toISOString()), 17), col = (await getDb()).collection('medium_brevo'), l = await getList(from < usual ? from : usual, col);
    const items = l.items.map((c) => ({ ...c, month: istMonth(c.at), old: isOld(c) })).filter((c) => c.month >= from && c.month <= to).sort((x, y) => (x.at < y.at ? 1 : -1));
    const old = items.filter((c) => c.old), kept = old.length ? new Map((await col.find({ _id: { $in: old.map((c) => c.id) } }).toArray()).map((d) => [d._id, d])) : new Map();
    const todo = old.filter((c) => { const k = kept.get(c.id); c.s = k && k.sent ? k : null; return !k; }), stop = Date.now() + budgetMs;
    const readOne = (c) => { let p = reading.get(c.id); if (!p) { p = one(c).then(async (s) => { await col.updateOne({ _id: c.id }, { $set: { month: c.month, sent: 0, delivered: 0, clicks: 0, ...s, at: now() } }, { upsert: true }); return s; }).finally(() => reading.delete(c.id)); reading.set(c.id, p); } return p; };
    const worker = async () => { for (let c; (c = todo.shift());) {
      if (Date.now() > stop || tight()) { c.unread = true; continue; }
      try { c.s = await readOne(c); } catch (e) { if (e.refused) throw e; c.unread = true; }
    } };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    const months = {}; let blank = 0, unread = 0;
    for (const c of items) {
      if (STOPPED.includes(c.status) && !c.s && !c.unread) continue; // stopped before anything went out
      const m = (months[c.month] ||= { outreach: 0, messages: 0, clicks: 0, campaigns: 0 });
      if (c.unread) { unread++; m.part = true; } else if (!c.s) blank++; else { m.outreach += c.s.delivered; m.messages += c.s.sent; m.clicks += c.s.clicks; m.campaigns++; }
    }
    // a month that is not fully read yet, or whose campaigns have no numbers, shows nothing instead of a part of the truth
    for (const m of Object.keys(months)) if (months[m].part || !months[m].campaigns) delete months[m];
    if (unread) goOn(from);
    return { months, blank, unread, ...(l.stale ? { staleAt: l.at } : {}) };
  }
  /** Reads the rest of the older campaigns by itself once Brevo's hour is over. */
  function goOn(from) {
    if (timer) return; timer = true;
    later(() => { timer = false; byMonth(from, istMonth(now().toISOString())).catch((e) => { console.error(new Date().toISOString(), 'Brevo, older campaigns:', e.message); if (!e.refused) goOn(from); }); }, Math.max(60e3, tight() ? resetAt - ms() + 5000 : 0));
  }
  return { ready: !!key, byMonth };
}
