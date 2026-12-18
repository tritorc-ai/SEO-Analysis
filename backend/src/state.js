// Rebuilds, from MongoDB, the exact data shape the dashboard uses (S.live + a few settings).
import { cfg } from './config.js';
import { sitemapPaths, normPath, groupOf } from './sitemap.js';

const iso = (d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
const latestBy = (arr, keyFn, dateFn) => {
  const m = new Map();
  for (const x of arr) { const k = keyFn(x); const cur = m.get(k); if (!cur || dateFn(x) > dateFn(cur)) m.set(k, x); }
  return m;
};

// Clarity only exposes the last 1-3 days per call, so history comes from the snapshots the job stored.
const CL_KEEP = ['sessions', 'botSessions', 'users', 'pagesPerSession', 'scrollDepth', 'totalTime', 'activeTime', 'deadClicks', 'rageClicks', 'quickbacks', 'excessiveScroll', 'scriptErrors', 'errorClicks'];
const pickKeys = (o) => Object.fromEntries(CL_KEEP.map((k) => [k, o[k]]));
export function buildClarity(snaps, pages) {
  if (!snaps.length) return null;
  const three = snaps.filter((s) => s.windowDays === 3), latest = three[three.length - 1] || null;
  const daily = snaps.filter((s) => s.windowDays === 1).slice(-60).map((s) => ({ date: iso(s.date), ...pickKeys(s) }));
  // one row per day with the behaviour of each device over the last 24 hours (history behind the device chart)
  const pc = (x) => (x ? x.sessionsPct : 0);
  const devDaily = snaps.filter((s) => s.windowDays === 1 && s.deviceBehaviour).map((s) => ({ date: iso(s.date), devices: s.deviceBehaviour.map((d) => ({ device: d.device, sessions: d.sessions, rage: pc(d.rageClicks), dead: pc(d.deadClicks), quick: pc(d.quickbacks) })) }));
  const maxD = pages.reduce((m, x) => Math.max(m, +new Date(x.date)), 0);
  const rows = pages.filter((x) => +new Date(x.date) === maxD).sort((a, b) => b.sessions - a.sessions).slice(0, 1000)
    .map(({ path, sessions, botSessions, users, scrollDepth, totalTime, activeTime, deadClicks, rageClicks, quickbacks, excessiveScroll, scriptErrors, errorClicks }) => ({ path, sessions, botSessions, users, scrollDepth, totalTime, activeTime, deadClicks, rageClicks, quickbacks, excessiveScroll, scriptErrors, errorClicks }));
  return {
    fetchedAt: latest ? latest.fetchedAt : null, date: latest ? iso(latest.date) : null,
    site: latest ? { ...pickKeys(latest), browsers: latest.browsers || [], devices: latest.devices || [], os: latest.os || [], countries: latest.countries || [], referrers: latest.referrers || [], popular: latest.popular || [] } : null,
    channels: latest ? latest.channels || [] : [], devDaily, daily, pages: rows
  };
}

export async function buildState(db) {
  const siteId = cfg.siteId, col = (n) => db.collection(n).find({ siteId });
  const [pages, ga4d, gscd, pm, qs, lh, cw, audits, issues, aud, syncs, site, upd, upm, clSnaps, clPages] = await Promise.all([
    col('pages').toArray(), col('ga4_daily').sort({ date: 1 }).toArray(), col('gsc_daily').sort({ date: 1 }).toArray(),
    col('page_metrics').toArray(), col('queries').toArray(), col('lighthouse_runs').toArray(), col('cwv_field').toArray(),
    col('page_audits').toArray(), col('issues').toArray(), col('audience_snapshots').sort({ windowEnd: -1 }).limit(1).toArray(),
    col('sync_log').toArray(), db.collection('sites').findOne({ siteId }),
    col('uptime_daily').toArray(), col('uptime_monitors').toArray(),
    col('clarity_snapshots').sort({ date: 1 }).toArray(), col('clarity_pages').toArray()
  ]);

  // daily
  const daily = {};
  for (const r of ga4d) {
    const o = (daily[iso(r.date)] = daily[iso(r.date)] || {});
    Object.assign(o, { users: r.users, newU: r.newUsers, sessions: r.sessions, eng: r.engagedSessions, engSec: r.engagementSeconds, keyEv: r.keyEvents, ch: r.channels || {} });
    const e = r.events || {};
    if (e.form_submit != null) o.sub = e.form_submit;
    if (e.quote_request != null) o.quote = e.quote_request;
    if (e.file_download != null) o.dl = e.file_download;
    if (e.whatsapp_click != null) o.wa = e.whatsapp_click;
    if (e.phone_click != null) o.ph = e.phone_click;
  }
  for (const r of gscd) { const o = (daily[iso(r.date)] = daily[iso(r.date)] || {}); Object.assign(o, { clicks: r.clicks, impr: r.impressions, posSum: r.positionSum }); }
  // uptime from UptimeRobot: the dashboard's uptime is upOk / upN, so a day's average uptime % is sent as upOk with upN = 100
  const upDay = {}; for (const r of upd) (upDay[iso(r.date)] ||= []).push(r.uptimePct);
  for (const [k, v] of Object.entries(upDay)) { const o = (daily[k] = daily[k] || {}); o.upOk = Math.round(v.reduce((a, b) => a + b, 0) / v.length * 1000) / 1000; o.upN = 100; }
  const sslDates = upm.map((m) => m.sslExpires).filter(Boolean).sort(), ssl = sslDates[0] || null;      // soonest certificate expiry

  // Microsoft Clarity: newest 3-day snapshot, the daily 24-hour snapshots (trend) and the newest per-page rows
  const clarity = buildClarity(clSnaps, clPages);

  // per-page lookups
  const pmLatest = (src) => latestBy(pm.filter((x) => x.source === src), (x) => x.path, (x) => +new Date(x.windowEnd));
  const gaM = pmLatest('ga4'), gscM = pmLatest('gsc');
  const gscAll = new Map(), gaAll = new Map(); // all windows per path, for the previous-period comparison
  for (const x of pm) { const mp = x.source === 'gsc' ? gscAll : x.source === 'ga4' ? gaAll : null; if (!mp) continue; const a = mp.get(x.path) || []; a.push(x); mp.set(x.path, a); }
  const lhM = latestBy(lh, (x) => x.path + '|' + x.strategy, (x) => +new Date(x.runAt));
  // Field data: our own real-user readings (source "rum") win over Google's CrUX when both exist.
  const pick = (scope, keyFn) => { const f = (src) => latestBy(cw.filter((x) => x.scope === scope && (x.source === 'rum') === src), keyFn, (x) => +new Date(x.fetchedAt)); const m = f(false); for (const [k, v] of f(true)) m.set(k, v); return m; };
  const urlCw = pick('url', (x) => x.path + '|' + x.formFactor);
  const originCw = pick('origin', (x) => x.formFactor);
  const auditM = latestBy(audits, (x) => x.path, (x) => x.runId);
  const cwOf = (x) => (x ? { lcp: x.lcpSeconds, inp: x.inpMs, cls: x.cls } : null);

  // Pages the dashboard should list: the ones with a record, plus every page that has search or crawl data, plus every page in the sitemap
  // (new pages have no traffic yet, so nothing else would ever add them). Extra pages show "no data" until the next sync or crawl.
  const known = new Set(pages.map((p) => normPath(p.path))), extra = new Map();
  const junk = (p) => !p || p[0] !== '/' || /[\s?#]|%20|^\/\)/.test(p) || p.length > 300;
  const addExtra = (path) => { if (junk(path)) return; const k = normPath(path); if (!known.has(k) && !extra.has(k)) extra.set(k, path); };
  for (const x of pm) addExtra(x.path);
  for (const a of audits) addExtra(a.path);
  for (const p of await sitemapPaths()) addExtra(p);
  const allPages = pages.concat([...extra.values()].map((path) => ({ path, group: groupOf(path), priority: 3, region: 'Global', title: null, targetKeyword: null, indexStatus: 'Not inspected' })));
  const outPages = {};
  for (const p of allPages) {
    const path = p.path, inReg = lhM.has(path + '|mobile') || lhM.has(path + '|desktop') || p.inRegistry;
    const o = {
      url: path, group: p.group || 'Corporate', pri: p.priority || 3, region: p.region || 'Global', title: p.title || '', kw: p.targetKeyword || '',
      chk: {}, lh: {}, cwv: {}, bl: {}, idx: p.indexStatus || 'Not inspected'
    };
    const a = auditM.get(path);
    if (a && a.scores) { o.chk = { ...a.scores }; if (!o.title && a.title) o.title = a.title; }
    if (a && a.signals) o.ai = a.signals;      // AEO / GEO check results from the crawler, shown on the AEO & GEO tab
    const lm = lhM.get(path + '|mobile'), ld = lhM.get(path + '|desktop');
    if (lm) o.lh.m = { p: lm.performance, s: lm.seo };
    if (ld) o.lh.d = { p: ld.performance, s: ld.seo };
    for (const [k, ff] of [['m', 'phone'], ['d', 'desktop']]) {
      const own = cwOf(urlCw.get(path + '|' + ff));
      if (own) o.cwv[k] = own;
      else if (inReg && originCw.get(ff)) o.cwv[k] = { o: 1, ...cwOf(originCw.get(ff)) };
    }
    const g = gaM.get(path); if (g && g.sessions != null) o.ga = { s: g.sessions, eng: g.engagedSessions, views: g.views, org: g.organicSessions, paid: g.paidSessions, ...(g.formSubmits != null ? { sub: g.formSubmits } : {}) };
    const s = gscM.get(path); if (s && s.clicks != null) o.gsc = { c: s.clicks, i: s.impressions, ps: s.positionSum };
    const hist = (gscAll.get(path) || []).filter((x) => s && +new Date(x.windowEnd) < +new Date(s.windowEnd)).sort((x, y) => +new Date(y.windowEnd) - +new Date(x.windowEnd))[0];
    if (hist) o.gscp = { c: hist.clicks, i: hist.impressions, ps: hist.positionSum };
    const gHist = (gaAll.get(path) || []).filter((x) => g && +new Date(x.windowEnd) < +new Date(g.windowEnd)).sort((x, y) => +new Date(y.windowEnd) - +new Date(x.windowEnd))[0];
    if (gHist && gHist.sessions != null) o.gap = { s: gHist.sessions, eng: gHist.engagedSessions };
    outPages[path] = o;
  }

  // queries: latest window only
  const qMax = qs.reduce((m, x) => Math.max(m, +new Date(x.windowEnd)), 0);
  const queries = qs.filter((x) => +new Date(x.windowEnd) === qMax).map((x) => ({ q: x.query, page: x.path, c: x.clicks, i: x.impressions, p: x.position }));

  const outIssues = issues.map((x) => ({ id: x.issueKey, url: x.path, type: x.type, sev: x.severity, first: iso(x.firstSeen), last: iso(x.lastSeen), status: x.status, owner: x.owner, evidence: x.evidence, fix: x.fix }));
  const mix = aud[0] ? { device: aud[0].device, country: aud[0].country } : null;

  const reg = Object.values(outPages).filter((p) => p.lh.m || p.lh.d).sort((a, b) => a.pri - b.pri).map((p) => `${p.url}, ${p.group}, ${p.pri}`).join('\n');
  const lastSync = {}; for (const s of syncs.filter((x) => x.status !== 'error' && !['init', 'crawllog'].includes(x.source))) { const t = +new Date(s.finishedAt); if (!lastSync[s.source] || t > +new Date(lastSync[s.source])) lastSync[s.source] = new Date(s.finishedAt).toISOString(); }

  return {
    source: 'mongodb', generatedAt: new Date().toISOString(), site: site?.url || cfg.siteUrl, brand: site?.brandTerms || 'tritorc', reg, lastSync,
    counts: { days: Object.keys(daily).length, pages: allPages.length, queries: queries.length, issues: outIssues.length },
    live: { daily, pages: outPages, queries, issues: outIssues, bl: null, mix, ssl, clarity }
  };
}
