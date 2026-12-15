// /api/fixes routes. Roles (enforced here, not in the browser):
//   watcher (default): can preview a fix, submit it for review and read every request.
//   admin (header X-Fix-Key equals FIX_ADMIN_KEY): can also approve (which opens the pull request) and reject.
// Nobody is admin while FIX_ADMIN_KEY is unset.
import crypto from 'node:crypto';
import { cfg, log } from '../config.js';
import { codeContext, githubConfigured } from '../github.js';
import { runRecipe } from './recipes.js';
import { draftFix } from './draft.js';
import { getSteps } from '../steps.js';
import { suggestLocal, MARKETS, findMarket } from '../keywords.js';
import { lineDiff } from './text.js';
import { listRequests, getRequest, createRequest, updateRequest } from './store.js';
import { applyFix, canApply, StaleError } from './apply.js';

const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const bad = (m, status = 400) => Object.assign(new Error(m), { status, own: true });   // errors we raise ourselves, safe to show
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
export const roleOf = (req) => (cfg.fixes.adminKey && same(req.headers['x-fix-key'] || '', cfg.fixes.adminKey) ? 'admin' : 'watcher');

async function readBody(req) {
  let raw = ''; for await (const c of req) { raw += c; if (raw.length > 64_000) throw bad('request too large', 413); }
  try { return JSON.parse(raw || '{}'); } catch { throw bad('bad json'); }
}

// AI drafts wait here (not in the browser) between "Draft with AI" and "Submit for review", so what is submitted is exactly what was validated and shown.
const drafts = new Map();
const DRAFT_TTL = 15 * 60 * 1000;
const draftKey = (site, url, type) => (site ? '*' : url) + '|' + type;
function putDraft(key, d) { const now = Date.now(); for (const [t, v] of drafts) if (now - v.at > DRAFT_TTL) drafts.delete(t); if (drafts.size >= 100) drafts.delete(drafts.keys().next().value); const token = crypto.randomBytes(12).toString('hex'); drafts.set(token, { key, d, at: now }); return token; }

const editView = (e) => ({ path: e.path, ...lineDiff(e.before, e.after) });
const summary = (r) => ({ id: r.id, kind: r.kind || 'fix', status: r.status, createdAt: r.createdAt, by: r.by, ctx: r.ctx, recipe: r.recipe, summary: r.summary, files: r.edits.map((e) => e.path), pr: r.pr || null, decision: r.decision || null, applied: r.applied || null });
const detail = (r) => ({ ...summary(r), inputs: r.inputs, warnings: r.warnings, notes: r.notes, edits: r.edits.map(editView), history: r.history, error: r.error || null });
const strip = (res) => ({ ...res, edits: (res.edits || []).map(editView) });

const gh = () => { if (!githubConfigured()) throw Object.assign(new Error('GITHUB_TOKEN is not set on the backend. See backend/SETUP_GITHUB.md.'), { status: 503, own: true }); };
async function context(body) {
  gh();
  const url = clean(body.url, 300), type = clean(body.type, 200), site = body.site === true || body.site === '1';
  if (!type || (!site && !url)) throw bad('url and type are required');
  const inputs = {}; for (const [k, v] of Object.entries(body.inputs && typeof body.inputs === 'object' ? body.inputs : {})) if (/^[\w-]{1,30}$/.test(k)) inputs[k] = typeof v === 'string' ? v.slice(0, 2000) : '';
  return { url, type, site, inputs, ctx: await codeContext(site ? '/' : url, site) };
}

// Returns true when the request was one of ours.
export async function handleFixes(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/api/fixes') && !p.startsWith('/api/keywords') && p !== '/api/steps') return false;
  try {
    const role = roleOf(req);

    if (req.method === 'GET' && p === '/api/fixes/whoami') return json(res, 200, { role, adminConfigured: !!cfg.fixes.adminKey, canApply: canApply(), groq: !!cfg.groq.key, repo: cfg.github.repo, base: cfg.github.branch }), true;

    // ---- how-to steps for checklist rows that are not website code (AI once per parameter, then saved) ----
    if (req.method === 'POST' && p === '/api/steps') return json(res, 200, await getSteps(await readBody(req))), true;

    // ---- localised keywords: anyone can ask for suggestions or recommend one; only an admin can approve it ----
    if (req.method === 'GET' && p === '/api/keywords/markets') return json(res, 200, { markets: MARKETS.map(([country, countryName, language, languageName]) => ({ country, countryName, language, languageName })), groq: !!cfg.groq.key }), true;
    if (req.method === 'POST' && p === '/api/keywords/suggest') return json(res, 200, await suggestLocal(await readBody(req))), true;
    if (req.method === 'GET' && p === '/api/keywords/targets') {
      const items = (await listRequests()).filter((x) => x.kind === 'keyword' && x.status === 'applied').map((x) => ({ id: x.id, url: x.ctx.url, country: x.inputs.country, language: x.inputs.language, term: x.inputs.keyword, base: x.inputs.base, intent: x.inputs.intent, useIn: x.inputs.useIn, approvedBy: x.decision && x.decision.by, at: x.applied && x.applied.at }));
      return json(res, 200, { items }), true;
    }
    if (req.method === 'POST' && p === '/api/fixes/keyword') {
      const b = await readBody(req), kw = (v, n) => clean(v, n).replace(/[<>]/g, ''), term = kw(b.term, 80), base = kw(b.base, 80), m = findMarket(b.country, b.language), pageUrl = clean(b.url, 300);
      if (!term || !m) throw bad('A keyword and a listed market are required.');
      if (pageUrl && !/^\/[A-Za-z0-9\-._~\/]*$/.test(pageUrl)) throw bad('That page path is not valid.');
      const [cc, countryName, lang, languageName] = m, by = clean(b.by, 80) || 'Unnamed';
      const dup = (await listRequests()).find((x) => x.kind === 'keyword' && ['pending', 'applied'].includes(x.status) && x.inputs.keyword.toLowerCase() === term.toLowerCase() && x.inputs.country === cc && x.inputs.language === lang && (x.ctx.url || '') === pageUrl);
      if (dup) throw bad('This keyword is already ' + (dup.status === 'pending' ? 'waiting for approval (' + dup.id + ')' : 'approved (' + dup.id + ')') + ' for this market.', 409);
      const rec = await createRequest({ kind: 'keyword', status: 'pending', by, ctx: { url: pageUrl || null, type: 'Localised keyword', site: !pageUrl, repo: null, base: null }, recipe: { id: 'keyword', label: 'Localised keyword' },
        inputs: { keyword: term, base, country: cc, language: lang, intent: kw(b.intent, 20), useIn: kw(b.useIn, 60), note: kw(b.note, 200) },
        summary: 'Use "' + term + '" (' + languageName + ', ' + countryName + ') as the target keyword ' + (pageUrl ? 'for ' + pageUrl : 'for ' + countryName + ' pages') + '.',
        warnings: [], notes: ['Approving records this as the target keyword for the market. It does not change the website: the page owner uses it when editing the page.'], edits: [] });
      return json(res, 201, detail(rec)), true;
    }

    // ---- automation scan: prepare every automatable item at once (nothing is saved or sent) ----
    if (req.method === 'POST' && p === '/api/fixes/scan') {
      gh();
      const body = await readBody(req), items = (Array.isArray(body.items) ? body.items : []).slice(0, 40), results = [];
      for (let i = 0; i < items.length; i += 4) {
        results.push(...await Promise.all(items.slice(i, i + 4).map(async (it) => {
          const key = clean(it && it.key, 60), site = !!(it && it.site);
          try {
            const c = await context({ url: it.url, type: it.type, site, inputs: {} }), r = runRecipe(c.ctx, c.type, {});
            return { key, url: site ? null : c.ctx.url, type: c.type, site, status: r.status, summary: r.summary, recipe: r.recipe, needs: (r.needs || []).map((n) => n.label), files: (r.edits || []).map((e) => e.path), sig: r.edits && r.edits.length ? crypto.createHash('sha1').update(JSON.stringify(r.edits.map((e) => [e.path, e.after]))).digest('hex').slice(0, 12) : null };
          } catch (e) { return { key, url: clean(it && it.url, 300) || null, type: clean(it && it.type, 200), site, status: 'error', summary: e.own ? e.message : 'The website code for this item could not be read.' }; }
        })));
      }
      return json(res, 200, { results }), true;
    }

    if (req.method === 'POST' && p === '/api/fixes/preview') {
      const { type, site, inputs, ctx } = await context(await readBody(req));
      const r = runRecipe(ctx, type, inputs);
      return json(res, 200, { ...strip(r), target: { path: ctx.path, pageFile: ctx.pageFile, layouts: ctx.layoutFiles, repo: ctx.repo, branch: ctx.branch, site } }), true;
    }

    // ---- AI draft for rows without an exact recipe (1 Groq call; nothing is saved or sent) ----
    if (req.method === 'POST' && p === '/api/fixes/draft') {
      const body = await readBody(req), { type, site, ctx, url: u } = await context(body), r0 = runRecipe(ctx, type, {});
      if (['ready', 'needs_input', 'nochange'].includes(r0.status)) throw bad('This issue already has an exact automatic fix. Use that instead of an AI draft.', 409);
      if (r0.status === 'cms') throw bad('This one is edited in the CMS, so there is no website code for the AI to change.', 409);
      if (r0.status === 'already') throw bad('The code already looks right, so there is nothing to draft.', 409);
      const d = await draftFix(ctx, { type, hint: clean(body.hint, 1200) || r0.summary });
      return json(res, 200, d.status === 'ready' ? { ...strip(d), draftToken: putDraft(draftKey(site, u, type), d) } : strip(d)), true;
    }

    if (req.method === 'GET' && p === '/api/fixes') {
      const q = url.searchParams, u = clean(q.get('url'), 300), t = clean(q.get('type'), 200), st = clean(q.get('status'), 20), site = q.get('site') === '1';
      let items = await listRequests();
      if (st) items = items.filter((x) => x.status === st);
      if (t) items = items.filter((x) => x.ctx.type === t && (site ? x.ctx.site : x.ctx.url === u));
      return json(res, 200, { role, items: items.map(summary).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 200) }), true;
    }

    if (req.method === 'POST' && p === '/api/fixes') {
      const body = await readBody(req), { type, site, inputs, ctx, url: u } = await context(body);
      let r;
      if (body.draft) {
        const dr = drafts.get(String(body.draft));
        if (!dr || Date.now() - dr.at > DRAFT_TTL || dr.key !== draftKey(site, u, type)) throw bad('This AI draft has expired. Click Draft with AI again.', 410);
        r = dr.d; drafts.delete(String(body.draft));
      } else r = runRecipe(ctx, type, inputs);
      if (r.status !== 'ready') return json(res, 400, { error: 'This fix is not ready to submit: ' + r.summary, result: strip(r) }), true;
      const by = clean(body.by, 80) || 'Unnamed';
      const rec = await createRequest({ status: 'pending', by, ctx: { url: site ? null : ctx.url, type, site, repo: ctx.repo, base: ctx.branch }, recipe: r.recipe, inputs, summary: r.summary, warnings: r.warnings, notes: r.notes, edits: r.edits.map(({ path, before, after }) => ({ path, before, after })) });
      return json(res, 201, detail(rec)), true;
    }

    const m = /^\/api\/fixes\/(FX-[0-9A-F]{6})(?:\/(approve|reject|apply))?$/.exec(p);
    if (m) {
      const id = m[1], act = m[2], rec = await getRequest(id);
      if (!rec) return json(res, 404, { error: 'request not found' }), true;
      if (req.method === 'GET' && !act) return json(res, 200, { role, canApply: canApply(), ...detail(rec) }), true;
      if (req.method !== 'POST' || !act) return json(res, 405, { error: 'method not allowed' }), true;
      if (role !== 'admin') return json(res, 403, { error: cfg.fixes.adminKey ? 'Only an admin can ' + act + ' a fix. You can watch the review.' : 'Approval is switched off: FIX_ADMIN_KEY is not set on the backend.' }), true;
      const body = await readBody(req), who = clean(body.by, 80) || 'Admin', at = new Date().toISOString();

      if (act === 'reject') {
        if (!['pending', 'approved', 'failed', 'stale'].includes(rec.status)) return json(res, 409, { error: `A ${rec.status} request cannot be rejected.` }), true;
        const reason = clean(body.reason, 300);
        const out = await updateRequest(id, (r) => { r.status = 'rejected'; r.decision = { by: who, at, reason }; r.history.push({ at, by: who, event: 'rejected', note: reason }); });
        return json(res, 200, detail(out)), true;
      }
      if (act === 'approve' && rec.status !== 'pending') return json(res, 409, { error: `A ${rec.status} request cannot be approved again.` }), true;
      if (rec.kind === 'keyword') {
        if (act !== 'approve') return json(res, 409, { error: 'A keyword recommendation has no pull request to create.' }), true;
        const out = await updateRequest(id, (r) => { r.status = 'applied'; r.decision = { by: who, at }; r.applied = { at, by: who }; r.history.push({ at, by: who, event: 'approved', note: 'saved as a target keyword' }); });
        return json(res, 200, { ...detail(out), applied: true, message: 'Approved. This is now a target keyword for the market.' }), true;
      }
      if (act === 'apply' && !['approved', 'failed'].includes(rec.status)) return json(res, 409, { error: 'Only an approved request can be applied.' }), true;

      if (act === 'approve') await updateRequest(id, (r) => { r.status = 'approved'; r.decision = { by: who, at }; r.history.push({ at, by: who, event: 'approved' }); });
      if (!canApply()) {
        const out = await getRequest(id);
        return json(res, 200, { ...detail(out), applied: false, message: 'Approved, but no pull request was created: GITHUB_WRITE_TOKEN is not set on the backend. Set it, then press "Create pull request".' }), true;
      }
      try {
        const pr = await applyFix(await getRequest(id));
        const out = await updateRequest(id, (r) => { r.status = 'applied'; r.pr = pr; r.error = null; r.history.push({ at: new Date().toISOString(), by: who, event: 'pull request opened', note: pr.url }); });
        return json(res, 200, { ...detail(out), applied: true }), true;
      } catch (e) {
        const stale = e instanceof StaleError;
        const out = await updateRequest(id, (r) => { r.status = stale ? 'stale' : 'failed'; r.error = e.message; r.history.push({ at: new Date().toISOString(), by: who, event: stale ? 'stale' : 'failed', note: e.message }); });
        log('fix apply:', id, e.message);
        return json(res, stale ? 409 : 502, { ...detail(out), applied: false, error: e.message }), true;
      }
    }
    return json(res, 404, { error: 'not found' }), true;
  } catch (e) {
    if (e.own) return json(res, e.status, { error: e.message }), true;
    log('fixes error:', e.message);
    return json(res, e.status ? 502 : 500, { error: e.status ? 'GitHub error: ' + e.message : 'server error' }), true;
  }
}
