// Read-only "Marketing Terminal" API. Mounted by server.js under /api/terminal/ and independent of the dashboard's own routes.
//   GET /api/terminal/health            -> {"ok":true}  (no key)
//   GET /api/terminal/<name>            -> summary: KPI cards + one table      (x-api-key)
//   GET /api/terminal/<name>/full       -> every collection, paged             (x-api-key)
//       ?collection=<name>&page=1&limit=500&from=YYYY-MM-DD&to=YYYY-MM-DD
// Settings (never hard-coded): TERMINAL_API_KEY = the key callers send in "x-api-key"; TERMINAL_ORIGIN = optional, the only browser origin allowed (CORS); empty = any origin.
// Only the collections listed below can be read, and secrets are stripped from every row, so nothing else in the database
// (for example the sign-in service's users and sessions) can leak through this API.
import crypto from 'node:crypto';
import { cfg, log } from './config.js';

// Collection -> the date field that ?from / ?to filter on (null = no date field, the filter is ignored).
const COLLECTIONS = {
  sites: null,
  pages: null,
  ga4_daily: 'date',
  gsc_daily: 'date',
  page_metrics: 'windowEnd',
  queries: 'windowEnd',
  lighthouse_runs: 'runAt',
  cwv_field: 'fetchedAt',
  paid_rows: 'date',
  paid_funds: 'date',
  uptime_daily: 'date',
  uptime_monitors: null,
  audit_runs: 'startedAt',
  page_audits: null,
  issues: 'lastSeen',
  audience_snapshots: 'windowEnd',
  ga4_event_catalog: 'pulledAt',
  sync_log: 'finishedAt'
};

const DEFAULT_LIMIT = 500, MAX_LIMIT = 5000;
const SECRET_KEY = /password|passwd|hash|token|secret|api_?key|authorization|credential|private_?key|bearer|^pass$/i;
const SECRET_VALUE = /mongodb(\+srv)?:\/\/[^@\s/]+@|Bearer\s+[A-Za-z0-9._~+\/-]{12,}/i;

const redact = (v) => {
  if (Array.isArray(v)) return v.map(redact);
  if (v instanceof Date) return v;
  if (v && typeof v === 'object') {
    if (typeof v.toHexString === 'function') return v.toHexString();   // ObjectId
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k)) o[k] = redact(x);
    return o;
  }
  return typeof v === 'string' && SECRET_VALUE.test(v) ? '[removed]' : v;
};

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const keyOk = (given) => typeof given === 'string' && given.length > 0 && crypto.timingSafeEqual(sha(given), sha(process.env.TERMINAL_API_KEY));

function cors(req, res) {
  const origin = (process.env.TERMINAL_ORIGIN || '').replace(/\/+$/, '');
  res.setHeader('Vary', 'Origin');
  // TERMINAL_ORIGIN set -> only that origin may call from a browser. Unset -> any origin may (the x-api-key is still required and no cookies are used).
  if (!origin) res.setHeader('Access-Control-Allow-Origin', '*');
  else if (req.headers.origin === origin) res.setHeader('Access-Control-Allow-Origin', origin);
  else return;
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'x-api-key, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}
const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

// ---- summary (built from the dashboard's own buildState, so the numbers match the dashboard) ----
const sum = (a, f) => a.reduce((t, x) => t + (+f(x) || 0), 0);
const pct = (cur, prev) => (prev ? ((cur - prev) / prev) * 100 : null);
const fmtPct = (p) => (p == null ? '–' : (p >= 0 ? '+' : '') + p.toFixed(1) + '%');
const n0 = (n) => Math.round(n).toLocaleString('en-US');

function summarise(name, state) {
  const live = state.live || {};
  const days = Object.keys(live.daily || {}).sort();
  const cur = days.slice(-28).map((d) => live.daily[d]), prev = days.slice(-56, -28).map((d) => live.daily[d]);
  const clicks = sum(cur, (x) => x.clicks), clicksP = sum(prev, (x) => x.clicks);
  const impr = sum(cur, (x) => x.impr), imprP = sum(prev, (x) => x.impr);
  const sess = sum(cur, (x) => x.sessions), sessP = sum(prev, (x) => x.sessions);
  const pos = impr ? sum(cur, (x) => x.posSum) / impr : 0, posP = imprP ? sum(prev, (x) => x.posSum) / imprP : 0;
  const up = cur.filter((x) => x.upN), upNow = up.length ? sum(up, (x) => x.upOk) / up.length : null;
  const issues = (live.issues || []).filter((i) => !/resolved|closed|fixed/i.test(i.status || ''));
  const critical = issues.filter((i) => /critical|high/i.test(i.sev || '')).length;
  const posDelta = pos && posP ? pos - posP : null;

  const k = [
    ['Organic clicks (28d)', n0(clicks), fmtPct(pct(clicks, clicksP)), clicks >= clicksP ? 1 : 0],
    ['Search impressions (28d)', n0(impr), fmtPct(pct(impr, imprP)), impr >= imprP ? 1 : 0],
    ['Avg search position', pos ? pos.toFixed(1) : '–', posDelta == null ? '–' : (posDelta <= 0 ? '' : '+') + posDelta.toFixed(1), posDelta == null || posDelta <= 0 ? 1 : 0],
    ['Website sessions (28d)', n0(sess), fmtPct(pct(sess, sessP)), sess >= sessP ? 1 : 0],
    ['Open SEO issues', String(issues.length), critical + ' critical/high', critical ? 0 : 1],
    ['Uptime (28d)', upNow == null ? '–' : upNow.toFixed(2) + '%', '', upNow == null || upNow >= 99.5 ? 1 : 0]
  ];
  const rows = Object.values(live.pages || {})
    .filter((p) => p.gsc)
    .sort((a, b) => b.gsc.c - a.gsc.c)
    .slice(0, 10)
    .map((p) => [p.url, p.group, n0(p.gsc.c), n0(p.gsc.i), p.gsc.i ? (p.gsc.ps / p.gsc.i).toFixed(1) : '–', p.ga ? n0(p.ga.s) : '–']);
  const st = upNow != null && upNow < 99 ? 'b' : critical || (clicksP && clicks < clicksP * 0.8) ? 'w' : 'g';
  return {
    n: name,
    d: `TRITORC website SEO: search, traffic, issues and uptime for the last 28 days${state.generatedAt ? ' (data as of ' + String(state.generatedAt).slice(0, 10) + ')' : ''}`,
    st,
    k,
    t: { title: 'Top pages by organic clicks (latest 28-day window)', c: ['Page', 'Group', 'Clicks', 'Impressions', 'Avg position', 'Sessions'], r: rows }
  };
}

// ---- full export ----
const isoDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(s + 'T00:00:00Z'));
function dateFilter(field, from, to) {
  if (!field || (!from && !to)) return {};
  const asDate = {}, asText = {};
  if (from) { asDate.$gte = new Date(from + 'T00:00:00.000Z'); asText.$gte = from; }
  if (to) { asDate.$lte = new Date(to + 'T23:59:59.999Z'); asText.$lte = to + '~'; }   // "~" sorts after any time part of an ISO string
  return { $or: [{ [field]: asDate }, { [field]: asText }] };
}

async function readCollection(db, name, { page, limit, from, to }) {
  const field = COLLECTIONS[name];
  const q = { siteId: cfg.siteId, ...dateFilter(field, from, to) };
  const c = db.collection(name);
  const [total, rows] = await Promise.all([
    c.countDocuments(q),
    c.find(q).sort(field ? { [field]: 1, _id: 1 } : { _id: 1 }).skip((page - 1) * limit).limit(limit).toArray()
  ]);
  return { total, page, limit, rows: rows.map(redact) };
}

export async function handleTerminal(req, res, { getDb, getState }) {
  try {
    cors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET, OPTIONS'); return send(res, 405, { error: 'read-only API: GET only' }); }

    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.replace(/^\/api\/terminal\//, '').split('/').filter(Boolean);
    const [name, extra] = parts;
    if (!name || parts.length > 2 || (extra && extra !== 'full')) return send(res, 404, { error: 'not found' });

    if (name === 'health' && !extra) return send(res, 200, { ok: true });
    if (!/^[a-z0-9_-]{1,40}$/i.test(name)) return send(res, 404, { error: 'not found' });

    if (!process.env.TERMINAL_API_KEY) return send(res, 503, { error: 'TERMINAL_API_KEY is not set on the server' });
    if (!keyOk(req.headers['x-api-key'])) return send(res, 401, { error: 'unauthorized' });

    if (!extra) return send(res, 200, summarise(name, await getState()));

    const sp = url.searchParams;
    const from = sp.get('from') || '', to = sp.get('to') || '';
    if ((from && !isoDay(from)) || (to && !isoDay(to))) return send(res, 400, { error: 'from and to must be YYYY-MM-DD' });
    const page = Math.max(1, parseInt(sp.get('page'), 10) || 1);
    const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(sp.get('limit'), 10) || DEFAULT_LIMIT));
    const only = sp.get('collection');
    if (only && !Object.hasOwn(COLLECTIONS, only)) return send(res, 404, { error: 'unknown collection', available: Object.keys(COLLECTIONS) });

    const db = await getDb(), names = only ? [only] : Object.keys(COLLECTIONS), collections = {};
    const results = await Promise.all(names.map((n) => readCollection(db, n, { page, limit, from, to })));
    names.forEach((n, i) => (collections[n] = results[i]));
    return send(res, 200, { source: name, generatedAt: new Date().toISOString(), collections });
  } catch (e) {
    log('terminal api error:', e.message);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
}
