// Lighthouse via the PageSpeed Insights API. Every run is stored (history), 4 requests at a time.
import { cfg, log } from '../config.js';
import { needKey, sleep } from './google.js';
import { saveAudits } from '../cwvaudit.js';

// Pages to test: the registry, plus a rotating batch of other pages that get visits (>= PSI_MIN_SESSIONS in the latest GA4 28-day window).
// The batch (PSI_MAX_EXTRA pages per run) takes pages never tested first (busiest first), then the oldest-tested, so every run moves on.
// Skips file-like URLs (.bak, .pdf ...). PSI_SKIP_REGISTRY=1 tests only that batch. Pages with a Lighthouse result also get the
// site-wide field-data fallback in the dashboard.
export async function psiPages(db, minSessions = Number(process.env.PSI_MIN_SESSIONS || 1), maxExtra = Number(process.env.PSI_MAX_EXTRA || 200)) {
  const siteId = cfg.siteId;
  const registry = await db.collection('pages').find({ siteId, inRegistry: true }).project({ path: 1 }).toArray();
  const have = new Set(registry.map((p) => p.path));
  const rows = await db.collection('page_metrics').aggregate([
    { $match: { siteId, source: 'ga4' } }, { $sort: { windowEnd: -1 } }, { $group: { _id: '$path', s: { $first: '$sessions' } } }
  ]).toArray();
  const last = new Map((await db.collection('lighthouse_runs').aggregate([{ $match: { siteId } }, { $group: { _id: '$path', at: { $max: '$runAt' } } }]).toArray()).map((r) => [r._id, +new Date(r.at)]));
  const cand = rows.filter((r) => r._id && r._id.startsWith('/') && !have.has(r._id) && (r.s || 0) >= minSessions && !/\.(?!html?$)[a-z0-9]{2,5}$/i.test(r._id));
  const never = cand.filter((r) => !last.has(r._id)).sort((a, b) => b.s - a.s);
  const old = cand.filter((r) => last.has(r._id)).sort((a, b) => last.get(a._id) - last.get(b._id));
  const extra = [...never, ...old].slice(0, maxExtra).map((r) => ({ path: r._id }));
  return { registry, extra, untested: never.length };
}

export async function runPsi(db) {
  const key = needKey(), siteId = cfg.siteId;
  const { registry, extra, untested } = await psiPages(db);
  if (!registry.length) throw new Error('no registry pages: run "node src/ingest.js init" first');
  const pages = process.env.PSI_SKIP_REGISTRY === '1' ? extra : [...registry, ...extra];
  log(`psi: ${process.env.PSI_SKIP_REGISTRY === '1' ? 0 : registry.length} registry pages + ${extra.length} other pages (${untested} other pages untested before this run)`);
  const jobs = pages.flatMap((p) => ['mobile', 'desktop'].map((s) => [p.path, s]));
  let i = 0, ok = 0, fail = 0, lastErr = '';
  const one = async ([path, strategy]) => {
    const api = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?category=performance&category=seo&strategy=' + strategy + '&url=' + encodeURIComponent(cfg.siteUrl + encodeURI(path)) + '&key=' + key;
    for (let a = 0; a < 2; a++) {
      try {
        const r = await fetch(api), d = await r.json();
        if (!r.ok || d.error) throw new Error(d.error?.message || r.status);
        const c = d.lighthouseResult.categories, au = d.lighthouseResult.audits;
        await db.collection('lighthouse_runs').insertOne({ siteId, path, strategy, runAt: new Date(), performance: Math.round(c.performance.score * 100), seo: Math.round(c.seo.score * 100), lcpMs: au['largest-contentful-paint']?.numericValue ?? null, cls: au['cumulative-layout-shift']?.numericValue ?? null, tbtMs: au['total-blocking-time']?.numericValue ?? null });
        await saveAudits(db, path, strategy, d.lighthouseResult);   // the failing audits behind the score, latest run only (Core Web Vitals > page issues)
        ok++; return;
      } catch (e) { lastErr = String(e.message || e); if (a) fail++; else await sleep(2000); }
    }
  };
  const worker = async () => { while (i < jobs.length) { const j = jobs[i++]; await one(j); if ((ok + fail) % 25 === 0) log(`psi ${ok + fail}/${jobs.length}`); } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (ok === 0) throw new Error(lastErr || 'all requests failed');
  return `${ok} runs stored` + (fail ? `, ${fail} failed (last: ${lastErr})` : '');
}
