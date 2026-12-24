// "Cost of medium" page: what one outreach, one click and one message cost on Email, WhatsApp, SMS and Meta.
// Meta comes from the stored ads data (paid_rows). The other three are typed in per month by an administrator or editor: no system here records them.
// Routes start with /api/ask so that nginx passes on who is signed in (see ask.js). Collection: medium_costs, one document per month and medium.
import { paidInr } from './reports.js';

export const MANUAL = ['email', 'whatsapp', 'sms'], FIELDS = ['cost', 'outreach', 'messages', 'clicks'];
const MAX_MONTHS = 13, MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const err = (status, m) => Object.assign(new Error(m), { status });
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10);
const thisMonth = (now) => new Date(now.getTime() + 330 * 60e3).toISOString().slice(0, 7);
export function monthsBetween(from, to) { const out = []; for (let y = +from.slice(0, 4), m = +from.slice(5); out.length <= MAX_MONTHS; m === 12 ? (y++, m = 1) : m++) { const k = y + '-' + String(m).padStart(2, '0'); if (k > to) break; out.push(k); } return out; }

/** Meta totals per month in INR. A figure that is not complete for the month is null, never a part of the truth. */
export function metaByMonth(rows, fxMissing = []) {
  const by = {}, sum = (l, k) => (l.every((r) => typeof r[k] === 'number') ? l.reduce((a, r) => a + r[k], 0) : null);
  for (const r of rows) if (r.platform === 'meta') (by[r.date.slice(0, 7)] ||= []).push(r);
  return Object.fromEntries(Object.entries(by).map(([m, l]) => [m, { cost: fxMissing.length ? null : Math.round(sum(l, 'inr') * 100) / 100, outreach: sum(l, 'reach'), messages: sum(l, 'messages'), clicks: sum(l, 'clicks') }]));
}
/** The typed numbers: empty means "not entered" (null). */
export function cleanEntry(b) {
  const out = {};
  for (const k of FIELDS) {
    const v = b[k]; if (v === '' || v == null) { out[k] = null; continue; }
    const x = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
    if (!Number.isFinite(x) || x < 0 || x > 1e10) throw err(400, 'Use plain numbers of 0 or more, or leave the box empty.');
    if (k !== 'cost' && !Number.isInteger(x)) throw err(400, 'People, messages and clicks must be whole numbers.');
    out[k] = k === 'cost' ? Math.round(x * 100) / 100 : x;
  }
  return out;
}

export function createMediumCost({ getDb, identity, siteId = 'tritorc', now = () => new Date(), paid = paidInr }) {
  const reply = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
  async function read(from, to, canEdit) {
    const db = await getDb(), list = monthsBetween(from, to), notes = []; let meta = {};
    const saved = await db.collection('medium_costs').find({ siteId, month: { $gte: from, $lte: to } }).toArray();
    try { const p = await paid(db, from + '-01', lastDay(to)), fx = p.fxMissing || []; meta = metaByMonth(p.rows, fx); if (fx.length) notes.push('Meta cost is left out: there is no exchange rate for ' + fx.join(', ') + '.'); }
    catch (e) { console.error(new Date().toISOString(), 'cost of medium:', e.message); notes.push('The Meta figures could not be read just now.'); }
    const months = list.map((month) => { const o = { month, meta: meta[month] || null }; for (const m of MANUAL) { const d = saved.find((x) => x.month === month && x.medium === m); o[m] = d ? { cost: d.cost, outreach: d.outreach, messages: d.messages, clicks: d.clicks, by: d.by, at: d.at } : null; } return o; });
    return { canEdit, thisMonth: thisMonth(now()), months, notes };
  }
  async function handle(req, res, u) {
    if (u.pathname.replace(/\/+$/, '') !== '/api/ask-cost') return false;
    try {
      const who = identity(req); if (!who.signedIn) throw err(403, 'Open the dashboard through its normal address and sign in first.');
      const canEdit = who.role === 'admin' || who.role === 'editor', cur = thisMonth(now());
      if (req.method === 'GET') {
        const to = u.searchParams.get('to') || cur, from = u.searchParams.get('from') || to;
        if (!MONTH.test(from) || !MONTH.test(to) || from > to || monthsBetween(from, to).length > MAX_MONTHS) throw err(400, 'Choose at most ' + MAX_MONTHS + ' months.');
        return reply(res, 200, await read(from, to, canEdit));
      }
      if (req.method !== 'PUT') throw err(405, 'Not allowed');
      if (!canEdit) throw err(403, 'Only administrators and editors can change these numbers.');
      const o = req.headers.origin; let same = !o; try { same ||= new URL(o).host === req.headers.host; } catch { /* stays false */ } if (!same) throw err(403, 'Request blocked (it did not come from the dashboard page).');
      if (!(req.headers['content-type'] || '').includes('application/json')) throw err(415, 'Bad request');
      const ch = []; let n = 0; for await (const c of req) { n += c.length; if (n > 5000) throw err(413, 'Request too large'); ch.push(c); }
      let b; try { b = JSON.parse(Buffer.concat(ch).toString()); } catch { b = null; } if (!b || typeof b !== 'object') throw err(400, 'Bad request');
      if (!MONTH.test(b.month) || b.month > cur) throw err(400, 'Choose this month or an earlier one.');
      const entries = MANUAL.filter((m) => b[m]).map((m) => [m, cleanEntry(b[m])]); if (!entries.length) throw err(400, 'Nothing to save.');   // all are checked before any is saved
      const col = (await getDb()).collection('medium_costs');
      for (const [medium, e] of entries) await col.updateOne({ _id: [siteId, b.month, medium].join(':') }, { $set: { siteId, month: b.month, medium, ...e, by: who.id, at: now() } }, { upsert: true });
      return reply(res, 200, { ok: true });
    } catch (e) {
      if (e.status) return reply(res, e.status, { error: e.message });
      console.error(new Date().toISOString(), 'cost of medium error:', e.message); return reply(res, 500, { error: 'Something went wrong on the server. Please try again.' });
    }
  }
  return { handle };
}
