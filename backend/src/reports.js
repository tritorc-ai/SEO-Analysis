// Report tabs of the Medium-wise report (Device, Campaign, Keyword, Landing page, Geography, Product, Industry, Funnel, Attribution, Time, ROI).
// Every number comes from a real source and nothing is invented:
//   Lead Desk + ERPNext  leads, rejections, contacts, quotes, sales (same classifier as the Medium table: leaddesk.js leadFacts)
//   ad platforms         impressions, clicks, spend, conversions per campaign and day (MongoDB "paid_rows", spend converted to INR)
//   GA4                  sessions, engagement and key events per day by device, geography, landing page, hour and touch (MongoDB "ga4_dim_daily")
// A tab only returns the columns its sources can really fill. Only totals leave this module: no names, e-mails or phone numbers.
import { cfg } from './config.js';
import { C, load, leadFacts, leaddeskReady, inrRate, TEAM_OF_ACCOUNT, PLATFORM, s, n, isRej, isLost } from './leaddesk.js';

const first = (v) => (Array.isArray(v) ? s(v[0]) : s(v).split(/\s*[,;\n]\s*/)[0] || '');
const txt = (v) => (Array.isArray(v) ? v.map(s).join(' ') : s(v));
const blank = (v, d = '(not recorded)') => s(v) || d;
const SUM = ['spends', 'impr', 'clicks', 'reach', 'lpv', 'conv', 'traffic', 'sess', 'engs', 'engsec', 'keyev', 'assist', 'leads', 'dup', 'spam', 'rejected', 'valid', 'pending', 'contact', 'mql', 'sql', 'rfq', 'quotes', 'qval', 'lost', 'sales', 'sval'];

// What one lead adds to each column. Definitions (also shown on the Funnel tab):
//  spam = Junk disposition or a rejection reason mentioning spam / junk / invalid / fake; dup = rejection reason "duplicate"
//  rejected = rejected, junk or unqualified for any other reason; valid = none of those
//  mql = valid lead graded A, B or C in the Lead Desk (not D, not ungraded), or already worked by sales; sql = valid lead the sales team has worked
//  (contact established, quoted, won or lost, or an RFQ source); rfq = valid and the customer asked for a quotation (RFQ / quote-form source) or a quote was sent
function leadCols(x) {
  const l = x.l, d = x.d, why = txt(l['Rejected Reason']);
  const spam = /junk/i.test(d) || /spam|junk|invalid|fake/i.test(why), dup = !spam && /duplicate/i.test(why), rej = !spam && !dup && isRej(l);
  const valid = !spam && !dup && !rej, contact = /contact established/i.test(d), lost = isLost(l);
  const rfqSrc = /rfq|get a quote|quote form/i.test(s(l.Source));
  const sql = valid && (contact || x.quote || x.sale || lost || rfqSrc), mql = valid && (/^[abc]$/i.test(s(l['ABC Lead Qualification'])) || sql), rfq = valid && (x.quote || x.sale || rfqSrc);
  return { leads: 1, spam: +spam, dup: +dup, rejected: +rej, valid: +valid, pending: !d || /feedback pending/i.test(d) ? 1 : 0, contact: +contact, mql: +mql, sql: +sql, rfq: +rfq, quotes: +x.quote, qval: x.quote_value, lost: +lost, sales: +x.sale, sval: x.sales_value };
}

// accumulates rows keyed by day + dimensions
function table() {
  const M = new Map();
  return {
    add(date, dims, f) {
      const k = date + '|' + Object.values(dims).join('|');
      let o = M.get(k); if (!o) M.set(k, (o = { date, ...dims }));
      for (const [c, v] of Object.entries(f)) if (v) o[c] = (o[c] || 0) + v;
    },
    out: () => [...M.values()].map((o) => { for (const c of ['spends', 'qval', 'sval']) if (o[c]) o[c] = Math.round(o[c]); return o; })
  };
}

const iso = (d) => d.toISOString().slice(0, 10);
async function paidRows(db, from, to, coll = 'paid_rows') {
  const rows = await db.collection(coll).find({ siteId: cfg.siteId, date: { $gte: new Date(from + 'T00:00:00Z'), $lte: new Date(to + 'T00:00:00Z') } }, { projection: { _id: 0 } }).toArray();
  let fxMissing = new Set();
  const out = [], skipped = [];
  for (const r of rows) {
    const rate = inrRate(r.currency); if (rate == null) { fxMissing.add(r.currency); skipped.push({ ...r, date: iso(r.date instanceof Date ? r.date : new Date(r.date)), inr: null }); continue; }
    out.push({ ...r, date: iso(r.date instanceof Date ? r.date : new Date(r.date)), inr: n(r.spend) * rate, platformLabel: PLATFORM[r.platform] || r.platform, team: r.platform === 'google' ? (TEAM_OF_ACCOUNT.find(([re]) => re.test(r.account || '')) || [])[1] || 'Group-wide' : 'Group-wide' });
  }
  return { rows: out, fxMissing: [...fxMissing], skipped };   // skipped: the rows without an exchange rate
}
// The same rows for other pages. Exchange rates come from the Lead Desk, so make sure they are loaded.
export async function paidInr(db, from, to) { if (leaddeskReady()) await load().catch(() => {}); return paidRows(db, from, to); }
async function ga4Rows(db, kind, from, to) {
  const docs = await db.collection('ga4_dim_daily').find({ siteId: cfg.siteId, kind, date: { $gte: new Date(from + 'T00:00:00Z'), $lte: new Date(to + 'T00:00:00Z') } }, { projection: { _id: 0, date: 1, rows: 1 } }).toArray();
  return docs.map((d) => ({ date: iso(d.date), rows: d.rows || [] }));
}
// the four GA4 numbers at the end of every stored row
const gaCols = (r) => { const k = r.length - 4; return { traffic: r[k], sess: r[k], engs: r[k + 1], engsec: r[k + 2], keyev: r[k + 3] }; };

export const REPORTS = ['device', 'campaign', 'keyword', 'creative', 'landing', 'geo', 'product', 'industry', 'funnel', 'attrib', 'time', 'roi'];

export async function reportDaily(db, report, from, to) {
  if (!REPORTS.includes(report)) return { error: 'unknown report', rows: [] };
  const needsCrm = !['device', 'landing', 'attrib', 'creative'].includes(report);
  const crmOnly = !['geo', 'time', 'campaign'].includes(report);   // these also have web-traffic / ad rows when the Lead Desk is unreachable
  const T = table(), src = {}, notes = [];
  let facts = [];
  if (needsCrm) {
    try {
      if (!leaddeskReady()) throw new Error('LEADDESK_KEY is not set in .env');
      await load(); facts = leadFacts(from, to).facts; src.leaddesk = { leads: facts.length, at: new Date(C.ldAt).toISOString() };
    } catch (e) { if (crmOnly) return { error: 'Lead Desk: ' + e.message, rows: [] }; notes.push('Lead Desk not reachable (' + e.message + '): only the web-traffic columns are filled'); }
  }

  if (report === 'device') {
    const dev = (v) => ({ desktop: 'Computer', mobile: 'Mobile', tablet: 'Tablet', 'smart tv': 'Smart TV' }[s(v).toLowerCase()] || blank(v));
    for (const d of await ga4Rows(db, 'device', from, to)) for (const r of d.rows) T.add(d.date, { type: r[0], team: r[1], device: dev(r[2]) }, gaCols(r));
    src.ga4 = true;
  } else if (report === 'landing') {
    for (const d of await ga4Rows(db, 'landing', from, to)) for (const r of d.rows) T.add(d.date, { type: r[0], page: blank(r[1]), srcmed: blank(r[2]) }, gaCols(r));
    src.ga4 = true;
  } else if (report === 'attrib') {
    for (const d of await ga4Rows(db, 'attrib', from, to)) for (const r of d.rows) {
      const k = { fts: blank(r[0], '(direct)'), ftm: blank(r[1], '(none)'), ftc: blank(r[2], '(not set)'), lns: blank(r[3], '(direct)'), lnm: blank(r[4], '(none)'), lc: blank(r[5], '(not set)') };
      const c = gaCols(r), same = k.fts === k.lns && k.ftm === k.lnm && k.ftc === k.lc;
      T.add(d.date, k, { sess: c.sess, engs: c.engs, engsec: c.engsec, keyev: c.keyev, assist: same ? 0 : c.sess });
    }
    src.ga4 = true;
  } else if (report === 'geo') {
    for (const d of await ga4Rows(db, 'geo', from, to)) for (const r of d.rows) T.add(d.date, { type: r[0], team: r[1], country: blank(r[2]), state: blank(r[3], '') }, { sess: gaCols(r).sess });
    for (const x of facts) { const c = leadCols(x); T.add(x.date, { type: x.type, team: x.team, country: blank(x.l.Country), state: s(x.l['India State']) }, pick(c, ['leads', 'rejected', 'contact', 'quotes', 'qval', 'sales', 'sval'])); }
    src.ga4 = true;
  } else if (report === 'time') {
    for (const d of await ga4Rows(db, 'hour', from, to)) for (const r of d.rows) T.add(d.date, { type: r[0], team: r[1], hour: r[2] }, { sess: gaCols(r).sess });
    for (const x of facts) { const c = leadCols(x); T.add(x.date, { type: x.type, team: x.team, hour: '(time not recorded)' }, pick(c, ['leads', 'rejected', 'contact', 'quotes', 'qval', 'sales', 'sval'])); }
    src.ga4 = true;
  } else if (report === 'product') {
    for (const x of facts) T.add(x.date, { type: x.type, team: x.team, category: blank(x.l['Main Category']), product: blank(s(x.l['Product Category']) || first(x.l['Product/Service'])), application: blank(x.l['Product Name'], '—') }, pick(leadCols(x), ['leads', 'rejected', 'contact', 'rfq', 'quotes', 'qval', 'sales', 'sval']));
  } else if (report === 'industry') {
    for (const x of facts) T.add(x.date, { type: x.type, team: x.team, industry: blank(x.l['Industry Type']), subind: blank(x.l['Customer Type']) }, pick(leadCols(x), ['leads', 'rejected', 'contact', 'rfq', 'quotes', 'qval', 'sales', 'sval']));
  } else if (report === 'keyword') {
    const camp = await campaignIndex(db, from, to);
    for (const x of facts) { const kw = first(x.l['Google Ad Keywords']); if (!kw) continue; const cp = camp.find(s(x.l['Ad Campaign ID'])); T.add(x.date, { team: x.team, keyword: kw.toLowerCase(), platform: cp ? cp.platform : 'Google Ads', campaign: cp ? cp.campaign : blank(x.l['Ad Campaign ID'], '') }, pick(leadCols(x), ['leads', 'rejected', 'contact', 'quotes', 'qval', 'sales', 'sval'])); }
    notes.push('Keyword rows come from the "Google Ad Keywords" field on each lead. Impressions, clicks and spend per keyword need the Google Ads search-term feed, which is not connected yet.');
  } else if (report === 'campaign') {
    const camp = await campaignIndex(db, from, to);
    src.paid = camp.rows.length;
    for (const r of camp.rows) T.add(r.date, { type: 'Paid', team: r.team, platform: r.platformLabel, campaign: r.campaign, objective: blank(r.type, '—') }, { impr: n(r.impressions), clicks: n(r.clicks), reach: n(r.reach), lpv: n(r.landing_page_views), conv: n(r.conversions), spends: r.inr });
    for (const x of facts) {
      const id = s(x.l['Ad Campaign ID']);
      if (!id) {   // almost no lead carries a campaign id: keep paid leads visible at platform + team level instead of dropping them
        if (x.type !== 'Paid') continue;
        const md = s(x.medium), pf = /google/i.test(md) ? 'Google Ads' : /meta|facebook|instagram/i.test(md) ? 'Meta Ads' : /linkedin/i.test(md) ? 'LinkedIn Ads' : null;
        T.add(x.date, { type: 'Paid', team: x.team, platform: pf || '(platform not recorded)', campaign: pf ? '(not tagged to a campaign)' : '(not tagged) · ' + (md || 'no medium'), objective: '—' }, pick(leadCols(x), ['leads', 'rejected', 'contact', 'quotes', 'qval', 'sales', 'sval']));
        continue;
      }
      const cp = camp.find(id), dims = cp ? { type: 'Paid', team: cp.team, platform: cp.platform, campaign: cp.campaign, objective: blank(cp.objective, '—') } : { type: x.type, team: x.team, platform: '(campaign not in the ad data)', campaign: id, objective: '—' };
      T.add(x.date, dims, pick(leadCols(x), ['leads', 'rejected', 'contact', 'quotes', 'qval', 'sales', 'sval']));
    }
    notes.push('Leads are matched to campaigns through the "Ad Campaign ID" field in the Lead Desk, which is almost never filled in. Paid leads without it are shown per platform and team as "(not tagged to a campaign)", using the lead\'s medium; paid leads whose medium names no ad platform are under "(platform not recorded)". Filling in Ad Campaign ID (or capturing the UTM campaign on the forms) would split these by campaign.');
    if (camp.fxMissing.length) notes.push('No exchange rate for ' + camp.fxMissing.join(', ') + ': that spend is left out');
  } else if (report === 'funnel' || report === 'roi') {
    const cols = report === 'funnel' ? ['leads', 'dup', 'spam', 'rejected', 'valid', 'pending', 'contact', 'mql', 'sql', 'rfq', 'quotes', 'qval', 'lost', 'sales', 'sval'] : ['leads', 'valid', 'rfq', 'quotes', 'qval', 'sales', 'sval'];
    const dim = (type, team, m) => (report === 'funnel' ? { type, team, medium: m } : { type, team, channel: m });
    for (const x of facts) T.add(x.date, dim(x.type, x.team, x.medium), pick(leadCols(x), cols));
    const pr = await paidRows(db, from, to);
    for (const r of pr.rows) T.add(r.date, dim('Paid', r.team, r.platformLabel), { spends: r.inr });
    if (pr.fxMissing.length) notes.push('No exchange rate for ' + pr.fxMissing.join(', ') + ': that spend is left out');
    src.paid = pr.rows.length;
  } else if (report === 'creative') {
    const ad = await paidRows(db, from, to, 'paid_ad_rows');
    for (const r of ad.rows) T.add(r.date, { team: r.team, creative: r.ad, platform: r.platformLabel, campaign: r.campaign, adset: blank(r.adset, '—') }, { impr: n(r.impressions), reach: n(r.reach), clicks: n(r.clicks), conv: n(r.conversions), spends: r.inr });
    src.paid = ad.rows.length;
    notes.push('Ad-level data is loaded for Meta Ads only. Google Ads and LinkedIn creatives are not connected yet, and the Lead Desk cannot tell which ad a lead came from, so this tab shows delivery and cost, not leads.');
    if (!ad.rows.length) notes.push('No ad rows yet: they load with the daily ingest (npm run ingest -- metaads).');
  }
  return { generatedAt: new Date().toISOString(), currency: 'INR', report, rows: T.out(), sources: src, notes };
}

const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));

// paid campaigns in range, findable by campaign id or name (to link Lead Desk leads that carry an "Ad Campaign ID")
async function campaignIndex(db, from, to) {
  const { rows, fxMissing } = await paidRows(db, from, to), by = new Map();
  for (const r of rows) {
    const c = { platform: r.platformLabel, campaign: r.campaign, team: r.team, objective: r.type };
    for (const k of [s(r.cid), s(r.campaign)]) if (k) by.set(k.toLowerCase(), c);
  }
  return { rows, fxMissing, find: (id) => (id ? by.get(s(id).toLowerCase()) : null) };
}
