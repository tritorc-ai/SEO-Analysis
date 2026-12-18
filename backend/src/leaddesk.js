// Medium-wise report feed: marketing data from the Lead Desk (read-only Terminal API) and sales data from ERPNext (read-only REST),
// joined per lead and summed per day, type (Source Medium), team and medium (Source). Paid spends come from paid_rows in MongoDB.
// Only totals leave this module: no names, e-mails or phone numbers ever reach the browser.
import { cfg, log } from './config.js';

const e = process.env;
const LD = { url: (e.LEADDESK_URL || 'https://leaddesk.tritorc.com/api/terminal/marketing-crm/full').replace(/\/+$/, ''), key: e.LEADDESK_KEY || '' };
const ERP = { url: (e.ERP_URL || '').replace(/\/+$/, ''), key: e.ERP_KEY || '', secret: e.ERP_SECRET || '' };
export const leaddeskReady = () => !!LD.key;

export const s = (v) => String(v == null ? '' : v).trim();
export const n = (v) => { const x = +String(v == null ? '' : v).replace(/[,\s]/g, ''); return Number.isFinite(x) ? x : 0; };
export const day = (v) => { const m = /^(\d{4}-\d{2}-\d{2})/.exec(s(v)); return m ? m[1] : ''; };
// The Lead Desk's own rules (public/shared.js in the CRM), so the numbers match what the team sees there
const isQuote = (l) => !!s(l['Quotation Sent Date']) || n(l['Quotation Value']) > 0 || !!s(l['Quotation No']) || /quotation sent/i.test(l.Disposition || '');
const isSale = (l) => /won|^sale/i.test(l.Disposition || '') || n(l['Revenue Generated']) > 0;
export const isLost = (l) => /lost/i.test(l.Disposition || '');
export const isRej = (l) => /reject|junk|unqual/i.test(l.Disposition || '') || (!isSale(l) && !isLost(l) && !!s(l['Rejected Reason']));

async function getJson(url, headers, ms = 90_000) {
  const r = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(ms) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
  if (!r.ok || !j) throw new Error(`${r.status} ${(j && (j.error || j.exc_type || j.message)) || 'request failed'}`.slice(0, 160));
  return j;
}

/* ---------- Lead Desk ---------- */
async function ldCollection(name) {
  const out = []; let total = Infinity;
  for (let page = 1; out.length < total && page <= 50; page++) {
    const j = await getJson(`${LD.url}?collection=${name}&limit=5000&page=${page}`, { 'x-api-key': LD.key });
    const c = j.collections[name]; total = c.total; out.push(...c.rows); if (!c.rows.length) break;
  }
  return out;
}

/* ---------- ERPNext ---------- */
async function erpList(doctype, fields, filters) {
  const out = [], size = 500, auth = { Authorization: `token ${ERP.key}:${ERP.secret}` };
  for (let start = 0; start < 200_000; start += size) {
    const q = `${ERP.url}/api/resource/${encodeURIComponent(doctype)}?fields=${encodeURIComponent(JSON.stringify(fields))}&filters=${encodeURIComponent(JSON.stringify(filters || []))}&limit_start=${start}&limit_page_length=${size}&order_by=${encodeURIComponent('`tab' + doctype + '`.`creation` asc')}`;
    const rows = (await getJson(q, auth)).data || []; out.push(...rows); if (rows.length < size) break;
  }
  return out;
}
async function erpData() {
  const sub = [['docstatus', '=', 1]];
  const [opps, qs, sos, soq] = await Promise.all([
    erpList('Opportunity', ['name', 'party_name'], []),
    erpList('Quotation', ['name', 'quotation_to', 'party_name', 'opportunity', 'transaction_date', 'base_net_total'], sub),
    erpList('Sales Order', ['name', 'transaction_date', 'base_net_total'], sub),
    erpList('Sales Order', ['name', '`tabSales Order Item`.`prevdoc_docname` as qt'], sub)
  ]);
  const so = new Map(sos.map((x) => [x.name, { date: day(x.transaction_date), v: n(x.base_net_total), qts: new Set() }]));
  for (const r of soq) if (r.qt && so.has(r.name)) so.get(r.name).qts.add(r.qt);
  return { opps, qs, so };
}

/* ---------- cache: the Lead Desk is read at most every 5 minutes, ERPNext every 15 ---------- */
export const C = { ld: null, ldAt: 0, erp: null, erpAt: 0, erpErr: '', busy: null };
export async function load() {
  if (C.busy) return C.busy;
  C.busy = (async () => {
    try {
      if (!C.ld || Date.now() - C.ldAt > 5 * 60_000) {
        const [leads, rates, settings] = await Promise.all([ldCollection('leads'), ldCollection('exchangeRates').catch(() => []), ldCollection('settings').catch(() => [])]);
        C.ld = { leads, rates, fallback: (settings[0] || {}).fxFallback || {} }; C.ldAt = Date.now();
      }
      if (ERP.url && ERP.key && (!C.erp || Date.now() - C.erpAt > 15 * 60_000)) {
        try { C.erp = await erpData(); C.erpAt = Date.now(); C.erpErr = ''; } catch (x) { C.erpErr = x.message; log('ERPNext read failed:', x.message); }
      }
    } finally { C.busy = null; }
  })();
  return C.busy;
}

// INR per unit of a currency: the Lead Desk's latest rate, else its fallback table
export function inrRate(cur) {
  cur = s(cur).toUpperCase(); if (!cur || cur === 'INR') return 1;
  const r = ((C.ld && C.ld.rates) || []).find((x) => x.key === cur + '|latest'); if (r && r.rate > 0) return r.rate;
  return +((C.ld && C.ld.fallback) || {})[cur] || null;
}

// Google Ads accounts belong to one team each; Meta and LinkedIn spend is not split by team ("Group-wide").
export const TEAM_OF_ACCOUNT = [[/india/i, 'Domestic'], [/apac/i, 'APAC'], [/me export/i, 'UAE (Exports)'], [/gcc|uae/i, 'UAE'], [/usa/i, 'USA'], [/europe|\beu\b/i, 'Europe'], [/latam/i, 'LATAM']];
export const PLATFORM = { google: 'Google Ads', meta: 'Meta Ads', linkedin: 'LinkedIn Ads' };

// One fact per Lead Desk lead dated inside the range, with the ERPNext quotations and sales orders found for it.
// Shared by the medium table and every other report tab, so all of them count a lead the same way.
export function leadFacts(from, to) {
  const { leads } = C.ld, out = [], combos = new Map();
  // ERPNext lookups: quotation -> lead, via the lead's Quotation No, or its ERP/CRM Ref No / Deal No (an ERPNext CRM Deal, Lead or Opportunity)
  const E = C.erp, qBy = new Map(), qOfParty = new Map(), oppsOf = new Map(), soOfQ = new Map();
  if (E) {
    for (const q of E.qs) { qBy.set(q.name, q); for (const k of [/^(Lead|CRM Deal)$/.test(q.quotation_to) ? q.party_name : '', q.opportunity].filter(Boolean)) (qOfParty.get(k) || qOfParty.set(k, []).get(k)).push(q.name); }
    for (const o of E.opps) if (o.party_name) (oppsOf.get(o.party_name) || oppsOf.set(o.party_name, []).get(o.party_name)).push(o.name);
    for (const [name, x] of E.so) for (const q of x.qts) (soOfQ.get(q) || soOfQ.set(q, []).get(q)).push(name);
  }
  const usedSo = new Set();
  for (const l of leads) {
    const date = day(l.Date); if (!date) continue;
    const type = s(l['Source Medium']) || 'Other', team = s(l.Team) || '(no team)', medium = s(l.Source) || '(no source)';
    combos.set([type, team, medium].join('|'), [type, team, medium]);
    // ERPNext documents for this lead
    let quotes = [], sos = [];
    if (E) {
      const qn = new Set(s(l['Quotation No']).split(/[\s,;/]+/).filter((x) => qBy.has(x)));
      for (const ref of new Set([s(l['ERP/CRM Ref No']), s(l['Deal No'])].filter(Boolean))) { for (const q of qOfParty.get(ref) || []) qn.add(q); for (const opp of oppsOf.get(ref) || []) for (const q of qOfParty.get(opp) || []) qn.add(q); }
      quotes = [...qn].map((x) => qBy.get(x));
      sos = [...new Set(quotes.flatMap((q) => soOfQ.get(q.name) || []))].filter((x) => !usedSo.has(x));
      sos.forEach((x) => usedSo.add(x));
    }
    if (date < from || date > to) continue;   // ERP orders of leads outside the range were still marked as linked above
    const d = s(l.Disposition), sale = sos.length > 0 || isSale(l), quote = quotes.length > 0 || isQuote(l) || sale;
    out.push({
      l, date, type, team, medium, d, sale, quote,
      quote_value: quotes.length ? quotes.reduce((a, q) => a + n(q.base_net_total), 0) : n(l['Quote Value INR']),
      sales_value: sos.length ? sos.reduce((a, x) => a + E.so.get(x).v, 0) : n(l['Revenue INR'])
    });
  }
  return { facts: out, combos, usedSo, E };
}

function build(db, paid, from, to) {
  const rows = new Map();
  const add = (date, type, team, medium, f) => {
    const k = [date, type, team, medium].join('|');
    let o = rows.get(k); if (!o) rows.set(k, (o = { date, type, team, medium, spends: 0, leads: 0, rejected: 0, lost: 0, feedback_pending: 0, contact_established: 0, quotes: 0, quote_value: 0, sales: 0, sales_value: 0 }));
    for (const [x, v] of Object.entries(f)) o[x] += v;
  };
  const { facts, combos, usedSo, E } = leadFacts(from, to);
  for (const x of facts) {
    const l = x.l, d = x.d;
    add(x.date, x.type, x.team, x.medium, {
      leads: 1, rejected: isRej(l) ? 1 : 0, lost: isLost(l) ? 1 : 0,
      feedback_pending: !d || /feedback pending/i.test(d) ? 1 : 0, contact_established: /contact established/i.test(d) ? 1 : 0,
      quotes: x.quote ? 1 : 0, quote_value: x.quote_value, sales: x.sale ? 1 : 0, sales_value: x.sales_value
    });
  }
  // paid spends (INR) by platform and, for Google Ads, by team
  let fxMissing = new Set();
  for (const r of paid) {
    const rate = inrRate(r.currency); if (rate == null) { fxMissing.add(r.currency); continue; }
    const date = day(r.date instanceof Date ? r.date.toISOString() : r.date);
    const team = r.platform === 'google' ? (TEAM_OF_ACCOUNT.find(([re]) => re.test(r.account || '')) || [])[1] || 'Group-wide' : 'Group-wide';
    const medium = PLATFORM[r.platform] || r.platform;
    combos.set(['Paid', team, medium].join('|'), ['Paid', team, medium]);
    add(date, 'Paid', team, medium, { spends: n(r.spend) * rate });
  }
  // ERPNext sales orders in the range that no Lead Desk lead leads to
  const unmatched = {};   // per day: [orders, value], so the page can sum exactly the range it shows
  if (E) for (const [name, x] of E.so) if (!usedSo.has(name) && x.date >= from && x.date <= to) { const u = (unmatched[x.date] ||= [0, 0]); u[0]++; u[1] += Math.round(x.v); }
  const out = [...rows.values()].map((o) => { for (const k of ['spends', 'quote_value', 'sales_value']) o[k] = Math.round(o[k]); return o; });
  return { rows: out, combos: [...combos.values()], unmatched, fxMissing: [...fxMissing] };
}

export async function mediumDaily(db, from, to) {
  if (!LD.key) return { error: 'LEADDESK_KEY is not set in .env', rows: [] };
  await load();
  const paid = await db.collection('paid_rows').find({ siteId: cfg.siteId, date: { $gte: new Date(from + 'T00:00:00Z'), $lte: new Date(to + 'T00:00:00Z') } }, { projection: { _id: 0, platform: 1, account: 1, date: 1, currency: 1, spend: 1 } }).toArray();
  const b = build(db, paid, from, to);
  return {
    generatedAt: new Date(Math.max(C.ldAt, C.erpAt || 0)).toISOString(), currency: 'INR', rows: b.rows,
    sources: { leaddesk: { leads: C.ld.leads.length, at: new Date(C.ldAt).toISOString() }, erpnext: ERP.url ? { connected: !!C.erp, at: C.erpAt ? new Date(C.erpAt).toISOString() : null, error: C.erpErr || null, unmatchedByDay: b.unmatched } : null, fxMissing: b.fxMissing }
  };
}

export async function mediums() {
  if (!LD.key) return { mediums: [] };
  await load();
  const seen = new Map();
  for (const l of C.ld.leads) { const r = [s(l['Source Medium']) || 'Other', s(l.Team) || '(no team)', s(l.Source) || '(no source)']; seen.set(r.join('|'), r); }
  return { mediums: [...seen.values()].map(([type, team, medium]) => ({ type, team, medium })) };
}
