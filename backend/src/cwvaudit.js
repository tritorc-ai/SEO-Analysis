// Per-page Core Web Vitals issues: the failing Lighthouse audits of each page, kept compact (latest run per page and device only,
// in MongoDB "lighthouse_audits"), plus an on-demand test of one page through the PageSpeed Insights API.
import { cfg, log } from './config.js';

// metric audits are shown as numbers elsewhere; only the audits that explain them are listed as issues
const METRICS = new Set(['first-contentful-paint', 'largest-contentful-paint', 'cumulative-layout-shift', 'total-blocking-time', 'speed-index', 'interactive', 'max-potential-fid', 'first-meaningful-paint', 'interaction-to-next-paint', 'screenshot-thumbnails', 'final-screenshot', 'main-thread-tasks', 'network-requests', 'network-rtt', 'network-server-latency', 'metrics', 'diagnostics', 'resource-summary', 'script-treemap-data', 'largest-contentful-paint-element', 'layout-shift-elements', 'lcp-phases-insight', 'lcp-breakdown-insight', 'layout-shifts']);

// which part of the website code an audit points at (used by the code window to highlight the right lines)
const KIND = [
  [/image|lcp-lazy|prioritize-lcp|preload-lcp|offscreen|webp|modern-image|responsive|lcp-discovery|unsized|efficient-animated/, 'images'],
  [/layout-shift|cls-culprit|non-composited/, 'layout'],
  [/font/, 'fonts'],
  [/css|render-blocking|critical-request|network-dependency/, 'css'],
  [/javascript|script|third-part|main-thread|bootup|long-task|legacy|duplicated|mainthread|dom-size|unload|forced-reflow|interaction|inp/, 'scripts'],
  [/server-response|document-latency|redirect|uses-long-cache|cache-insight|text-compression|http2|uses-rel-preconnect/, 'server'],
  [/meta|title|canonical|hreflang|robots|crawlable|link-text|is-crawlable|structured|document-title|image-alt|tap-targets|font-size|viewport/, 'seo']
];
const kindOf = (id) => (KIND.find(([re]) => re.test(id)) || [0, 'other'])[1];
const plain = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim().slice(0, 600);
const short = (s, n = 160) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// table rows -> {what, bytes, ms}: a URL, an element snippet / selector, or whatever label the audit gives
function rowsOf(details, out = []) {
  if (!details || out.length >= 6) return out;
  if (details.type === 'list') { for (const it of details.items || []) rowsOf(it, out); return out; }
  if (!Array.isArray(details.items)) return out;
  for (const it of details.items) {
    if (out.length >= 6) break;
    const n = it.node || (it.element && it.element.type === 'node' ? it.element : null);
    const what = n ? (n.nodeLabel ? n.nodeLabel + ' · ' : '') + (n.snippet || n.selector || '') : it.url || it.source?.url || it.entity?.text || it.entity || it.label || it.groupLabel || it.phase || it.description || '';
    if (!what || typeof what !== 'string') continue;
    out.push({ what: short(what.replace(/^https?:\/\/(www\.)?tritorc\.com/, '')), bytes: Math.round(it.wastedBytes || it.transferSize || 0) || null, ms: Math.round(it.wastedMs || it.duration || it.blockingTime || it.mainThreadTime || it.timing || 0) || null });
  }
  return out;
}

export function compactAudits(lr) {
  const au = lr.audits || {}, seoIds = new Set((lr.categories?.seo?.auditRefs || []).map((r) => r.id)), out = [];
  for (const [id, a] of Object.entries(au)) {
    if (METRICS.has(id) || a.score == null || a.score >= 0.9) continue;
    if (!['metricSavings', 'numeric', 'binary'].includes(a.scoreDisplayMode)) continue;
    const ms = a.metricSavings || {}, imp = Object.keys(ms).filter((k) => ms[k] > 0);
    out.push({
      id, title: plain(a.title), desc: plain(a.description), value: short(a.displayValue || '', 80), score: a.score,
      cat: seoIds.has(id) ? 'seo' : 'perf', kind: seoIds.has(id) ? 'seo' : kindOf(id), impacts: imp,
      savingsMs: Math.round(a.details?.overallSavingsMs || ms.LCP || ms.FCP || ms.TBT || 0) || null,
      savingsBytes: Math.round(a.details?.overallSavingsBytes || 0) || null, items: rowsOf(a.details)
    });
  }
  out.sort((x, y) => (y.savingsMs || 0) - (x.savingsMs || 0) || x.score - y.score);
  const el = (k) => { const r = rowsOf(au[k]?.details); return r.length ? r : null; };
  // Lighthouse 13 keeps the LCP element and its phases in "lcp-breakdown-insight" (a list: a phase table, then the element node); older versions in "largest-contentful-paint-element"
  const bd = au['lcp-breakdown-insight']?.details?.items || [], node = bd.find((x) => x && x.type === 'node'), phT = bd.find((x) => x && x.type === 'table');
  const lcpElement = node ? [{ what: short((node.nodeLabel ? node.nodeLabel + ' · ' : '') + (node.snippet || node.selector || '')), bytes: null, ms: null }] : el('largest-contentful-paint-element');
  const phases = phT ? phT.items : au['largest-contentful-paint-element']?.details?.items?.[1]?.items || [];
  return { audits: out.slice(0, 40), lcpElement, shiftElements: el('layout-shifts') || el('layout-shift-elements'),
    lcpPhases: phases.slice(0, 4).map((p) => ({ phase: p.label || p.phase, ms: Math.round(p.duration || p.timing || 0) })).filter((p) => p.phase) };
}

export async function saveAudits(db, path, strategy, lr) {
  const c = lr.categories || {}, au = lr.audits || {};
  const doc = { siteId: cfg.siteId, path, strategy, runAt: new Date(), lighthouse: lr.lighthouseVersion, performance: c.performance ? Math.round(c.performance.score * 100) : null, seo: c.seo ? Math.round(c.seo.score * 100) : null,
    lcpMs: au['largest-contentful-paint']?.numericValue ?? null, cls: au['cumulative-layout-shift']?.numericValue ?? null, tbtMs: au['total-blocking-time']?.numericValue ?? null, fcpMs: au['first-contentful-paint']?.numericValue ?? null, ...compactAudits(lr) };
  await db.collection('lighthouse_audits').updateOne({ siteId: cfg.siteId, path, strategy }, { $set: doc }, { upsert: true });
  return doc;
}

export async function getAudits(db, path) {
  const q = { siteId: cfg.siteId };
  if (path) return db.collection('lighthouse_audits').find({ ...q, path }, { projection: { _id: 0 } }).toArray();
  // summary for every page: issue counts, and which issues appear on the most pages
  const docs = await db.collection('lighthouse_audits').find(q, { projection: { _id: 0, path: 1, strategy: 1, runAt: 1, performance: 1, 'audits.id': 1, 'audits.title': 1, 'audits.score': 1, 'audits.kind': 1 } }).toArray();
  const pages = {}, common = {};
  for (const d of docs) {
    (pages[d.path] ||= {})[d.strategy] = { n: (d.audits || []).length, bad: (d.audits || []).filter((a) => a.score < 0.5).length, at: d.runAt, perf: d.performance };
    for (const a of d.audits || []) { const c = (common[a.id] ||= { id: a.id, title: a.title, kind: a.kind, pages: new Set() }); c.pages.add(d.path); }
  }
  return { pages, common: Object.values(common).map((c) => ({ ...c, pages: c.pages.size })).sort((a, b) => b.pages - a.pages).slice(0, 15) };
}

// one page, now: both devices, so the dashboard can test a page without waiting for the weekly deep run
const busy = new Map(); let hour = { at: 0, n: 0 };
export async function testPage(db, path) {
  if (!/^\/[^\s]*$/.test(path) || path.length > 300) throw Object.assign(new Error('bad page path'), { status: 400 });
  if (Date.now() - hour.at > 3600e3) hour = { at: Date.now(), n: 0 };
  if (hour.n >= 40) throw Object.assign(new Error('Too many page tests this hour (40). Try again later.'), { status: 429 });
  if (busy.has(path)) return busy.get(path);
  hour.n++;
  const key = process.env.GOOGLE_API_KEY || process.env.PSI_API_KEY || '';
  const one = async (strategy) => {
    const api = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?category=performance&category=seo&strategy=' + strategy + '&url=' + encodeURIComponent(cfg.siteUrl + encodeURI(path)) + (key ? '&key=' + key : '');
    const r = await fetch(api, { signal: AbortSignal.timeout(120e3) }), d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw Object.assign(new Error('PageSpeed Insights: ' + (d.error?.message || r.status)), { status: 502 });
    return saveAudits(db, path, strategy, d.lighthouseResult);
  };
  const p = Promise.allSettled([one('mobile'), one('desktop')]).then((rs) => {
    const ok = rs.filter((x) => x.status === 'fulfilled').map((x) => x.value);
    if (!ok.length) throw rs[0].reason;
    log(`cwv test ${path}: ${ok.length} of 2 devices`);
    return ok;
  }).finally(() => busy.delete(path));
  busy.set(path, p);
  return p;
}
