// Self-test for the fix-review flow. Runs entirely offline: the website repository is a fake GitHub server on localhost,
// so nothing real is read or written.   Run:  node backend/tools/test-fixes.mjs   (from the repository root)
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------- fake GitHub -------------------------------------------------------------------------------------------------
const REPO = 'acme/site';
const PRODUCTS = `import type { Metadata } from "next";
import HeroSection from "./HeroSection";

export async function generateMetadata(): Promise<Metadata> {
  const content = await getCms();
  return { title: content.seoTitle, alternates: { canonical: "https://tritorc.com/products" } };
}

export default async function Products() {
  return <HeroSection content={await getCms()} />;
}
`.replace(/\n/g, '\r\n');                                  // CRLF on purpose: the file's own line endings must survive
const ABOUT = `export const metadata = {
  title: "About us",
  description: "Old description",
};

export default function About() {
  return <Gallery />;
}
`;
const GALLERY = `export default function Gallery() {
  return (
    <div>
      <Image
        src={"/img/team.jpg"}
        width={400}
        height={300}
      />
      <Image src="/img/ok.jpg" alt="already described" width={1} height={1} />
      <img src="/img/plant.png" className="x" />
    </div>
  );
}
`;
const ROOT = `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
      </head>
      <body className="x">
        {children}
      </body>
    </html>
  );
}
`;
const files = {
  'app/layout.tsx': ROOT,
  'app/products/page.tsx': PRODUCTS,
  'app/about-us/page.tsx': ABOUT.replace('<Gallery />', '<Gallery />') + 'import Gallery from "./Gallery";\n',
  'app/about-us/Gallery.tsx': GALLERY
};
const store = { files: { ...files }, refs: { main: 'sha-main-0' }, branches: {}, writes: [], prs: [], deletes: [] };
const blobSha = (t) => 'blob' + Buffer.from(t).toString('hex').slice(0, 8) + t.length;
const gh = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname);
  let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.headers.authorization === 'Bearer WRITE-TOKEN' || req.headers.authorization === 'Bearer READ-TOKEN') { /* ok */ } else return send(401, { message: 'Bad credentials' });
  const base = `/repos/${REPO}`;
  if (req.method === 'GET' && p === `${base}/git/trees/main`) return send(200, { truncated: false, tree: Object.keys(store.files).map((path) => ({ type: 'blob', path })) });
  if (req.method === 'GET' && p === `${base}/git/ref/heads/main`) return send(200, { object: { sha: store.refs.main } });
  if (req.method === 'GET' && p.startsWith(`${base}/contents/`)) {
    const f = p.slice(`${base}/contents/`.length); if (!(f in store.files)) return send(404, { message: 'Not Found' });
    if ((req.headers.accept || '').includes('raw')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(store.files[f]); }
    return send(200, { path: f, sha: blobSha(store.files[f]), content: Buffer.from(store.files[f]).toString('base64'), encoding: 'base64' });
  }
  if (req.method === 'POST' && p === `${base}/git/refs`) { store.branches[body.ref] = { sha: body.sha, files: {} }; return send(201, { ref: body.ref }); }
  if (req.method === 'PUT' && p.startsWith(`${base}/contents/`)) {
    const f = p.slice(`${base}/contents/`.length); store.writes.push({ branch: body.branch, path: f, sha: body.sha, message: body.message });
    const br = store.branches['refs/heads/' + body.branch]; if (!br) return send(422, { message: 'Branch not found' });
    br.files[f] = Buffer.from(body.content, 'base64').toString('utf8'); return send(200, { content: { path: f } });
  }
  if (req.method === 'POST' && p === `${base}/pulls`) { store.prs.push(body); return send(201, { number: 7, html_url: `https://github.com/${REPO}/pull/7` }); }
  if (req.method === 'DELETE' && p.startsWith(`${base}/git/refs/heads/`)) { store.deletes.push(p); delete store.branches['refs/heads/' + p.split('/heads/')[1]]; return send(204, {}); }
  send(404, { message: 'stub: unhandled ' + req.method + ' ' + p });
});
await new Promise((r) => gh.listen(0, '127.0.0.1', r));
const ghPort = gh.address().port;

// ---------- backend under test ------------------------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fixtest-'));
Object.assign(process.env, { GITHUB_API: `http://127.0.0.1:${ghPort}`, GITHUB_TOKEN: 'READ-TOKEN', GITHUB_WRITE_TOKEN: 'WRITE-TOKEN', GITHUB_REPO: REPO, GITHUB_BRANCH: 'main', FIX_ADMIN_KEY: 'admin-secret', FIX_STORE: path.join(tmp, 'fx.json'), PORT: '0', SITE_URL: 'https://www.tritorc.com', API_TOKEN: '' });
const { cfg } = await import('../src/config.js');
const { runRecipe } = await import('../src/fixes/recipes.js');
const { lineDiff } = await import('../src/fixes/text.js');
const { handleFixes } = await import('../src/fixes/api.js');
const { resetGroqUsage } = await import('../src/keywords.js');
const api = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!(await handleFixes(req, res, url))) { res.writeHead(404); res.end('{}'); } });
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const A = `http://127.0.0.1:${api.address().port}`;
const call = async (method, p, body, key) => { const r = await fetch(A + p, { method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Fix-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { code: r.status, j: await r.json() }; };

// ---------- tiny harness -------------------------------------------------------------------------------------------------
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + String(e.message).split('\n').slice(0, 4).join('\n        ')); } };
const mk = (o) => ({ path: '/x', route: 'app/x/page.tsx', site: false, pageFile: 'app/x/page.tsx', layoutFiles: [], files: [], ...o });
const after = (r, p) => r.edits.find((e) => e.path === p).after;

console.log('\nFix recipes');
await t('description: inserts after title, keeps CRLF, writes a safe string', async () => {
  const ctx = mk({ files: [{ path: 'app/x/page.tsx', text: PRODUCTS }] });
  const r = runRecipe(ctx, 'Missing meta description', { description: 'Hydraulic wrenches for "critical" joints and `bolts`.' });
  assert.equal(r.status, 'ready');
  const a = after(r, 'app/x/page.tsx');
  assert.ok(a.includes('title: content.seoTitle, description: "Hydraulic wrenches for \\"critical\\" joints and `bolts`.", alternates'));
  assert.ok(/\r\n/.test(a) && !/[^\r]\n/.test(a), 'CRLF line endings must be kept');
});
await t('description: replaces a plain string, ignores a CMS value, no-ops on the same text', async () => {
  const f = [{ path: 'app/about-us/page.tsx', text: files['app/about-us/page.tsx'] }];
  const ctx = mk({ files: f, pageFile: f[0].path });
  assert.equal(runRecipe(ctx, 'Missing meta description', {}).status, 'needs_input');
  assert.equal(runRecipe(ctx, 'Missing meta description', {}).needs[0].value, 'Old description');
  const r = runRecipe(ctx, 'Missing meta description', { description: 'New description that is a fine length for a search result snippet, ok.' });
  assert.equal(r.status, 'ready'); assert.ok(after(r, f[0].path).includes('description: "New description') && !after(r, f[0].path).includes('Old description'));
  assert.equal(runRecipe(ctx, 'Missing meta description', { description: 'Old description' }).status, 'nochange');
  const cms = mk({ files: [{ path: 'p', text: 'export async function generateMetadata() { const page = await get(); return { title: page.seo.title, description: page.seo.description }; }\nexport default function P(){ return <A />; }' }], pageFile: 'p' });
  const c = runRecipe(cms, 'Missing meta description', { description: 'x'.repeat(100) });
  assert.equal(c.status, 'cms'); assert.equal(c.edits.length, 0); assert.ok(c.cms.steps.length >= 3);
});
await t('description: warns about length, strips control characters and caps length', async () => {
  const ctx = mk({ files: [{ path: 'app/x/page.tsx', text: PRODUCTS }] });
  const r = runRecipe(ctx, 'Missing meta description', { description: 'Short.\n\u0000<script>alert(1)</script>' });
  assert.equal(r.status, 'ready'); assert.ok(r.warnings.some((w) => /shorter/.test(w)));
  assert.ok(!/[\u0000]/.test(after(r, 'app/x/page.tsx')) && !after(r, 'app/x/page.tsx').includes('Short.\n'));
});
await t('metadata built by a function call is never overwritten or duplicated (real product-page shape)', async () => {
  const text = 'import type { Metadata } from "next";\nexport async function generateMetadata({\n  params,\n}: PageParams): Promise<Metadata> {\n  const p = await params;\n  if (!p) return {};\n  return cmsMetadata(p.product, getRouteLocale());\n}\nexport default async function Page() {\n  return <ProductPage />;\n}\n';
  const ctx = mk({ files: [{ path: 'app/x/page.tsx', text }] });
  const d = runRecipe(ctx, 'Missing meta description', { description: 'x'.repeat(100) });
  assert.equal(d.status, 'cms'); assert.equal(d.edits.length, 0); assert.match(d.summary, /cmsMetadata\(\.\.\.\)/);
  const c = runRecipe(ctx, 'Canonical points elsewhere', {});
  assert.notEqual(c.status, 'ready'); assert.ok(!(c.snippet || '').includes('export const metadata'));
  const re = mk({ files: [{ path: 'app/x/page.tsx', text: 'export { generateMetadata } from "./meta";\nexport default function P(){ return <A/>; }\n' }] });
  assert.equal(runRecipe(re, 'Missing title tag', { title: 'A fine page title for testing | Tritorc' }).status, 'cms');
});
await t('title and a page with no metadata export get a safe insert', async () => {
  const ctx = mk({ files: [{ path: 'app/x/page.tsx', text: 'export default function X() {\n  return <A />;\n}\n' }] });
  const r = runRecipe(ctx, 'Missing title tag', { title: 'Torque Wrenches | Tritorc' });
  assert.equal(r.status, 'ready'); assert.ok(after(r, 'app/x/page.tsx').startsWith('export const metadata = {\n  title: "Torque Wrenches | Tritorc",\n};'));
});
await t('canonical: fixes the host everywhere in page + layout, and adds one when the page has none', async () => {
  const ctx = mk({ files: [{ path: 'app/x/page.tsx', text: PRODUCTS }] });
  const r = runRecipe(ctx, 'Canonical points elsewhere', {});
  assert.equal(r.status, 'ready'); assert.ok(after(r, 'app/x/page.tsx').includes('https://www.tritorc.com/products') && !after(r, 'app/x/page.tsx').includes('"https://tritorc.com'));
  const none = mk({ path: '/about-us', files: [{ path: 'app/x/page.tsx', text: 'export const metadata = {\n  title: "A",\n};\nexport default function X(){return <A/>;}\n' }] });
  const r2 = runRecipe(none, 'Canonical points elsewhere', {});
  assert.equal(r2.status, 'ready'); assert.ok(after(r2, 'app/x/page.tsx').includes('alternates: { canonical: "https://www.tritorc.com/about-us" }'));
  assert.equal(runRecipe(ctx, 'Canonical points elsewhere', { origin: 'javascript:alert(1)' }).status, 'needs_input');
});
await t('matching is strict: only rows that really are that fix get one; the WWW row fixes the layout host', async () => {
  for (const [type, site] of [['Resize Large Images at Upload', false], ['Compress and Optimize images', false], ['Have the target keyword in URL, Title and Heading', false], ['Install Google Tag Manager to a Shopify Store', true], ['Check for HTTPS', true]]) assert.equal(runRecipe(mk({ site }), type, {}).recipe, null, type);
  const lay = 'export const metadata = {\n  metadataBase: new URL("https://tritorc.com"),\n  alternates: {\n    canonical: "https://tritorc.com",\n  },\n};\n';
  const ctx = mk({ site: true, pageFile: null, layoutFiles: ['app/layout.tsx'], files: [{ path: 'app/layout.tsx', text: lay }] });
  const r = runRecipe(ctx, 'Check for one single WWW version', {});
  assert.equal(r.status, 'ready'); assert.equal((after(r, 'app/layout.tsx').match(/https:\/\/www\.tritorc\.com/g) || []).length, 2);
  assert.equal(runRecipe(mk({ site: true, pageFile: null, layoutFiles: ['app/layout.tsx'], files: [{ path: 'app/layout.tsx', text: after(r, 'app/layout.tsx') }] }), 'Check for one single WWW version', {}).status, 'already');
});
await t('alt text: one field per image, handles multi-line tags, skips images that have alt', async () => {
  const ctx = mk({ files: [{ path: 'app/about-us/Gallery.tsx', text: GALLERY }] });
  const r0 = runRecipe(ctx, 'Images missing alt attribute', {});
  assert.equal(r0.status, 'needs_input'); assert.equal(r0.needs.length, 2); assert.ok(r0.needs[0].howTo.length >= 2);
  const r = runRecipe(ctx, 'Images missing alt attribute', { alt_0: 'Tritorc engineers at a "wind" site', alt_1: 'Machining plant' });
  const a = after(r, 'app/about-us/Gallery.tsx');
  assert.equal(r.status, 'ready'); assert.ok(a.includes('<Image alt="Tritorc engineers at a \\"wind\\" site"\n        src={"/img/team.jpg"}') && a.includes('<img alt="Machining plant" src='));
  assert.equal((a.match(/alt=/g) || []).length, 3);
});
await t('json-ld: wraps a simple return, valid JSON, no injection through the name', async () => {
  const ctx = mk({ path: '/blog', files: [{ path: 'app/x/page.tsx', text: PRODUCTS.replace(/\r\n/g, '\n') }] });
  assert.equal(runRecipe(ctx, 'No structured data (JSON-LD)', {}).status, 'needs_input');
  const r = runRecipe(ctx, 'No structured data (JSON-LD)', { type: 'CollectionPage', name: 'Blog </script><script>alert(1)</script>' });
  assert.equal(r.status, 'ready'); const a = after(r, 'app/x/page.tsx');
  const json = /JSON\.stringify\((\{[\s\S]*?\n\s*\})\)/.exec(a)[1]; const o = JSON.parse(json);
  assert.equal(o['@type'], 'CollectionPage'); assert.equal(o.name, 'Blog </script><script>alert(1)</script>');
  assert.ok(a.includes('<HeroSection content={await getCms()} />') && a.includes('<>'));
});
await t('tag manager: installs head + body snippet only with a valid ID, reports when already there', async () => {
  const ctx = mk({ site: true, pageFile: null, layoutFiles: ['app/layout.tsx'], files: [{ path: 'app/layout.tsx', text: ROOT }] });
  const need = runRecipe(ctx, 'Google Tag Manager installed', {});
  assert.equal(need.status, 'needs_input'); assert.ok(need.needs[0].howTo.some((s) => /tagmanager\.google\.com/.test(s)));
  assert.equal(runRecipe(ctx, 'Google Tag Manager installed', { gtmId: 'GTM-1"><script>' }).status, 'needs_input');
  const r = runRecipe(ctx, 'Google Tag Manager installed', { gtmId: 'gtm-abc1234' });
  const a = after(r, 'app/layout.tsx');
  assert.equal(r.status, 'ready'); assert.ok(a.includes("'GTM-ABC1234'") && a.includes('ns.html?id=GTM-ABC1234') && a.indexOf('<script') < a.indexOf('<body'));
  const again = mk({ site: true, pageFile: null, layoutFiles: ['app/layout.tsx'], files: [{ path: 'app/layout.tsx', text: a }] });
  assert.equal(runRecipe(again, 'Google Tag Manager installed', {}).status, 'already');
});
await t('unknown issue types have no automatic fix; the diff is exact', async () => {
  assert.equal(runRecipe(mk(), 'Slow server response', {}).status, 'none');
  const d = lineDiff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n'); assert.deepEqual(d.stats, { add: 2, del: 1 });
});

console.log('\nReview flow (fake GitHub, real API code)');
const ready = { url: '/products', type: 'Missing meta description', inputs: { description: 'Tritorc makes hydraulic torque wrenches and bolt tensioners for oil, gas and power plants.' }, by: 'Priya' };
let id;
await t('anyone can see their role; an anonymous caller is a watcher', async () => {
  assert.deepEqual((await call('GET', '/api/fixes/whoami')).j.role, 'watcher');
  assert.equal((await call('GET', '/api/fixes/whoami', null, 'wrong')).j.role, 'watcher');
  assert.equal((await call('GET', '/api/fixes/whoami', null, 'admin-secret')).j.role, 'admin');
});
await t('preview shows the diff and writes nothing; submit stores it as pending', async () => {
  const p = await call('POST', '/api/fixes/preview', ready);
  assert.equal(p.j.status, 'ready'); assert.ok(p.j.edits[0].hunks[0].lines.some((l) => l.t === '+' && l.s.includes('description:')));
  assert.equal(store.writes.length, 0);
  const bad = await call('POST', '/api/fixes', { ...ready, inputs: {} }); assert.equal(bad.code, 400);
  const s = await call('POST', '/api/fixes', ready); assert.equal(s.code, 201); assert.equal(s.j.status, 'pending'); id = s.j.id;
  assert.match(id, /^FX-[0-9A-F]{6}$/); assert.equal(store.writes.length, 0);
});
await t('a watcher cannot approve or reject, even by calling the API directly', async () => {
  for (const act of ['approve', 'reject', 'apply']) assert.equal((await call('POST', `/api/fixes/${id}/${act}`, {}, null)).code, 403, act);
  assert.equal((await call('POST', `/api/fixes/${id}/approve`, {}, 'nope')).code, 403);
  assert.equal((await call('GET', `/api/fixes/${id}`)).j.status, 'pending');
  assert.equal(store.writes.length, 0);
});
await t('with no admin key configured nobody can approve', async () => {
  const k = cfg.fixes.adminKey; cfg.fixes.adminKey = undefined;
  const r = await call('POST', `/api/fixes/${id}/approve`, {}, 'admin-secret'); cfg.fixes.adminKey = k;
  assert.equal(r.code, 403); assert.match(r.j.error, /FIX_ADMIN_KEY/);
});
await t('admin approves: a NEW branch gets the exact change and a PR opens; main is untouched', async () => {
  const r = await call('POST', `/api/fixes/${id}/approve`, { by: 'Ayesha' }, 'admin-secret');
  assert.equal(r.code, 200, JSON.stringify(r.j)); assert.equal(r.j.status, 'applied'); assert.equal(r.j.pr.url, `https://github.com/${REPO}/pull/7`);
  assert.equal(store.writes.length, 1); assert.match(store.writes[0].branch, /^seo-fix\/fx-[0-9a-f]{6}$/); assert.notEqual(store.writes[0].branch, 'main');
  assert.ok(store.writes.every((w) => w.branch !== 'main'));
  const written = store.branches['refs/heads/' + store.writes[0].branch].files['app/products/page.tsx'];
  assert.ok(written.includes('description: "Tritorc makes hydraulic') && /\r\n/.test(written));
  assert.equal(store.files['app/products/page.tsx'], PRODUCTS, 'main branch content must not change');
  assert.equal(store.prs.length, 1); assert.equal(store.prs[0].base, 'main'); assert.match(store.prs[0].body, /Review the diff before merging/);
  assert.equal((await call('POST', `/api/fixes/${id}/approve`, {}, 'admin-secret')).code, 409, 'cannot approve twice');
});
await t('a file that changed after review is reported as stale and nothing is written', async () => {
  const s = (await call('POST', '/api/fixes', { url: '/about-us', type: 'Missing meta description', inputs: { description: 'A brand new description for the about us page, long enough to be fine.' }, by: 'Ravi' })).j;
  store.files['app/about-us/page.tsx'] = files['app/about-us/page.tsx'] + '// edited on main\n';
  const before = store.writes.length, refs = Object.keys(store.branches).length;
  const r = await call('POST', `/api/fixes/${s.id}/approve`, {}, 'admin-secret');
  assert.equal(r.code, 409); assert.equal(r.j.status, 'stale'); assert.equal(store.writes.length, before); assert.equal(Object.keys(store.branches).length, refs);
  store.files['app/about-us/page.tsx'] = files['app/about-us/page.tsx'];
});
await t('without a write token the approval is recorded but no PR is created', async () => {
  const s = (await call('POST', '/api/fixes', { url: '/about-us', type: 'Missing meta description', inputs: { description: 'Another description for the about page that is long enough to read well.' }, by: 'Ravi' })).j;
  const w = cfg.github.writeToken; cfg.github.writeToken = undefined;
  const r = await call('POST', `/api/fixes/${s.id}/approve`, {}, 'admin-secret'); cfg.github.writeToken = w;
  assert.equal(r.code, 200); assert.equal(r.j.status, 'approved'); assert.equal(r.j.applied, false); assert.match(r.j.message, /GITHUB_WRITE_TOKEN/);
  const again = await call('POST', `/api/fixes/${s.id}/apply`, {}, 'admin-secret'); assert.equal(again.j.status, 'applied');
});
await t('admin can reject with a reason; the list shows everything to watchers', async () => {
  const s = (await call('POST', '/api/fixes', { url: '/about-us', type: 'Missing title tag', inputs: { title: 'About Tritorc | Bolting Experts' }, by: 'Ravi' })).j;
  const r = await call('POST', `/api/fixes/${s.id}/reject`, { by: 'Ayesha', reason: 'Use the brand name first' }, 'admin-secret');
  assert.equal(r.j.status, 'rejected'); assert.equal(r.j.decision.reason, 'Use the brand name first');
  const list = (await call('GET', '/api/fixes')).j; assert.ok(list.items.length >= 4 && list.items.every((x) => !('edits' in x)));
  assert.ok(list.items.find((x) => x.id === s.id).status === 'rejected');
});
await t('a failed GitHub write cleans up its branch and leaves the request retryable', async () => {
  const s = (await call('POST', '/api/fixes', { url: '/products', type: 'Canonical points elsewhere', inputs: {}, by: 'Ravi' })).j;
  const realPut = store.files; const orig = gh.listeners('request')[0];
  gh.removeAllListeners('request'); gh.on('request', (req, res) => { if (req.method === 'POST' && req.url.endsWith('/pulls')) { res.writeHead(422, { 'Content-Type': 'application/json' }); return res.end('{"message":"Validation Failed"}'); } orig(req, res); });
  const r = await call('POST', `/api/fixes/${s.id}/approve`, {}, 'admin-secret');
  gh.removeAllListeners('request'); gh.on('request', orig); void realPut;
  assert.equal(r.code, 502); assert.equal(r.j.status, 'failed'); assert.ok(store.deletes.length >= 1);
});

console.log('\nLocalised keywords, keyword approval and the automation scan');
const groqSrv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { groqSrv.seen = { auth: req.headers.authorization, body: JSON.parse(b || '{}') }; if (groqSrv.mode === '401') { res.writeHead(401); return res.end('{}'); } res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(groqSrv.reply) } }] })); }); });
await new Promise((r) => groqSrv.listen(0, '127.0.0.1', r));
const groqUrl = `http://127.0.0.1:${groqSrv.address().port}`, noGroq = { ...cfg.groq };
const sug = (o) => call('POST', '/api/keywords/suggest', o);
await t('without a Groq key the built-in glossary answers, with the regional wording', async () => {
  cfg.groq = { key: undefined, model: 'm', api: groqUrl };
  const a = await sug({ keyword: 'hydraulic pump', country: 'ES', language: 'es' });
  assert.equal(a.code, 200); assert.equal(a.j.source, 'glossary'); assert.ok(a.j.keywords.some((k) => k.term === 'bomba hidráulica')); assert.match(a.j.regionNote, /Spain/);
  const m = await sug({ keyword: 'hydraulic torque wrench price', country: 'MX', language: 'es' });
  assert.ok(m.j.keywords.some((k) => k.term === 'torquímetro hidráulico'), JSON.stringify(m.j.keywords));
  assert.match(a.j.warning, /GROQ_API_KEY/);
});
await t('bad input is refused; an unknown keyword without Groq says how to enable it', async () => {
  assert.equal((await sug({ keyword: '<script>alert(1)</script>', country: 'ES', language: 'es' })).code, 400);
  assert.equal((await sug({ keyword: 'x', country: 'ES', language: 'es' })).code, 400);
  assert.equal((await sug({ keyword: 'hydraulic pump', country: 'ZZ', language: 'xx' })).code, 400);
  const n = await sug({ keyword: 'quantum gizmo', country: 'DE', language: 'de' });
  assert.equal(n.j.source, 'none'); assert.equal(n.j.keywords.length, 0); assert.match(n.j.warning, /GROQ_API_KEY/);
});
await t('Groq: the key is sent only to Groq, output is cleaned, deduplicated and never echoes the key', async () => {
  cfg.groq = { key: 'GROQ-SECRET', model: 'test-model', api: groqUrl }; groqSrv.mode = '';
  groqSrv.reply = { regionNote: 'Spanish buyers say <b>bomba</b>.', keywords: [{ term: 'bomba hidráulica', english: 'hydraulic pump', intent: 'transactional', useIn: 'title', note: 'main term' }, { term: 'Bomba Hidráulica', english: 'dup', intent: 'x' }, { term: 'bomba <img src=x onerror=1> hidráulica de alta presión', english: 'high pressure hydraulic pump', intent: 'WEIRD', useIn: 'H1', note: 'n' }, { term: '', english: 'empty' }] };
  const r = await sug({ keyword: 'hydraulic pump', country: 'ES', language: 'es' });
  assert.equal(r.j.source, 'groq'); assert.equal(r.j.keywords.length, 2);
  assert.ok(r.j.keywords.every((k) => !/[<>]/.test(k.term)), JSON.stringify(r.j.keywords)); assert.equal(r.j.keywords[1].intent, 'commercial'); assert.ok(!/[<>]/.test(r.j.regionNote));
  assert.equal(groqSrv.seen.auth, 'Bearer GROQ-SECRET'); assert.equal(groqSrv.seen.body.model, 'test-model'); assert.equal(groqSrv.seen.body.response_format.type, 'json_object');
  assert.ok(!JSON.stringify(r.j).includes('GROQ-SECRET')); assert.ok(!JSON.stringify(groqSrv.seen.body).includes('READ-TOKEN'));
});
await t('Groq failing falls back to the glossary when it can, and says so; otherwise it reports the problem', async () => {
  groqSrv.mode = '401';
  const a = await sug({ keyword: 'hydraulic pump', country: 'ES', language: 'es' });
  assert.equal(a.j.source, 'glossary'); assert.match(a.j.warning, /rejected the API key/);
  const b = await sug({ keyword: 'quantum gizmo', country: 'ES', language: 'es' });
  assert.equal(b.code, 502); assert.match(b.j.error, /rejected the API key/);
  groqSrv.mode = '';
});
await t('Groq calls are capped per day and repeat searches are cached (no extra call)', async () => {
  resetGroqUsage(); cfg.groq = { key: 'GROQ-SECRET', model: 'm', api: groqUrl, limit: 2, cacheMs: 60000 }; groqSrv.mode = ''; let calls = 0;
  groqSrv.reply = { regionNote: 'n', keywords: [{ term: 'prueba uno', english: 'x', intent: 'commercial' }] };
  const orig = groqSrv.listeners('request')[0]; groqSrv.removeAllListeners('request'); groqSrv.on('request', (q, r) => { calls++; orig(q, r); });
  try {
    const one = await sug({ keyword: 'cap test one', country: 'PL', language: 'pl' }); assert.equal(one.j.source, 'groq');
    const again = await sug({ keyword: 'Cap Test One', country: 'PL', language: 'pl' }); assert.equal(again.j.source, 'groq'); assert.equal(calls, 1);
    assert.equal((await sug({ keyword: 'cap test two', country: 'PL', language: 'pl' })).code, 200); assert.equal(calls, 2);
    const over = await sug({ keyword: 'cap test three', country: 'PL', language: 'pl' }); assert.equal(over.code, 429); assert.match(over.j.error, /Daily Groq limit/); assert.equal(calls, 2);
    const gl = await sug({ keyword: 'hydraulic pump', country: 'ES', language: 'es' }); assert.equal(gl.j.source, 'glossary'); assert.match(gl.j.warning, /Daily Groq limit/); assert.equal(calls, 2);
  } finally { groqSrv.removeAllListeners('request'); groqSrv.on('request', orig); }
});
let kid;
await t('a keyword recommendation waits for an admin; duplicates are refused; it needs no GitHub token', async () => {
  const body = { term: 'bomba hidráulica', base: 'hydraulic pump', country: 'ES', language: 'es', intent: 'transactional', useIn: 'title', url: '/es/products', by: 'Marta' };
  const tok = cfg.github.token; cfg.github.token = undefined;
  try {
    const s = await call('POST', '/api/fixes/keyword', body);
    assert.equal(s.code, 201, JSON.stringify(s.j)); assert.equal(s.j.kind, 'keyword'); assert.equal(s.j.status, 'pending'); assert.deepEqual(s.j.edits, []); kid = s.j.id;
    assert.equal((await call('POST', '/api/fixes/keyword', body)).code, 409);
    assert.equal((await call('POST', '/api/fixes/keyword', { ...body, term: '' })).code, 400);
    assert.equal((await call('POST', '/api/fixes/keyword', { ...body, url: '/x?y=<z>' })).code, 400);
    assert.equal((await call('GET', '/api/keywords/targets')).j.items.length, 0);
    assert.equal((await call('POST', `/api/fixes/${kid}/approve`, {}, null)).code, 403);
    assert.equal((await call('GET', '/api/keywords/targets')).j.items.length, 0);
    const ok = await call('POST', `/api/fixes/${kid}/approve`, { by: 'Ayesha' }, 'admin-secret');
    assert.equal(ok.code, 200, JSON.stringify(ok.j)); assert.equal(ok.j.status, 'applied'); assert.equal(ok.j.decision.by, 'Ayesha');
    const t2 = (await call('GET', '/api/keywords/targets')).j.items;
    assert.equal(t2.length, 1); assert.equal(t2[0].term, 'bomba hidráulica'); assert.equal(t2[0].approvedBy, 'Ayesha');
    assert.equal((await call('POST', `/api/fixes/${kid}/apply`, {}, 'admin-secret')).code, 409);
    assert.equal((await call('POST', '/api/fixes/keyword', body)).code, 409);
  } finally { cfg.github.token = tok; }
});
await t('a rejected keyword is not a target; scanning prepares changes but writes nothing; watchers can scan', async () => {
  const s = await call('POST', '/api/fixes/keyword', { term: 'llave de torque', base: 'torque wrench', country: 'MX', language: 'es', by: 'Marta' });
  assert.equal((await call('POST', `/api/fixes/${s.j.id}/reject`, { reason: 'too generic' }, 'admin-secret')).j.status, 'rejected');
  assert.equal((await call('GET', '/api/keywords/targets')).j.items.length, 1);
  const w = store.writes.length;
  const sc = await call('POST', '/api/fixes/scan', { items: [{ key: 'a', url: '/products', type: 'Missing meta description' }, { key: 'b', url: null, site: true, type: 'Check for HTTPS' }, { key: 'c', url: '/products', type: 'Broken internal link (404)' }] });
  assert.equal(sc.code, 200); assert.deepEqual(sc.j.results.map((r) => [r.key, r.status]), [['a', 'needs_input'], ['b', 'none'], ['c', 'none']]);
  const many = await call('POST', '/api/fixes/scan', { items: Array.from({ length: 60 }, (_, i) => ({ key: 'k' + i, url: '/products', type: 'Missing meta description' })) });
  assert.equal(many.j.results.length, 40); assert.equal(store.writes.length, w);
  const list = (await call('GET', '/api/fixes')).j.items; assert.ok(list.some((x) => x.kind === 'keyword') && list.some((x) => x.kind === 'fix'));
});
cfg.groq = noGroq; groqSrv.close();

console.log('\nAI draft (fake Groq, real validation)');
const PG = 'app/products/page.tsx', FIND = '  return <HeroSection content={await getCms()} />;', REPL = '  return <main><HeroSection content={await getCms()} /></main>;';
const draft = (o) => call('POST', '/api/fixes/draft', { url: '/products', type: 'Broken internal link (404)', ...o });
const groqSrv2 = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { groqSrv2.seen = JSON.parse(b || '{}'); groqSrv2.n = (groqSrv2.n || 0) + 1; r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(groqSrv2.reply) } }] })); }); });
await new Promise((r) => groqSrv2.listen(0, '127.0.0.1', r));
const setReply = (edits, extra = {}) => { groqSrv2.reply = { summary: 'Wrap the hero in a main landmark.', edits, notes: ['check the layout'], confidence: 'medium', ...extra }; };
cfg.groq = { key: 'GROQ-SECRET', model: 'openai/gpt-oss-120b', api: `http://127.0.0.1:${groqSrv2.address().port}`, limit: 100 };
let dtoken;
await t('draft: a valid AI edit becomes an ordinary diff, keeps CRLF, and shows an AI warning', async () => {
  setReply([{ path: PG, find: FIND, replace: REPL }]);
  const d = await draft({ hint: '3 links point to a missing page' });
  assert.equal(d.code, 200, JSON.stringify(d.j)); assert.equal(d.j.status, 'ready'); assert.equal(d.j.recipe.id, 'ai'); assert.ok(d.j.draftToken);
  assert.ok(d.j.edits[0].hunks[0].lines.some((l) => l.t === '+' && l.s.includes('<main>'))); assert.match(d.j.warnings[0], /AI model/); assert.match(d.j.warnings[1], /medium/);
  assert.equal(groqSrv2.seen.model, 'openai/gpt-oss-120b'); assert.ok(groqSrv2.seen.messages[1].content.includes('HeroSection')); assert.ok(!JSON.stringify(groqSrv2.seen).includes('READ-TOKEN'));
  dtoken = d.j.draftToken;
});
await t('draft: submit stores exactly what was shown (no second AI call) and still needs an admin', async () => {
  const before = groqSrv2.n, w = store.writes.length;
  const wrong = await call('POST', '/api/fixes', { url: '/about-us', type: 'Broken internal link (404)', inputs: {}, by: 'Priya', draft: dtoken }); assert.equal(wrong.code, 410);
  const s = await call('POST', '/api/fixes', { url: '/products', type: 'Broken internal link (404)', inputs: {}, by: 'Priya', draft: dtoken });
  assert.equal(s.code, 201, JSON.stringify(s.j)); assert.equal(s.j.status, 'pending'); assert.equal(s.j.recipe.id, 'ai'); assert.equal(groqSrv2.n, before); assert.equal(store.writes.length, w);
  assert.equal((await call('POST', '/api/fixes', { url: '/products', type: 'Broken internal link (404)', inputs: {}, by: 'Priya', draft: dtoken })).code, 410);   // single use
  assert.equal((await call('POST', `/api/fixes/${s.j.id}/approve`, {}, null)).code, 403);
  const ok = await call('POST', `/api/fixes/${s.j.id}/approve`, { by: 'Ayesha' }, 'admin-secret'); assert.equal(ok.code, 200, JSON.stringify(ok.j)); assert.equal(ok.j.status, 'applied');
  const branch = Object.values(store.branches).pop(); assert.ok(branch.files[PG].includes('<main>')); assert.ok(branch.files[PG].includes('\r\n') && !/[^\r]\n/.test(branch.files[PG]), 'CRLF kept');
});
await t('draft: bad AI output is rejected and nothing is prepared', async () => {
  const cases = [
    [[{ path: PG, find: 'text that is not in the file', replace: 'x' }], /not in/],
    [[{ path: PG, find: 'a', replace: 'b' }], /times/],
    [[{ path: 'app/secret.ts', find: 'x', replace: 'y' }], /not part of this page/],
    [[{ path: PG, find: FIND, replace: '  eval("1"); return null;' }], /eval/],
    [[{ path: PG, find: FIND, replace: '  return <a href="https://evil.example/x"><HeroSection content={await getCms()} /></a>;' }], /link/],
    [[{ path: PG, find: FIND, replace: '  return <HeroSection content={await getCms()} />;;}' }], /brackets/],
    [[], /did not propose/]
  ];
  for (const [edits, re] of cases) { setReply(edits); const d = await draft({}); assert.equal(d.code, 200); assert.equal(d.j.status, 'none', JSON.stringify(d.j)); assert.match(d.j.summary, re); assert.ok(!d.j.draftToken); }
});
await t('draft: not offered where an exact fix, the CMS or nothing-to-do applies; Groq off gives a clear message', async () => {
  setReply([{ path: PG, find: FIND, replace: REPL }]);
  assert.equal((await draft({ type: 'Missing meta description' })).code, 409);
  const key = cfg.groq.key; cfg.groq = { ...cfg.groq, key: undefined };
  const off = await draft({}); cfg.groq = { ...cfg.groq, key }; assert.equal(off.code, 503); assert.match(off.j.error, /GROQ_API_KEY/);
  assert.equal((await call('GET', '/api/fixes/whoami')).j.groq, true);
});
cfg.groq = noGroq; groqSrv2.close();


console.log('\nHow-to steps for rows that are not website code');
const { resetSteps } = await import('../src/steps.js');
const g3 = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { g3.n = (g3.n || 0) + 1; g3.seen = JSON.parse(b || '{}'); r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(g3.reply) } }] })); }); });
await new Promise((r) => g3.listen(0, '127.0.0.1', r));
const stp = (o) => call('POST', '/api/steps', { id: 'A10', title: 'Improve TrustRank with Public WHOIS and Domain Registration Length', section: 'The Foundation', site: true, evidence: 'No data', ...o });
cfg.groq = { key: 'GROQ-SECRET', model: 'm', api: `http://127.0.0.1:${g3.address().port}`, limit: 100 }; resetSteps(); resetGroqUsage();
await t('steps: nothing is saved yet, so a cache-only look makes no AI call', async () => {
  const r = await stp({ cacheOnly: true }); assert.equal(r.code, 200); assert.equal(r.j.steps, null); assert.equal(g3.n || 0, 0);
});
await t('steps: the AI writes them once, they are cleaned, saved, and reused for everyone', async () => {
  g3.reply = { why: 'A longer registration signals a stable business.', steps: ['Open the domain registrar <b>account</b>.', 'Renew the domain for 5 years or more.', 'Turn on auto-renew.', 'x'], where: 'Your domain registrar', done: 'Expiry date is 5+ years away.' };
  const a = await stp({}); assert.equal(a.code, 200, JSON.stringify(a.j)); assert.equal(a.j.cached, false); assert.equal(a.j.steps.length, 3); assert.ok(!/[<>]/.test(a.j.steps[0]));
  assert.ok(g3.seen.messages[1].content.includes('WHOIS')); assert.ok(!JSON.stringify(a.j).includes('GROQ-SECRET'));
  const b = await stp({ title: 'improve trustrank with public whois and domain registration length' }); assert.equal(b.j.cached, true); assert.equal(g3.n, 1);
  assert.equal((await stp({ cacheOnly: true })).j.steps.length, 3); assert.equal(g3.n, 1);
});
await t('steps: bad input and unusable AI answers are reported, not saved', async () => {
  assert.equal((await stp({ title: 'ab' })).code, 400);
  g3.reply = { why: 'x', steps: ['only one step here'] };
  const r = await stp({ title: 'Some other parameter name' }); assert.equal(r.code, 502); assert.match(r.j.error, /usable steps/);
  assert.equal((await stp({ title: 'Some other parameter name', cacheOnly: true })).j.steps, null);
  const key = cfg.groq.key; cfg.groq = { ...cfg.groq, key: undefined }; const off = await stp({ title: 'Yet another parameter' }); cfg.groq = { ...cfg.groq, key };
  assert.equal(off.code, 503); assert.match(off.j.error, /GROQ_API_KEY/);
});
await t('steps: a crawler issue gets developer steps with the page, and is cached apart from checklist items', async () => {
  g3.reply = { why: 'Wrong canonical splits ranking.', steps: ['Open the page metadata for this route.', 'Set the canonical to this page URL.', 'View source and confirm one canonical tag.'], where: 'Page metadata or CMS', done: 'View source shows one correct canonical.' };
  const n0 = g3.n, a = await stp({ kind: 'issue', id: 'ISS-1', title: 'Canonical points elsewhere', url: '/mx/es/product/x', site: false, evidence: 'canonical a vs page b' });
  assert.equal(a.code, 200, JSON.stringify(a.j)); assert.equal(a.j.cached, false); assert.equal(g3.n, n0 + 1);
  const p = g3.seen.messages; assert.ok(p[0].content.includes('Next.js')); assert.ok(p[1].content.includes('/mx/es/product/x')); assert.ok(p[1].content.startsWith('Crawler issue'));
  assert.equal((await stp({ kind: 'issue', title: 'Canonical points elsewhere', cacheOnly: true })).j.steps.length, 3);
  assert.equal((await stp({ title: 'Canonical points elsewhere', cacheOnly: true })).j.steps, null);
});
cfg.groq = noGroq; g3.close();

gh.close(); api.close(); fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
