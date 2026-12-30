// "Cost of medium" page: what one outreach, one click and one message cost on Email, WhatsApp, Google Ads and Meta.
// Meta and Google Ads (also per region = ad account) come from the stored ads data (paid_rows) and Email from Brevo campaigns (brevo.js, needs BREVO_API_KEY). WhatsApp is filled in the browser from
// Pabbly's export. A typed number always wins over an automatic one. Cost: the typed cost, else the saved price (monthly plan + price per delivered message).
// Routes start with /api/ask so that nginx passes on who is signed in (see ask.js).
// Collections: medium_costs (one document per month and medium), medium_prices (one per medium and starting month), medium_brevo (see brevo.js).
import { paidInr } from './reports.js';
import { createBrevo } from './brevo.js';

export const MANUAL = ['email', 'whatsapp'], FIELDS = ['cost', 'outreach', 'messages', 'clicks'];
const MAX_MONTHS = 13, MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const err = (status, m) => Object.assign(new Error(m), { status });
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10);
const today = (now) => new Date(now.getTime() + 330 * 60e3).toISOString().slice(0, 10), thisMonth = (now) => today(now).slice(0, 7);
export function monthsBetween(from, to) { const out = []; for (let y = +from.slice(0, 4), m = +from.slice(5); out.length <= MAX_MONTHS; m === 12 ? (y++, m = 1) : m++) { const k = y + '-' + String(m).padStart(2, '0'); if (k > to) break; out.push(k); } return out; }

/** Meta totals in INR per month, or per day with len 10. A figure that is not complete is null, never a part of the truth. */
export function metaByMonth(rows, fxMissing = [], len = 7) {
  const by = {}, sum = (l, k) => (l.every((r) => typeof r[k] === 'number') ? l.reduce((a, r) => a + r[k], 0) : null);
  for (const r of rows) if (r.platform === 'meta') (by[r.date.slice(0, len)] ||= []).push(r);
  return Object.fromEntries(Object.entries(by).map(([m, l]) => [m, { cost: fxMissing.length ? null : Math.round(sum(l, 'inr') * 100) / 100, outreach: sum(l, 'reach'), messages: sum(l, 'messages'), clicks: sum(l, 'clicks'), leads: sum(l, 'conversions') }]));
}
/** The region of a Google Ads account: "Tritorc GCC · 843-499-6890" is GCC. */
export const regionOf = (account) => String(account || '').split(' · ')[0].replace(/^tritorc\s+/i, '').trim() || 'Other';
/** Google Ads totals per month (per day with len 10): { all, regions: { GCC: ... } }. A row without an exchange rate makes the cost of its own totals null. */
export function googleByMonth(rows, len = 7) {
  const by = {}, add = (o, r) => { o.cost = o.cost == null || r.inr == null ? null : o.cost + r.inr; o.clicks += r.clicks || 0; o.shown += r.impressions || 0; }, zero = () => ({ cost: 0, clicks: 0, shown: 0 });
  for (const r of rows) if (r.platform === 'google') { const m = (by[r.date.slice(0, len)] ||= { all: zero(), regions: {} }); add(m.all, r); add(m.regions[regionOf(r.account)] ||= zero(), r); }
  for (const m of Object.values(by)) for (const o of [m.all, ...Object.values(m.regions)]) if (o.cost != null) o.cost = Math.round(o.cost * 100) / 100;
  return by;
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

/** A price: rupees per month and per delivered message. Both empty = no saved price from that month on. */
export function cleanPrice(b) {
  const one = (v, max, dp) => { if (v === '' || v == null) return null; const x = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim()); if (!Number.isFinite(x) || x < 0 || x > max) throw err(400, 'Use plain numbers of 0 or more, or leave the box empty.'); return Math.round(x * dp) / dp; };
  return { plan: one(b.plan, 1e8, 100), perMessage: one(b.perMessage, 1e4, 1e4) };
}
/** The price that applies in a month: the latest one that starts in or before it. */
export const priceFor = (prices, medium, month) => prices.filter((p) => p.medium === medium && p.from <= month).sort((a, b) => (a.from < b.from ? 1 : -1))[0] || null;
/** Cost from a price. Null when there is no price, or when it is per message and the number delivered is not known. */
export function priceCost(p, outreach) {
  if (!p || (p.plan == null && p.perMessage == null)) return null;
  if (p.perMessage != null && outreach == null) return null;
  return Math.round(((p.plan || 0) + (p.perMessage || 0) * (outreach || 0)) * 100) / 100;
}

export function createMediumCost({ getDb, identity, siteId = 'tritorc', now = () => new Date(), paid = paidInr, brevo = createBrevo({ getDb }) }) {
  const reply = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
  // every region that ever had ads, so that the choice does not change with the months on screen
  async function googleRegions(db, rows) {
    let list; try { list = await db.collection('paid_rows').distinct('account', { siteId, platform: 'google' }); } catch { list = rows.filter((r) => r.platform === 'google').map((r) => r.account); }
    return [...new Set(list.map(regionOf))].sort();
  }
  async function read(from, to, canEdit, daily) {
    const db = await getDb(), list = monthsBetween(from, to), notes = []; let meta = {}, mail = {}, metaDays = {}, google = {}, googleDays = {}, regions = [], metaRead = true;
    const [saved, prices] = await Promise.all([db.collection('medium_costs').find({ siteId, month: { $gte: from, $lte: to } }).toArray(), db.collection('medium_prices').find({ siteId }).toArray()]);
    const readMail = async () => {
      if (!brevo.ready) return;
      try {
        const r = await brevo.byMonth(from, to); mail = r.months;
        if (r.unread) notes.push('Email: ' + r.unread + ' older campaigns are still being read. Brevo allows about 100 requests an hour, so months that are missing fill in by themselves over the next hours.');
        if (r.staleAt) notes.push('Email numbers are from ' + new Date(r.staleAt).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '. Brevo cannot be read just now; they update by themselves later.');
        if (r.blank) notes.push('Brevo: ' + r.blank + (r.blank === 1 ? ' campaign has' : ' campaigns have') + ' no numbers and ' + (r.blank === 1 ? 'is' : 'are') + ' left out of Email.');
      } catch (e) { console.error(new Date().toISOString(), 'cost of medium, Brevo:', e.message); notes.push(e.busyFor ? 'Brevo\u2019s hourly request limit is reached, so the Email numbers are missing for now. Reload this page in about ' + e.busyFor + (e.busyFor === 1 ? ' minute.' : ' minutes.') : 'The Email numbers could not be read from Brevo just now' + (/did not accept/.test(e.message) ? ': it did not accept the saved key.' : '.')); }
    };
    const readMeta = async () => { try { const p = await paid(db, from + '-01', lastDay(to)), left = p.skipped || [], cur = (pf) => [...new Set(left.filter((r) => r.platform === pf).map((r) => r.currency))], fx = p.skipped ? cur('meta') : p.fxMissing || [], gx = cur('google'), all = p.rows.concat(left);
      google = googleByMonth(all); if (daily) googleDays = googleByMonth(all, 10); regions = await googleRegions(db, all); if (gx.length) notes.push('Google Ads cost is incomplete: there is no exchange rate for ' + gx.join(', ') + '.');
      meta = metaByMonth(p.rows, fx); if (daily) metaDays = metaByMonth(p.rows, fx, 10); if (fx.length) notes.push('Meta cost is left out: there is no exchange rate for ' + fx.join(', ') + '.'); }
    catch (e) { console.error(new Date().toISOString(), 'cost of medium:', e.message); metaRead = false; notes.push('The Meta and Google Ads figures could not be read just now.'); } };
    await Promise.all([readMeta(), readMail()]);
    const months = list.map((month) => {
      const o = { month, meta: meta[month] || null, google: google[month] || null, typed: {}, auto: {} };
      for (const m of MANUAL) {
        const d = saved.find((x) => x.month === month && x.medium === m), a = m === 'email' ? mail[month] || {} : {}, typed = Object.fromEntries(FIELDS.map((k) => [k, d ? d[k] ?? null : null]));
        const v = Object.fromEntries(FIELDS.map((k) => [k, typed[k] ?? a[k] ?? null])), auto = { outreach: a.outreach ?? null, messages: a.messages ?? null, clicks: a.clicks ?? null, cost: priceCost(priceFor(prices, m, month), v.outreach) };
        v.cost = typed.cost ?? auto.cost; o.typed[m] = typed; o.auto[m] = auto; o[m] = FIELDS.some((k) => v[k] != null) ? v : null;
      } return o; });
    return { canEdit, thisMonth: thisMonth(now()), months, metaRead, today: today(now()), regions, ...(daily ? { metaDays, googleDays } : {}), notes, brevo: !!brevo.ready, prices: Object.fromEntries(MANUAL.map((m) => { const p = priceFor(prices, m, to); return [m, p ? { from: p.from, plan: p.plan, perMessage: p.perMessage } : null]; })) };
  }
  async function handle(req, res, u) {
    const path = u.pathname.replace(/\/+$/, ''), pricing = path === '/api/ask-cost/prices'; if (path !== '/api/ask-cost' && !pricing) return false;
    try {
      const who = identity(req); if (!who.signedIn) throw err(403, 'Open the dashboard through its normal address and sign in first.');
      const canEdit = who.role === 'admin' || who.role === 'editor', cur = thisMonth(now());
      if (req.method === 'GET' && !pricing) {
        const to = u.searchParams.get('to') || cur, from = u.searchParams.get('from') || to;
        if (!MONTH.test(from) || !MONTH.test(to) || from > to || monthsBetween(from, to).length > MAX_MONTHS) throw err(400, 'Choose at most ' + MAX_MONTHS + ' months.');
        const daily = u.searchParams.get('days') === '1'; if (daily && monthsBetween(from, to).length > 4) throw err(400, 'Choose at most 4 months to see single days.');
        return reply(res, 200, await read(from, to, canEdit, daily));
      }
      if (req.method !== 'PUT') throw err(405, 'Not allowed');
      if (!canEdit) throw err(403, 'Only administrators and editors can change these numbers.');
      const o = req.headers.origin; let same = !o; try { same ||= new URL(o).host === req.headers.host; } catch { /* stays false */ } if (!same) throw err(403, 'Request blocked (it did not come from the dashboard page).');
      if (!(req.headers['content-type'] || '').includes('application/json')) throw err(415, 'Bad request');
      const ch = []; let n = 0; for await (const c of req) { n += c.length; if (n > 5000) throw err(413, 'Request too large'); ch.push(c); }
      let b; try { b = JSON.parse(Buffer.concat(ch).toString()); } catch { b = null; } if (!b || typeof b !== 'object') throw err(400, 'Bad request');
      if (!MONTH.test(b.month) || b.month > cur) throw err(400, 'Choose this month or an earlier one.');
      if (pricing) {
        const list = MANUAL.filter((m) => b[m]).map((m) => [m, cleanPrice(b[m])]); if (!list.length) throw err(400, 'Nothing to save.');
        const col = (await getDb()).collection('medium_prices');
        for (const [medium, p] of list) await col.updateOne({ _id: [siteId, medium, b.month].join(':') }, { $set: { siteId, medium, from: b.month, ...p, by: who.id, at: now() } }, { upsert: true });
        return reply(res, 200, { ok: true });
      }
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
