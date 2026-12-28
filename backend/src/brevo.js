// Email campaign totals per month, read from Brevo (read only) for the "Cost of medium" page. Only totals leave this module: no names or addresses.
// Counts marketing campaigns; automatic one-to-one e-mails (sign-in codes, reports) are not campaigns and are not counted.
// Campaigns Brevo stopped partway ("Rejected"), cancelled or archived count too when emails had already gone out. Clicks include bots: the API has no count without them.
// Brevo's campaign list has statistics for the last 6 months only, so older campaigns are read one by one, once, and kept in medium_brevo.
import https from 'node:https';

const BASE = 'https://api.brevo.com/v3', KEEP_MS = 15 * 60e3, OLD_MS = 150 * 864e5, AT_ONCE = 4, STOPPED = ['rejected', 'suspended', 'cancelled', 'archive'], YEAR_MS = 366 * 864e5;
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

export function createBrevo({ key = process.env.BREVO_API_KEY || '', getDb, fetchImpl = getV4, now = () => new Date(), pause = wait, budgetMs = 40_000 }) {
  const cache = new Map();
  async function get(path, params = {}) {
    for (let i = 0; ; i++) {
      const r = await fetchImpl(`${BASE}/${path}?${new URLSearchParams(params)}`, { headers: { 'api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (r.status === 429 && i < 3) { await pause(Math.min(10, Math.max(1, +r.headers.get('x-sib-ratelimit-reset') || 2)) * 1000); continue; }
      const j = await r.json().catch(() => null); if (r.ok && j) return j;
      throw new Error(r.status === 401 || r.status === 403 ? 'Brevo did not accept the saved key' : 'Brevo answered ' + r.status);
    }
  }
  async function read(from, to) {
    const t = now().getTime(), end = Date.parse(`${nextMonth(to)}-01T00:00:00+05:30`) - 1;
    const range = { status: 'sent', startDate: new Date(`${from}-01T00:00:00+05:30`).toISOString(), endDate: new Date(Math.min(end, t - 1000)).toISOString() };
    const list = [], seen = new Set(), limit = 100;
    const pages = async (which, take, enough = () => false) => { for (let offset = 0; offset < 5000; offset += limit) { const l = (await get('emailCampaigns', { ...which, excludeHtmlContent: 'true', sort: 'desc', limit, offset })).campaigns || []; for (const c of l) if (take(c) && !seen.has(c.id)) { seen.add(c.id); list.push(c); } if (l.length < limit || enough(l.at(-1))) break; } };
    // Brevo refuses "rejected" as a filter and gives only sent campaigns for a date range, so stopped ones are picked from the full list, newest first.
    // It ends a year before the first month asked for: nothing waits longer than that between being written and being sent.
    const first = Date.parse(range.startDate);
    await Promise.all([pages({ ...range, statistics: 'globalStats' }, () => true), pages({}, (c) => STOPPED.includes(c.status), (c) => Date.parse(c.createdAt) < first - YEAR_MS)]);
    const months = {}, col = (await getDb()).collection('medium_brevo'), items = list.map((c) => ({ id: c.id, status: c.status, stopped: STOPPED.includes(c.status), month: istMonth(c.sentDate || c.scheduledAt), old: t - Date.parse(c.sentDate || c.scheduledAt) > OLD_MS, s: statsOf(c) })).filter((c) => c.month >= from && c.month <= to);
    const old = items.filter((c) => c.old || c.stopped), kept = old.length ? new Map((await col.find({ _id: { $in: old.map((c) => c.id) } }).toArray()).map((d) => [d._id, d])) : new Map();
    const todo = old.filter((c) => { const k = kept.get(c.id); c.s = k ? (k.sent ? k : null) : null; return !k; }), stop = Date.now() + budgetMs;
    const worker = async () => { for (let c; (c = todo.shift());) {
      if (Date.now() > stop) { c.unread = true; continue; }
      const s = statsOf(await get('emailCampaigns/' + c.id, { statistics: 'globalStats', excludeHtmlContent: 'true' }), c.stopped && c.status !== 'archive'); c.s = s;
      if (c.old) await col.updateOne({ _id: c.id }, { $set: { month: c.month, sent: 0, delivered: 0, clicks: 0, ...s, at: now() } }, { upsert: true });
    } };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    let blank = 0, unread = 0;
    for (const c of items) {
      if (c.stopped && !c.s && !c.unread) continue; // stopped before anything went out
      const m = (months[c.month] ||= { outreach: 0, messages: 0, clicks: 0, campaigns: 0 });
      if (c.unread) { unread++; m.part = true; } else if (!c.s) blank++; else { m.outreach += c.s.delivered; m.messages += c.s.sent; m.clicks += c.s.clicks; m.campaigns++; }
    }
    // a month that is not fully read yet, or whose campaigns have no numbers, shows nothing instead of a part of the truth
    for (const m of Object.keys(months)) if (months[m].part || !months[m].campaigns) delete months[m];
    return { months, blank, unread };
  }
  return {
    ready: !!key,
    /** { months: { 'yyyy-mm': { outreach, messages, clicks, campaigns } }, blank, unread }; kept for 15 minutes. */
    async byMonth(from, to) {
      const id = from + to, c = cache.get(id); if (c && now() - c.at < KEEP_MS) return c.p;
      if (cache.size > 40) cache.clear();
      const p = read(from, to), e = { at: now(), p }; cache.set(id, e); const drop = () => { if (cache.get(id) === e) cache.delete(id); };
      p.then((r) => { if (r.unread) drop(); }, drop); return p;
    },
  };
}
const nextMonth = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 7);
