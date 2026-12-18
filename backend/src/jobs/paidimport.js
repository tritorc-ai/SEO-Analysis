// Import a daily campaign report exported from an ad platform (CSV or the tab-separated "Excel .csv" Google Ads offers) into "paid_rows".
// Use it when a platform's API or the Google Ads sheet script is not feeding the dashboard.
//
//   node --env-file=.env src/jobs/paidimport.js <file> [google|meta|linkedin] [--dry]
//
// Google Ads: Reports > Predefined reports (or a campaign table) > segment by Day > columns Day, Campaign, Campaign ID,
//   Account (and Customer ID or Currency if you can), Impressions, Clicks, Cost, Conversions > Download > .csv
// Meta: Ads Reporting > Breakdown "Day" > level Campaign > Export > CSV (Day, Campaign name, Amount spent, Impressions, Reach, Link clicks, Results)
// Running it twice with the same file is safe: rows are matched on date + platform + account + campaign id.
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { cfg, dayDate } from '../config.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ALIAS = {
  date: ['day', 'date', 'reporting starts', 'segments date'],
  account: ['account', 'account name', 'customer name', 'descriptive name'],
  customer: ['customer id', 'account id', 'customer'],
  cid: ['campaign id', 'campaign id '],
  campaign: ['campaign', 'campaign name'],
  type: ['campaign type', 'campaign type ', 'objective'],
  currency: ['currency code', 'currency'],
  impressions: ['impr', 'impressions'],
  clicks: ['clicks', 'link clicks', 'clicks all'],
  spend: ['cost', 'amount spent', 'spend', 'cost inr'],
  conversions: ['conversions', 'results', 'all conv'],
  reach: ['reach']
};

export function parseTable(text) {
  text = text.replace(/^﻿/, '');
  const delim = (text.split('\n')[1] || text.split('\n')[0]).split('\t').length > 2 ? '\t' : ',';
  const rows = []; let cur = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { cur.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; cur.push(f); f = ''; if (cur.some((x) => x.trim() !== '')) rows.push(cur); cur = []; }
    else f += ch;
  }
  if (f !== '' || cur.length) { cur.push(f); if (cur.some((x) => x.trim() !== '')) rows.push(cur); }
  return rows;
}

const toNum = (v) => { const s = String(v ?? '').replace(/[^0-9.\-]/g, ''); if (s === '' || s === '-' || s === '--') return 0; const n = Number(s); return Number.isFinite(n) ? n : 0; };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function toYmd(v) {
  const s = String(v || '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{4})\/(\d{2})\/(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\w{3})\w*\s+(\d{1,2}),\s*(\d{4})$/)) && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, '0')}-${m[2].padStart(2, '0')}`; // Dec 3, 2026
  if ((m = s.match(/^(\d{1,2})\s+(\w{3})\w*\s+(\d{4})$/)) && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`; // 3 Dec 2026
  if ((m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; // dd/mm/yyyy (India)
  return null;
}

// Turn the table into row objects: find the header row (it is not always the first line: Google Ads puts a title and a date range above it)
export function readReport(text) {
  const t = parseTable(text);
  let h = -1, col = {};
  for (let i = 0; i < Math.min(t.length, 12); i++) {
    const heads = t[i].map(norm), c = {};
    for (const [k, names] of Object.entries(ALIAS)) { const at = heads.findIndex((x) => names.map(norm).includes(x) || (k === 'spend' && /^(cost|amount spent)/.test(x))); if (at >= 0) c[k] = at; }
    if (c.date != null && c.campaign != null && c.spend != null) { h = i; col = c; break; }
  }
  if (h < 0) throw new Error('No header row with Day, Campaign and Cost (or Amount spent) was found in the first lines of the file.');
  const out = [], skipped = [];
  for (const r of t.slice(h + 1)) {
    const date = toYmd(r[col.date]);
    if (!date) { if (r.join('').trim() && !/^total/i.test(String(r[0]).trim())) skipped.push(String(r[0]).slice(0, 40)); continue; }
    const g = (k) => (col[k] == null ? '' : String(r[col[k]] ?? '').trim());
    out.push({ date, account: g('account'), customer: g('customer'), cid: g('cid'), campaign: g('campaign'), type: g('type'), currency: g('currency'), impressions: toNum(g('impressions')), clicks: toNum(g('clicks')), spend: toNum(g('spend')), conversions: toNum(g('conversions')), reach: col.reach == null ? null : toNum(g('reach')) });
  }
  return { rows: out, skipped, columns: Object.keys(col) };
}

export async function importPaid(db, file, platform = 'google', dry = false) {
  const buf = fs.readFileSync(file);
  const text = buf[0] === 0xFF && buf[1] === 0xFE ? buf.toString('utf16le') : buf.toString('utf8');
  const { rows, skipped, columns } = readReport(text);
  if (!rows.length) throw new Error('The file has a header but no data rows with a recognisable date.');
  const col = db.collection('paid_rows'), siteId = cfg.siteId;
  // Reuse the exact account label and campaign id the live feeds already store, so the import updates those rows instead of duplicating them
  const known = await col.aggregate([{ $match: { siteId, platform } }, { $group: { _id: { a: '$account', c: '$campaign' }, cid: { $first: '$cid' }, cur: { $first: '$currency' } } }]).toArray();
  const accounts = [...new Set(known.map((k) => k._id.a))], byName = Object.fromEntries(known.map((k) => [norm(k._id.c), k]));
  const acct = (r) => {
    const nm = norm(r.account), hit = accounts.find((a) => nm && norm(a.split(' · ')[0]) === nm) || accounts.find((a) => r.customer && a.replace(/\D/g, '').endsWith(r.customer.replace(/\D/g, '')));
    if (hit) return hit;
    const id = r.customer.replace(/\D/g, ''), fid = id.length === 10 ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id;
    return `${r.account || (platform === 'google' ? 'Google Ads' : platform)}${fid ? ' · ' + fid : ''}`;
  };
  const now = new Date(), ops = []; let noId = 0;
  for (const r of rows) {
    const k = byName[norm(r.campaign)]; let cid = r.cid.replace(/\D/g, '') || (k && k.cid) || ''; if (!cid) { cid = 'name:' + norm(r.campaign).replace(/ /g, '-').slice(0, 60); noId++; }
    const doc = { platform, cid, date: r.date, account: acct(r), campaign: r.campaign || '(unnamed)', type: r.type || null, currency: r.currency || (k && k.cur) || null, impressions: r.impressions, clicks: r.clicks, spend: r.spend, reach: r.reach, landing_page_views: null, conversions: r.conversions, lead_form_submissions: 0 };
    ops.push({ updateOne: { filter: { siteId, date: dayDate(r.date), platform, account: doc.account, cid }, update: { $set: { ...doc, date: dayDate(r.date), siteId, fetchedAt: now, imported: true } }, upsert: true } });
  }
  const dates = rows.map((r) => r.date).sort();
  const sum = `${rows.length} rows, ${dates[0]} to ${dates.at(-1)}, spend ${Math.round(rows.reduce((s, r) => s + r.spend, 0)).toLocaleString('en-IN')}, ${new Set(rows.map((r) => r.campaign)).size} campaigns` + (noId ? `; ${noId} rows had no campaign id (matched on name)` : '') + (skipped.length ? `; ${skipped.length} lines skipped` : '');
  if (!dry) { await col.createIndex({ siteId: 1, date: 1, platform: 1, account: 1, cid: 1 }, { unique: true }).catch(() => {}); for (let i = 0; i < ops.length; i += 1000) await col.bulkWrite(ops.slice(i, i + 1000), { ordered: false }); }
  return { summary: sum, columns, dry };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('jobs/paidimport.js')) {
  const [file, p, flag] = process.argv.slice(2).filter(Boolean), dry = process.argv.includes('--dry');
  const platform = ['google', 'meta', 'linkedin'].includes(p) ? p : 'google';
  if (!file || file.startsWith('--')) { console.log('usage: node --env-file=.env src/jobs/paidimport.js <file.csv> [google|meta|linkedin] [--dry]'); process.exit(1); }
  const c = await MongoClient.connect(process.env.MONGODB_URI);
  try { const r = await importPaid(c.db(cfg.dbName || 'tritorc_seo'), file, platform, dry); console.log((dry ? 'DRY RUN (nothing written): ' : 'Imported: ') + r.summary + '\ncolumns used: ' + r.columns.join(', ')); }
  catch (e) { console.error('Import failed:', e.message); process.exitCode = 1; }
  await c.close();
}
