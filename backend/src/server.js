// Read-only API for the dashboard. Listens on 127.0.0.1 only (this PC). Holds the only copy of the Atlas credentials.
import http from 'node:http';
import { cfg, log } from './config.js';
import { getDb } from './db.js';
import { buildState } from './state.js';
import { paidFeed } from './jobs/paid.js';
import { listChecklist, saveChecklist, ensureChecklistIndex } from './checklist.js';
import { mediumDaily, mediums } from './leaddesk.js';
import { reportDaily } from './reports.js';
import { gzipSync } from 'node:zlib';
import { inspectIssue, githubConfigured } from './github.js';
import { handleFixes } from './fixes/api.js';
import { getAudits, testPage } from './cwvaudit.js';
import { createAsk } from './ask.js';
import { createEmailReport } from './emailreport.js';
import { createMediumCost } from './mediumcost.js';
import { createClarityDaily } from './claritydaily.js';
import { createPaidForms } from './paidforms.js';
import { handleContent, dbStore } from './content.js';

let cache = null, cacheAt = 0, building = null, ckIndexed = false;
async function state() {
  if (cache && Date.now() - cacheAt < 60_000) return cache;
  if (!building) building = (async () => { try { cache = await buildState(await getDb()); cacheAt = Date.now(); return cache; } finally { building = null; } })();
  return building;
}

// Ask Claude does not need to wait for a rebuild: it takes the state that is already held (up to 15 minutes old) and refreshes it in the background once it is a minute old.
function stateForAsk() {
  if (cache && Date.now() - cacheAt < 15 * 60_000) { if (Date.now() - cacheAt >= 60_000) state().catch(() => {}); return cache; }
  return state();
}
// "Ask Claude": questions answered from the data above (see docs/ASK_CLAUDE.md). Claude only gets read-only tools.
const ask = createAsk({
  getState: stateForAsk, getPaid: async (days) => paidFeed(await getDb(), null, days),
  getChecklist: async () => listChecklist(await getDb()),                                  // ticks and notes the team saved
  getSpeed: async (path) => getAudits(await getDb(), path),                                  // per-page Lighthouse issues (read only; never runs a test)
  getReport: async (report, from, to) => (report === 'medium' ? mediumDaily(await getDb(), from, to) : reportDaily(await getDb(), report, from, to))   // Medium-wise and ROI tabs
});

// The SEO report by email: recipients, send now, and the automatic send on the chosen days (see SETUP_EMAIL.md)
const emailReport = createEmailReport({ getDb, getState: state, runTool: ask.runTool, identity: ask.identity, siteId: cfg.siteId });
const mediumCost = createMediumCost({ getDb, identity: ask.identity, siteId: cfg.siteId });
const clarityDaily = createClarityDaily({ getDb });
const paidForms = createPaidForms({ getDb, siteId: cfg.siteId });

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Fix-Key');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      // Plain /api/health is a liveness check (what Render polls) and does not touch the database; /api/health?db=1 also pings Atlas.
      if (url.searchParams.get('db') === '1') { const db = await getDb(); await db.command({ ping: 1 }); }
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, db: cfg.dbName, dbChecked: url.searchParams.get('db') === '1', time: new Date().toISOString() }));
    }
    // When API_TOKEN is set (hosted deployment) every data route needs "Authorization: Bearer <token>". /api/health stays open.
    if (cfg.apiToken && url.pathname.startsWith('/api/') && url.pathname !== '/api/health' && req.headers.authorization !== 'Bearer ' + cfg.apiToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    if (await emailReport.handle(req, res, url)) return;
    if (await mediumCost.handle(req, res, url)) return;
    if (await handleContent(req, res, url, { llm: ask.llm, store: dbStore(getDb), pages: async () => (await stateForAsk()).live?.pages })) return;   // Content checker: draft the content a page is missing (content.js)
    if (url.pathname.startsWith('/api/ask') && await ask.handle(req, res, url)) return;
    if (req.method === 'GET' && url.pathname === '/api/state') {
      if (url.searchParams.get('fresh') === '1') cache = null;
      const s = await state();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(s));
    }
    // SEO checklist: GET returns every saved tick; POST {items:[{page,item,mode,done,note,by,at}]} saves changes (newest wins).
    if (url.pathname === '/api/seo-checklist' && (req.method === 'GET' || req.method === 'POST')) {
      const db = await getDb();
      if (!ckIndexed) { await ensureChecklistIndex(db); ckIndexed = true; }
      let out;
      if (req.method === 'GET') out = await listChecklist(db);
      else {
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 512_000) { res.writeHead(413, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'too large' })); } }
        let body; try { body = JSON.parse(raw || '{}'); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'bad json' })); }
        out = await saveChecklist(db, body);
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(out));
    }
    // Medium-wise report: Lead Desk leads + ERPNext quotations/orders + paid spends, summed per day, type, team and medium (totals only)
    if (req.method === 'GET' && url.pathname === '/api/leaddesk/medium-daily') {
      const d = (k, dflt) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(k) || '') ? url.searchParams.get(k) : dflt);
      const to = d('to', new Date().toISOString().slice(0, 10)), from = d('from', to.slice(0, 4) - 1 + '-04-01');
      const out = await mediumDaily(await getDb(), from <= to ? from : to, from <= to ? to : from);
      res.writeHead(out.error ? 503 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(out));
    }
    // The other report tabs (device, campaign, keyword, landing page, geography, product, industry, funnel, attribution, time, ROI): /api/leaddesk/report-daily?report=campaign&from=&to=
    if (req.method === 'GET' && url.pathname === '/api/leaddesk/report-daily') {
      const d = (k, dflt) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(k) || '') ? url.searchParams.get(k) : dflt);
      const to = d('to', new Date().toISOString().slice(0, 10)), from = d('from', to.slice(0, 4) - 1 + '-04-01');
      const out = await reportDaily(await getDb(), url.searchParams.get('report') || '', from <= to ? from : to, from <= to ? to : from);
      const body = JSON.stringify(out), gz = !out.error && /\bgzip\b/.test(req.headers['accept-encoding'] || '');   // a year of daily rows is several MB: compress it
      res.writeHead(out.error ? (out.error === 'unknown report' ? 400 : 503) : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}) }); return res.end(gz ? gzipSync(body) : body);
    }
    if (req.method === 'GET' && url.pathname === '/api/leaddesk/mediums') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(await mediums()));
    }
    // Paid advertising feed for the dashboard's "Feed URL" field: /api/paid/feed?platform=google|linkedin|meta&days=90
    if (req.method === 'GET' && url.pathname === '/api/paid/feed') {
      if (cfg.paid.feedToken && req.headers.authorization !== 'Bearer ' + cfg.paid.feedToken) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
      const platform = url.searchParams.get('platform'), feed = await paidFeed(await getDb(), /^(google|linkedin|meta)$/.test(platform || '') ? platform : null, +url.searchParams.get('days') || 90);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(feed));
    }
    // Forms sent from the ad landing pages, counts only (paidforms.js)
    if (req.method === 'GET' && url.pathname === '/api/paid/forms') {
      if (cfg.paid.feedToken && req.headers.authorization !== 'Bearer ' + cfg.paid.feedToken) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(await paidForms.get()));
    }
    // Website code behind an SEO issue / checklist parameter: /api/code?url=/about-us&type=Missing%20H1  (read-only, from the GitHub repo in GITHUB_REPO)
    // Core Web Vitals issues per page: GET /api/cwv/audits (summary of every page) or ?path=/x (that page's issues, mobile + desktop);
    // POST /api/cwv/test?path=/x runs PageSpeed Insights for that page now and stores the result
    if (url.pathname === '/api/cwv/audits' || url.pathname === '/api/cwv/test') {
      const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
      const p = url.searchParams.get('path') || '';
      try {
        if (req.method === 'GET' && url.pathname === '/api/cwv/audits') return send(200, await getAudits(await getDb(), p || null));
        if (req.method === 'POST' && url.pathname === '/api/cwv/test') return send(200, { runs: await testPage(await getDb(), p) });
        return send(405, { error: 'method not allowed' });
      } catch (e) { log('cwv error:', e.message); return send(e.status || 500, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/code') {
      const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' }); res.end(JSON.stringify(o)); };
      if (!githubConfigured()) return send(503, { error: 'GITHUB_TOKEN is not set on the backend. See backend/SETUP_GITHUB.md.', setup: true });
      const u = url.searchParams.get('url') || '', t = url.searchParams.get('type') || '';
      if (u.length > 300 || t.length > 200) return send(400, { error: 'url or type too long' });
      try { return send(200, await inspectIssue(u, t, url.searchParams.get('site') === '1')); }
      catch (e) { log('github error:', e.message); return send(e.status === 401 || e.status === 403 ? 502 : 500, { error: e.message }); }
    }
    // Fix review: propose a code change, review its diff, admin approves -> pull request (see fixes/api.js)
    if (await handleFixes(req, res, url)) return;
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not found' }));
  } catch (e) {
    log('request error:', e.message);
    res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'server error' }));
  }
});
// Local: 127.0.0.1 only. Hosted (HOST=0.0.0.0, PORT set by Render): all interfaces, and API_TOKEN is then mandatory.
const host = process.env.HOST || '127.0.0.1';
if (host !== '127.0.0.1' && host !== 'localhost' && !cfg.apiToken) { console.error('Refusing to listen on ' + host + ' without API_TOKEN set.'); process.exit(1); }
server.listen(cfg.port, host, () => { emailReport.start(); clarityDaily.start(); log(`TRITORC backend listening on http://${host}:${cfg.port}  (db: ${cfg.dbName})`); if (cfg.mongoUri) state().catch((e) => log('first state build failed: ' + e.message)); });   // warm the cache so the first question or page load is quick
