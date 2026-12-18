// Microsoft Clarity: session behaviour (rage clicks, dead clicks, quick-backs, scroll depth, engagement time) for the whole site,
// each traffic channel and each page, plus device / browser / OS / country mix and top referrers.
// Uses the Clarity data-export API with a project API token (CLARITY_API_TOKEN). The token is never logged.
// Limits: 10 calls per project per day and only the last 1-3 days per call. One run uses 3 calls (5 on the first run of a day: the 24-hour snapshot and its per-device split) and runs are
// at least CLARITY_MIN_HOURS apart, so the daily budget is never exceeded (day total: 5 + 3 calls with the default 12 hours). History accumulates in MongoDB.
// Stored: "clarity_snapshots" (one per window and day: site totals + mixes + channels) and "clarity_pages" (one row per page and day).
import { cfg, ymd, dayDate, log } from '../config.js';

const API = 'https://www.clarity.ms/export-data/api/v1/project-live-insights';
const COUNT_METRICS = { DeadClickCount: 'deadClicks', RageClickCount: 'rageClicks', QuickbackClick: 'quickbacks', ExcessiveScroll: 'excessiveScroll', ScriptErrorCount: 'scriptErrors', ErrorClickCount: 'errorClicks' };
const num = (v) => { const x = +v; return Number.isFinite(x) ? x : null; };
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

export async function clarityGet(token, params, f = fetch) {
  const r = await f(API + '?' + new URLSearchParams(params), { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (r.status === 401 || r.status === 403) throw new Error('Clarity: the API token was rejected (HTTP ' + r.status + '). Generate a new one under Settings > Data export.');
  if (r.status === 429) throw new Error('Clarity: daily limit of 10 API calls reached; the next run will retry.');
  if (!r.ok) throw new Error('Clarity: HTTP ' + r.status);
  const d = await r.json().catch(() => null);
  if (!Array.isArray(d)) throw new Error('Clarity: unexpected response');
  return d;
}

// One block of metrics -> { sessions, bots, users, ... }. `row(metric)` picks the matching information row (whole site, a channel or a URL).
export function summarise(metrics, pick = (info) => info[0]) {
  const by = Object.fromEntries(metrics.map((m) => [m.metricName, m.information || []]));
  const t = pick(by.Traffic || []) || {}, e = pick(by.EngagementTime || []) || {}, s = pick(by.ScrollDepth || []) || {};
  const out = { sessions: num(t.totalSessionCount) ?? 0, botSessions: num(t.totalBotSessionCount) ?? 0, users: num(t.distinctUserCount) ?? 0,
    pagesPerSession: r2(num(t.pagesPerSessionPercentage)), scrollDepth: r2(num(s.averageScrollDepth)), totalTime: num(e.totalTime), activeTime: num(e.activeTime) };
  for (const [name, key] of Object.entries(COUNT_METRICS)) {
    const x = pick(by[name] || []) || {};
    out[key] = { sessionsPct: r2(num(x.sessionsWithMetricPercentage)) ?? 0, pageViews: num(x.pagesViews) ?? 0, total: num(x.subTotal) ?? 0 };
  }
  return out;
}

const top = (arr, n, key = 'name', val = 'sessionsCount') => (arr || []).slice(0, n).map((x) => ({ name: x[key], sessions: num(x[val]) ?? 0 }));
const listOf = (metrics, name) => (metrics.find((m) => m.metricName === name) || {}).information || [];

export function overallSnapshot(metrics) {
  return { ...summarise(metrics), browsers: top(listOf(metrics, 'Browser'), 8), devices: top(listOf(metrics, 'Device'), 5), os: top(listOf(metrics, 'OS'), 8),
    countries: top(listOf(metrics, 'Country'), 10), referrers: top(listOf(metrics, 'ReferrerUrl'), 10), popular: top(listOf(metrics, 'PopularPages'), 10, 'url', 'visitsCount') };
}

// Behaviour split by one Clarity dimension (Channel, Device): one summary row per value.
function dimRows(metrics, dim) {
  return listOf(metrics, 'Traffic').map((t) => ({ name: t[dim] || 'Unknown', ...summarise(metrics, (info) => info.find((x) => x[dim] === t[dim])) })).filter((c) => c.sessions > 0);
}
export const channelRows = (metrics) => dimRows(metrics, 'Channel').map(({ name, ...r }) => ({ channel: name, ...r }));
export const deviceRows = (metrics) => dimRows(metrics, 'Device').map(({ name, ...r }) => ({ device: name, ...r }));

// Pages: only this site's pages; query strings and fragments are dropped and rows for the same page are merged.
export function pageRows(metrics, siteHost) {
  const merged = new Map();
  const norm = (u) => { try { const x = new URL(u); if (x.hostname.replace(/^www\./, '') !== siteHost) return null; return (x.pathname.replace(/\/+$/, '') || '/'); } catch { return null; } };
  const w = (a, b) => (a || 0) + (b || 0);
  for (const t of listOf(metrics, 'Traffic')) {
    const path = norm(t.Url); if (!path || !(t.totalSessionCount > 0)) continue;
    const row = merged.get(path) || { path, sessions: 0, botSessions: 0, users: 0, ppsSum: 0, _scroll: 0, _scrollW: 0, _time: 0, _active: 0 };
    row.sessions = w(row.sessions, t.totalSessionCount); row.botSessions = w(row.botSessions, t.totalBotSessionCount); row.users = w(row.users, t.distinctUserCount);
    merged.set(path, row);
  }
  const each = (name, fn) => { for (const x of listOf(metrics, name)) { const path = norm(x.Url), row = path && merged.get(path); if (row) fn(row, x); } };
  for (const [name, key] of Object.entries(COUNT_METRICS)) each(name, (row, x) => { const c = (row[key] ||= { sessionsWith: 0, pageViews: 0, total: 0 }); c.sessionsWith += (num(x.sessionsCount) || 0) * (num(x.sessionsWithMetricPercentage) || 0) / 100; c.pageViews += num(x.pagesViews) || 0; c.total += num(x.subTotal) || 0; });
  each('ScrollDepth', (row, x) => { const s = (merged.get(norm(x.Url)).sessions || 1); row._scroll += (num(x.averageScrollDepth) || 0) * s; row._scrollW += s; });
  each('EngagementTime', (row, x) => { row._time += (num(x.totalTime) || 0); row._active += (num(x.activeTime) || 0); row._n = (row._n || 0) + 1; });
  return [...merged.values()].map((r) => {
    const o = { path: r.path, sessions: r.sessions, botSessions: r.botSessions, users: r.users, scrollDepth: r.sessions && r._scrollW ? r2(r._scroll / r._scrollW) : null,
      totalTime: r._n ? Math.round(r._time / r._n) : null, activeTime: r._n ? Math.round(r._active / r._n) : null };
    for (const key of Object.values(COUNT_METRICS)) { const c = r[key] || { sessionsWith: 0, pageViews: 0, total: 0 }; o[key] = { sessionsPct: r.sessions ? r2(c.sessionsWith / r.sessions * 100) : 0, pageViews: c.pageViews, total: c.total }; }
    return o;
  }).sort((a, b) => b.sessions - a.sessions);
}

// Clarity can only answer "the last N days" (N = 1, 2 or 3), never a past day. A shorter window lies inside a longer one, so the day
// that is in the 2-day window but not in the 1-day window is the difference of the two (and 3-day minus 2-day for the day before).
// Counts subtract directly; averages are re-weighted by sessions. Distinct users cannot be subtracted, so they stay empty for derived days.
const COUNT_KEYS = Object.values(COUNT_METRICS), AVG_KEYS = ['pagesPerSession', 'scrollDepth', 'totalTime', 'activeTime'];
export function subtractSummary(a, b) {                          // a = longer window, b = the shorter window inside it
  const S = a.sessions - (b ? b.sessions : 0); if (!(S > 0)) return null;
  const bs = b || { sessions: 0, botSessions: 0 }, out = { sessions: S, botSessions: Math.max(0, a.botSessions - bs.botSessions), users: null };
  for (const k of AVG_KEYS) out[k] = a[k] == null ? null : r2(Math.max(0, (a[k] * a.sessions - (bs[k] || 0) * bs.sessions) / S));
  for (const k of COUNT_KEYS) { const x = a[k], y = bs[k] || { sessionsPct: 0, pageViews: 0, total: 0 };
    out[k] = { sessionsPct: r2(Math.max(0, (x.sessionsPct * a.sessions - y.sessionsPct * bs.sessions) / S)), pageViews: Math.max(0, x.pageViews - y.pageViews), total: Math.max(0, x.total - y.total) }; }
  return out;
}
export function subtractDevices(long, short) {
  const by = new Map((short || []).map((d) => [d.device, d]));
  return long.map((d) => { const { device, ...rest } = d, s = subtractSummary(rest, by.get(device)); return s && { device, ...s }; }).filter(Boolean);
}

// Clarity's daily limit, counted per UTC day in "clarity_usage" so that no run (scheduled or manual) can go over it.
async function useCalls(db, siteId, today, n) { await db.collection('clarity_usage').updateOne({ siteId, date: today }, { $inc: { calls: n } }, { upsert: true }); }
async function callsUsed(db, siteId, today) { const u = await db.collection('clarity_usage').findOne({ siteId, date: today }); return u ? u.calls || 0 : 0; }

// One-off: fills in the two days before today from the 1-, 2- and 3-day windows (6 calls: site totals and per-device split for each window).
// Run it once with: npm run ingest -- claritybackfill. Days that already have a stored snapshot are left alone.
export async function runClarityBackfill(db, f = fetch, now = new Date()) {
  if (!cfg.clarity.token) throw new Error('CLARITY_API_TOKEN is not set in .env');
  const siteId = cfg.siteId, today = ymd(now), used = await callsUsed(db, siteId, today);
  if (used + 6 > cfg.clarity.dailyCalls) return { skipped: true, msg: `backfill needs 6 Clarity calls but ${used} of ${cfg.clarity.dailyCalls} were already used today (UTC); run it again tomorrow` };
  const get = async (p) => { await useCalls(db, siteId, today, 1); return clarityGet(cfg.clarity.token, p, f); };
  const win = {};
  for (const n of [1, 2, 3]) win[n] = { o: overallSnapshot(await get({ numOfDays: String(n) })), d: deviceRows(await get({ numOfDays: String(n), dimension1: 'Device' })) };
  const col = db.collection('clarity_snapshots'), saved = [];
  const put = async (offset, o, d, overwrite) => {
    if (!o) return;                                                 // the longer window held no extra sessions
    const date = dayDate(ymd(new Date(now - offset * 864e5))), q = { siteId, windowDays: 1, date };
    const have = await col.findOne(q, { projection: { deviceBehaviour: 1 } });
    if (have && have.deviceBehaviour && !overwrite) return;
    await col.updateOne(q, { $set: { ...q, fetchedAt: now, ...o, deviceBehaviour: d, ...(offset ? { derived: true } : {}) } }, { upsert: true }); saved.push(ymd(date));
  };
  await put(0, win[1].o, win[1].d, true);                           // today = the exact last 24 hours
  const mix = (o) => { const { browsers, devices, os, countries, referrers, popular, ...sum } = o; return sum; };
  await put(1, subtractSummary(mix(win[2].o), mix(win[1].o)), subtractDevices(win[2].d, win[1].d), false);
  await put(2, subtractSummary(mix(win[3].o), mix(win[2].o)), subtractDevices(win[3].d, win[2].d), false);
  return { skipped: true, msg: `backfilled ${saved.length} daily snapshot(s): ${saved.join(', ') || 'none (already stored)'}` };
}

export async function runClarity(db, f = fetch, now = new Date()) {
  if (!cfg.clarity.token) throw new Error('CLARITY_API_TOKEN is not set in .env (Clarity > Settings > Data export > Generate new API token)');
  const siteId = cfg.siteId, today = ymd(now), host = new URL(cfg.siteUrl).hostname.replace(/^www\./, '');
  // the API allows 10 calls a day: a full run only happens every CLARITY_MIN_HOURS
  const last = await db.collection('sync_log').find({ siteId, source: 'clarity', status: 'ok' }).sort({ finishedAt: -1 }).limit(1).next();
  const today1 = await db.collection('clarity_snapshots').findOne({ siteId, windowDays: 1, date: dayDate(today) }, { projection: { deviceBehaviour: 1 } });
  const full = !last || !today1 || now - new Date(last.finishedAt) >= cfg.clarity.minHours * 36e5;
  const get = async (p) => { await useCalls(db, siteId, today, 1); return clarityGet(cfg.clarity.token, p, f); };
  const daily = (extra) => db.collection('clarity_snapshots').updateOne({ siteId, windowDays: 1, date: dayDate(today) }, { $set: { siteId, windowDays: 1, date: dayDate(today), fetchedAt: now, ...extra } }, { upsert: true });
  const needDevice = !today1 || !today1.deviceBehaviour;       // the per-device split of the last 24 hours is stored once a day: it is the daily history behind the device chart
  const planned = full ? 3 + (today1 ? (needDevice ? 1 : 0) : 2) : 1, used = await callsUsed(db, siteId, today);
  if ((full || needDevice) && used + planned > cfg.clarity.dailyCalls) return { skipped: true, msg: `skipped: this run needs ${planned} Clarity calls but ${used} of ${cfg.clarity.dailyCalls} were already used today (UTC)` };
  if (!full && !needDevice) return { skipped: true, msg: `skipped: last run ${new Date(last.finishedAt).toISOString().slice(0, 16)}Z, runs are at least ${cfg.clarity.minHours} h apart (Clarity allows 10 calls a day)` };
  if (!full) {                                                  // only the missing per-device split (1 call); does not count as a sync, so the next full run is not delayed
    const deviceBehaviour = deviceRows(await get({ numOfDays: '1', dimension1: 'Device' }));
    await daily({ deviceBehaviour });
    return { skipped: true, msg: `device split only (${deviceBehaviour.length} devices)` };
  }
  const snap3 = (extra) => db.collection('clarity_snapshots').updateOne({ siteId, windowDays: 3, date: dayDate(today) }, { $set: { siteId, windowDays: 3, date: dayDate(today), fetchedAt: now, ...extra } }, { upsert: true });
  // 1. site totals for the last 3 days, with device / browser / OS / country / referrer mixes
  const overall = await get({ numOfDays: '3' });
  // 2. by traffic channel
  const channels = channelRows(await get({ numOfDays: '3', dimension1: 'Channel' }));
  await snap3({ ...overallSnapshot(overall), channels });
  // 3. by page
  const pages = pageRows(await get({ numOfDays: '3', dimension1: 'URL' }), host);
  const ops = pages.map((p) => ({ updateOne: { filter: { siteId, path: p.path, date: dayDate(today) }, update: { $set: { ...p, siteId, windowDays: 3, fetchedAt: now } }, upsert: true } }));
  if (ops.length) await db.collection('clarity_pages').bulkWrite(ops, { ordered: false });
  // 4. the last 24 hours, once a day, with the per-device split: this is what builds the daily trend (the API itself never goes back further than 3 days)
  if (!today1) await daily({ ...overallSnapshot(await get({ numOfDays: '1' })), deviceBehaviour: deviceRows(await get({ numOfDays: '1', dimension1: 'Device' })) });
  else if (needDevice) await daily({ deviceBehaviour: deviceRows(await get({ numOfDays: '1', dimension1: 'Device' })) });
  // keep the daily history for about 2 years and the (larger) per-page rows for 120 days
  await db.collection('clarity_snapshots').deleteMany({ siteId, date: { $lt: dayDate(ymd(new Date(now - 800 * 864e5))) } });
  await db.collection('clarity_pages').deleteMany({ siteId, date: { $lt: dayDate(ymd(new Date(now - 120 * 864e5))) } });
  return { msg: `${pages.length} pages, ${channels.length} channels, 3-day window${today1 ? '' : ' + 24 h snapshot'}` };
}
