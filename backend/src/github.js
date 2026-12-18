// Read-only bridge to the website's GitHub repository, so the dashboard can show the code behind an SEO issue.
// The token (GITHUB_TOKEN) stays in this backend; the browser only ever receives file contents for the page being inspected.
// The caller never supplies a file path: a page URL is mapped to Next.js route files found in the repo's own file tree.
import { cfg, log } from './config.js';

const API = process.env.GITHUB_API || 'https://api.github.com';   // overridable so the fix flow can be tested against a local stub
const TTL_TREE = 10 * 60_000, TTL_FILE = 5 * 60_000;
const MAX_FILES = 8, MAX_BYTES = 250_000, MAX_LINES = 1500;

const cache = new Map();   // key -> { at, v }
const hit = (k, ttl) => { const c = cache.get(k); return c && Date.now() - c.at < ttl ? c.v : null; };
const put = (k, v) => { cache.set(k, { at: Date.now(), v }); if (cache.size > 400) cache.delete(cache.keys().next().value); return v; };

export const githubConfigured = () => !!cfg.github.token;

async function gh(path, accept = 'application/vnd.github+json') {
  const r = await fetch(API + path, {
    headers: { Authorization: 'Bearer ' + cfg.github.token, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tritorc-seo-dashboard' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!r.ok) {
    const e = new Error(r.status === 401 || r.status === 403 ? 'GitHub refused the token (check GITHUB_TOKEN and its access to ' + cfg.github.repo + ')' : r.status === 404 ? 'not found on GitHub' : 'GitHub returned HTTP ' + r.status);
    e.status = r.status; throw e;
  }
  return r;
}

// All file paths in the repo (one call, cached).
export async function tree() {
  const k = 'tree', c = hit(k, TTL_TREE); if (c) return c;
  const j = await (await gh(`/repos/${cfg.github.repo}/git/trees/${encodeURIComponent(cfg.github.branch)}?recursive=1`)).json();
  return put(k, { paths: j.tree.filter((n) => n.type === 'blob').map((n) => n.path), truncated: !!j.truncated });
}

export async function fileText(path) {
  const k = 'f:' + path, c = hit(k, TTL_FILE); if (c) return c;
  const r = await gh(`/repos/${cfg.github.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(cfg.github.branch)}`, 'application/vnd.github.raw+json');
  const t = await r.text();
  return put(k, t);
}

// ---- URL -> Next.js route file ---------------------------------------------------------------------------------------
const PAGE_RE = /^app\/(?:(.*)\/)?page\.(tsx|jsx|ts|js)$/;
const routeSegs = (dir) => (dir || '').split('/').filter((s) => s && !/^\(.*\)$/.test(s));   // "(default)" route groups are not part of the URL
const CODE_EXT = ['tsx', 'ts', 'jsx', 'js', 'mjs'];

function cleanPath(input) {
  let p = String(input || '/').trim();
  try { p = new URL(p, 'https://x.invalid').pathname; } catch { /* keep as is */ }
  p = decodeURIComponent(p).replace(/\/{2,}/g, '/');
  return p.length > 1 ? p.replace(/\/+$/, '') : '/';
}

// The site serves regional pages as /<country>/<locale>/<path> (e.g. /ae/en/about-us); the code lives at <path>.
function splitLocale(path) {
  const m = /^\/([a-z]{2})\/([a-z]{2}(?:-[A-Za-z]{2})?)(\/.*)?$/.exec(path);
  return m ? { country: m[1], locale: m[2], path: m[3] || '/' } : { country: null, locale: null, path };
}

// Score of a route's segments against the URL's segments: exact folder name 1, [dynamic] 0.5, catch-all 0.1; -1 = no match.
function fits(segs, want) {
  let score = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (/^\[\[?\.\.\./.test(s)) return score + 0.1;
    if (i >= want.length) return -1;
    if (/^\[.+\]$/.test(s)) score += 0.5;
    else if (s === want[i]) score += 1;
    else return -1;
  }
  return segs.length === want.length ? score : -1;
}
function matchRoute(paths, urlPath) {
  const want = urlPath.split('/').filter(Boolean);
  let best = null;
  for (const p of paths) {
    const m = PAGE_RE.exec(p); if (!m) continue;
    const sc = fits(routeSegs(m[1]), want);
    if (sc >= 0 && (!best || sc > best.sc)) best = { p, sc };
  }
  return best && best.p;
}

// Layouts that wrap the page (root layout down to the page's own folder).
function layoutsFor(paths, pagePath) {
  const parts = pagePath.split('/').slice(0, -1), out = [];
  for (let n = 1; n <= parts.length; n++) {
    const dir = parts.slice(0, n).join('/');
    const f = paths.find((p) => new RegExp('^' + dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/layout\\.(tsx|jsx|ts|js)$').test(p));
    if (f) out.push(f);
  }
  return out;
}

// Files the page imports (one level): relative imports and the "@/" alias.
function importsOf(paths, from, src) {
  const dir = from.split('/').slice(0, -1), out = [];
  const set = new Set(paths);
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']((?:\.{1,2}\/|@\/)[^"']+)["']/g)) {
    let spec = m[1], parts;
    if (spec.startsWith('@/')) parts = spec.slice(2).split('/');
    else { parts = [...dir]; for (const s of spec.split('/')) { if (s === '.') continue; if (s === '..') parts.pop(); else parts.push(s); } }
    const base = parts.join('/');
    const cand = [base, ...CODE_EXT.map((e) => base + '.' + e), ...CODE_EXT.map((e) => base + '/index.' + e)].find((c) => set.has(c));
    if (cand && /\.(tsx|ts|jsx|js|mjs)$/.test(cand) && !out.includes(cand)) out.push(cand);
  }
  return out;
}

// ---- issue type -> what to look for ------------------------------------------------------------------------------------
// First rule whose `type` matches the crawler's issue name wins. `find` marks lines in the code; `extra` are repo-wide files worth showing.
const RULES = [
  { type: /meta description/i, find: /description/i, hint: 'Look for "description" inside generateMetadata() / the metadata export (or a <meta name="description"> tag).' },
  { type: /title/i, find: /generateMetadata|metadata|<title|\btitle\s*[:=]|seoTitle/i, hint: 'Look for the page "title" in generateMetadata() / the metadata export. Duplicates usually mean one title is reused by many pages.' },
  { type: /\bh1\b/i, find: /<h1|<H1|as=["']h1["']|level=\{?1/i, hint: 'Look for <h1>. A page should have exactly one, describing the page.' },
  { type: /canonical|hreflang/i, find: /canonical|alternates|hreflang|languages\s*:/i, hint: 'Look for "alternates" / "canonical" in generateMetadata(). It should point to this page\'s own final URL.', extra: ['next.config.js', 'middleware.ts'] },
  { type: /noindex/i, find: /noindex|robots|index\s*:\s*false/i, hint: 'Look for "robots" / "noindex" in the metadata (and in public/robots.txt).', extra: ['public/robots.txt'] },
  { type: /alt attribute|alt text|image/i, find: /<img|<Image|\balt\s*=|\balt\s*:/i, hint: 'Look for <Image> / <img> without a meaningful alt prop.' },
  { type: /structured data|json-?ld|schema/i, find: /ld\+json|application\/ld|jsonLd|JsonLd|schema\.org|@type/i, hint: 'Look for a JSON-LD <script type="application/ld+json"> block (Organization / Product / Article).' },
  { type: /lang attribute/i, find: /<html|\blang\s*=/i, hint: 'The lang attribute is set on <html> in the root layout.' },
  { type: /redirect|not reachable|broken|404/i, find: /redirect|rewrite|permanent|notFound|\bhref\s*=/i, hint: 'Check redirects in next.config.js / middleware.ts and the links (href) on this page.', extra: ['next.config.js', 'middleware.ts'] },
  { type: /slow server/i, find: /force-dynamic|revalidate|cache|fetch\(/i, hint: 'Look at caching: "force-dynamic" / "revalidate" and the data fetches this page makes.' },
  { type: /internal link|orphan/i, find: /<Link|\bhref\s*=/i, hint: 'Look for <Link href=...> to related pages; orphan pages also need a link from a hub or the menu.' },
  { type: /thin content|words/i, find: /<p[ >]|<h2|content/i, hint: 'The visible copy is rendered here, but it may come from the CMS (Strapi), in which case the text itself must be edited there.' }
];
// Plain words for the code window: what the highlighted lines are, and which lines look like the actual problem.
const LOOK = ['the meta description', 'the page title', 'the H1 heading', 'the canonical / hreflang tags', 'noindex / robots settings', 'images (<img> / <Image> tags)', 'JSON-LD structured data', 'the <html lang> attribute', 'redirects and links', 'caching settings', 'internal links (<Link> / href)', 'the page text'];
RULES.forEach((r, i) => { r.look = LOOK[i]; });
RULES[4].bad = (lines, i) => /noindex|index\s*:\s*false/i.test(lines[i]);                       // noindex: these lines hide the page from Google
RULES[5].bad = (lines, i) => {                                                                     // image tag with no alt (the tag may span several lines)
  if (!/<img\b|<Image\b/.test(lines[i])) return false;
  let tag = ''; for (let k = i; k < Math.min(lines.length, i + 10); k++) { tag += ' ' + lines[k]; if (/\/>|<\/img>|[^=]>\s*$/.test(lines[k])) break; }
  return !/\balt\s*=|\balt\s*:|\{\.\.\./.test(tag);
};
const CWV_RULES = [
  { type: /^Speed \(images\)/, find: /<img\b|<Image\b|priority|fetchPriority|loading\s*=|sizes\s*=|next\/image|placeholder/i, look: 'images (<Image> / <img>, priority, loading, sizes)', hint: 'Look at how images are rendered. The largest image above the fold should use next/image with priority (no loading="lazy"), explicit width/height and a sizes prop; serve WebP/AVIF at the size it is shown.', bad: (l, i) => /loading\s*=\s*["']lazy/.test(l[i]) },
  { type: /^Speed \(layout\)/, find: /<img\b|<Image\b|<iframe|<video|width\s*=|height\s*=|aspect-|min-h-|skeleton|position:\s*fixed|sticky/i, look: 'elements that can shift the layout (images, iframes, banners without a size)', hint: 'Layout shifts come from media or banners with no reserved space. Give every image, iframe and video a width and height (or an aspect-ratio box), and reserve space for anything injected later (cookie bar, chat widget).' },
  { type: /^Speed \(fonts\)/, find: /next\/font|@font-face|fonts\.googleapis|font-display|\.woff|preload/i, look: 'font loading (next/font, @font-face, Google Fonts links)', hint: 'Load fonts with next/font (it self-hosts and sets font-display: swap) instead of a Google Fonts <link>, and keep to one or two families and weights.' },
  { type: /^Speed \(css\)/, find: /\.css['"]|@import|<link\b|<style|tailwind|globals\.css|stylesheet/i, look: 'stylesheets and <link> tags', hint: 'Render-blocking CSS: look for large global stylesheets, @import chains and third-party CSS links in the layouts. Keep the CSS needed for the first screen small.', extra: ['app/globals.css', 'src/app/globals.css', 'styles/globals.css'] },
  { type: /^Speed \(scripts\)/, find: /<Script\b|<script\b|next\/script|strategy\s*=|dynamic\(|import\(|useEffect|"use client"|'use client'|gtag|googletagmanager|clarity|hotjar|fbq|setInterval/i, look: 'scripts (third-party tags, next/script, client components)', hint: 'Slow interaction (INP) and blocking time come from JavaScript. Load third-party tags with next/script strategy="lazyOnload" or "afterInteractive", split heavy client components with dynamic(), and avoid making whole pages "use client".', bad: (l, i) => /<script\b(?![^>]*(async|defer|type=["']application\/ld))/.test(l[i]) || /strategy\s*=\s*["']beforeInteractive/.test(l[i]) },
  { type: /^Speed \(server\)/, find: /force-dynamic|revalidate|cache|fetch\(|redirect|headers\(|cookies\(/i, look: 'caching and server rendering settings', hint: 'A slow first byte means the page is built on every request. Look for "force-dynamic", fetches without caching, and cookies()/headers() calls that opt the page out of static rendering; set revalidate where the content allows.', extra: ['next.config.js', 'next.config.mjs', 'middleware.ts'] },
  { type: /^Speed \(/, find: null, look: 'the page code', hint: 'No specific pattern for this issue: showing the page, its layouts and what it imports.' }
];
RULES.unshift(...CWV_RULES);
const ruleFor = (type) => RULES.find((r) => r.type.test(type || '')) || { find: null, hint: 'No specific pattern for this issue type: showing the page code.' };

const findInfo = (re) => (re ? { src: re.source, flags: re.flags.replace(/[gy]/g, ''), mark: re.source !== '.' } : null);
const isSource = (p) => /\.(tsx|jsx|ts|js|mjs|json|txt|css)$/.test(p);

// Site-wide checklist parameters are not tied to one page: map each to the repo files where that setting lives.
// A parameter that matches none of these is not a website-code change (accounts, tools, content work), and the window says so.
const LAYOUTS = ['app/layout.tsx', 'app/(default)/layout.tsx'];
const SITE_EXTRA = ['public/robots.txt', 'next-sitemap.config.js'];   // site-wide files the fix recipes may change
const SITE_RULES = [
  { re: /robots/i, files: ['public/robots.txt', 'app/robots.ts', 'app/robots.txt'], find: /./, hint: 'robots.txt decides what search engines may crawl. Check it allows the pages that should rank and points to the sitemap.' },
  { re: /sitemap/i, files: ['next-sitemap.config.js', 'public/sitemap.xml'], find: /sitemap|siteUrl|exclude|priority/i, hint: 'The sitemap is generated by next-sitemap. Check siteUrl and the excluded paths.' },
  { re: /heat ?map|session|clarity|hotjar/i, files: LAYOUTS, find: /clarity|hotjar|heatmap|hjid/i, hint: 'Look for a Microsoft Clarity / Hotjar script in the layout (or in Google Tag Manager). If nothing is found here it is probably set up inside Tag Manager.' },
  { re: /tag manager|gtm|analytics|ga4|search console|bing|verification|pixel/i, files: LAYOUTS, find: /googletagmanager|\bgtm\b|gtag|G-[A-Z0-9]{6,}|GTM-|analytics|verification|msvalidate/i, hint: 'Look for the Google Tag Manager / Analytics snippet and the Search Console / Bing verification tags in the layout.' },
  { re: /schema|structured data|json-?ld/i, files: LAYOUTS, find: /ld\+json|application\/ld|jsonLd|JsonLd|schema\.org|@type/i, hint: 'Look for site-wide JSON-LD (Organization / WebSite) in the layout.' },
  { re: /https|ssl|redirect|www|canonical|301|404|trailing slash/i, files: ['next.config.js', 'middleware.ts'], find: /redirect|rewrite|https|www|permanent|trailingSlash/i, hint: 'Redirects, HTTPS and www handling are configured in next.config.js and middleware.ts.' },
  { re: /cache|cdn|compress|gzip|brotli|minif|lazy|image|speed|performance|core web|up to date|librar|framework/i, files: ['next.config.js', 'package.json'], find: /images|compress|cache|headers|minify|swc|"next"|"react"/i, hint: 'Performance and software-version settings live in next.config.js, and package.json lists the framework and library versions.' }
];

const SITE_WHY = ['robots.txt is the first file search engines read. It says which pages they may crawl.', 'This config builds the sitemap, the list of pages sent to search engines.', 'The root layout wraps every page, so a site-wide Clarity or Hotjar script is added here (or in Tag Manager).', 'The root layout wraps every page, so site-wide tags (Tag Manager, analytics, verification codes) are added here.', 'The root layout wraps every page, so site-wide structured data (Organization, WebSite) is added here.', 'next.config.js and middleware.ts are where redirect, https and www rules are set.', 'next.config.js holds the speed settings and package.json lists the framework and library versions.'];
const SITE_LOOK = ['the whole file', 'the sitemap settings', 'a Clarity / Hotjar script', 'Tag Manager, analytics and verification tags', 'JSON-LD structured data', 'redirect and https rules', 'caching, image and version settings'];
SITE_RULES.forEach((r, i) => { r.why = SITE_WHY[i]; r.look = SITE_LOOK[i]; });
const missText = (look) => `Nothing about ${look} was found in these files, so it is probably set up somewhere else (for example in Tag Manager, a plugin or the CMS).`;

export async function inspectIssue(rawUrl, rawType, site = false) {
  const g = cfg.github, base = `https://github.com/${g.repo}`;
  const type = String(rawType || '').slice(0, 120), full = cleanPath(rawUrl), { country, locale, path } = splitLocale(full);
  const rule = ruleFor(type), { paths, truncated } = await tree();
  const out = { repo: g.repo, branch: g.branch, repoUrl: base, url: full, route: path, country, locale, hint: rule.hint, files: [], notes: [], searchUrl: `${base}/search?q=${encodeURIComponent(path === '/' ? 'page' : path.split('/').pop())}&type=code` };
  if (truncated) out.notes.push('The repository is very large, so GitHub returned a partial file list; the match below may be incomplete.');
  if (country === 'us') out.notes.push('US pages may be built from mock/react-site and published to public/us-app (see scripts/publish-us-site.mjs).');
  if (country) out.notes.push(`Regional URL: code is shared across regions, so this uses the route "${path}". Regional text can also come from the CMS.`);

  if (site) {
    const sr = SITE_RULES.find((r) => r.re.test(type));
    const files = sr ? sr.files.filter((f) => paths.includes(f)) : [];
    out.siteWide = true; out.route = 'site-wide'; out.matched = null;
    if (!sr || !files.length) { out.noCode = true; out.hint = 'Nothing in the website code to check for this parameter.'; out.notes.push('This is a site-wide parameter that is usually done outside the website code (an account, a tool, or content work). Tick it by hand when it is done.'); return out; }
    out.hint = sr.hint; out.look = sr.look; out.find = findInfo(sr.find); out.notes = out.notes.filter((n) => !n.startsWith('Regional'));
    const loaded = await Promise.all(files.map(async (p) => { try { return { p, text: await fileText(p) }; } catch { return null; } }));
    for (const it of loaded) {
      if (!it) continue;
      if (it.text.length > MAX_BYTES) { out.files.push({ path: it.p, tooLarge: true, matches: [], lines: 0, content: '', url: `${base}/blob/${g.branch}/${it.p}` }); continue; }
      const lines = it.text.split(/\r?\n/), matches = [];
      lines.forEach((l, i) => { if (sr.find.test(l)) matches.push(i + 1); });
      out.files.push({ path: it.p, lines: lines.length, matches: matches.slice(0, 200), content: lines.slice(0, MAX_LINES).join('\n'), truncated: lines.length > MAX_LINES, url: `${base}/blob/${g.branch}/${it.p.split('/').map(encodeURIComponent).join('/')}`, isPage: false, why: sr.why });
    }
    out.files.sort((a, b) => b.matches.length - a.matches.length);
    if (!out.files.some((f) => f.matches && f.matches.length)) out.miss = missText(sr.look);
    return out;
  }
  let page = matchRoute(paths, path);
  // speed issues are mostly shared code (layouts, tags, styles): when this URL has no page file of its own (regional / ad landing pages), look at the home page and the layouts around it
  if (!page && /^Speed \(/.test(type)) { page = matchRoute(paths, "/"); if (page) out.notes.push(`No page file in the repo matches ${path}, so this shows the code every page shares: the home page and its layouts. Speed fixes there apply to this page too.`); }
  if (!page) { out.notes.push(`No page file in the repo matches ${path}. The page may be served by the CMS, a redirect, or a different app. Use the repository search link.`); return out; }
  out.matched = page;
  if (/\[[^\]]+\]/.test(page)) out.notes.push(`This URL is served by the dynamic route "${page}". The same template renders many pages, and each page's own text/data comes from data files or the CMS.`);

  // Candidates: page, its layouts, then what the page imports (one level), then repo-wide files for this issue type.
  const lay = layoutsFor(paths, page), cand = [page, ...lay];
  const pageSrc = await fileText(page), imp = importsOf(paths, page, pageSrc);
  for (const f of imp) if (!cand.includes(f)) cand.push(f);
  for (const f of rule.extra || []) if (paths.includes(f) && !cand.includes(f)) cand.push(f);

  // Fetch the candidates in parallel (cached for 5 minutes), then scan them for the lines that matter for this issue.
  const loaded = await Promise.all(cand.filter(isSource).slice(0, MAX_FILES + 4).map(async (p) => {
    try { return { p, text: p === page ? pageSrc : await fileText(p) }; } catch (e) { log('github file skipped:', p, e.message); return null; }
  }));
  const picked = [];
  for (const it of loaded) {
    if (!it) continue;
    const { p, text } = it;
    if (text.length > MAX_BYTES) { picked.push({ path: p, tooLarge: true, matches: [], lines: 0, content: '', score: 0 }); continue; }
    const lines = text.split(/\r?\n/), matches = [];
    const bad = [];
    if (rule.find) lines.forEach((l, i) => { if (rule.find.test(l)) { matches.push(i + 1); if (rule.bad && rule.bad(lines, i)) bad.push(i + 1); } });
    const why = p === page ? `This is the page file for ${path}. The page's own content and settings live here.` : lay.includes(p) ? 'A layout that wraps this page. Whatever it sets applies to every page under it.' : imp.includes(p) ? 'The page imports this file, so it renders part of this page.' : 'A site-wide config file that also affects this page.';
    picked.push({ path: p, why, bad: bad.slice(0, 200), lines: lines.length, matches: matches.slice(0, 200), content: lines.slice(0, MAX_LINES).join('\n'), truncated: lines.length > MAX_LINES, score: matches.length });
  }
  // The page's own file first (that is where metadata normally lives), then files with hits, most hits first.
  const rank = (f) => (f.path === page ? 0 : f.score > 0 ? 1 : 2);
  picked.sort((a, b) => rank(a) - rank(b) || b.score - a.score);
  out.files = picked.filter((f, i) => i < MAX_FILES && (f.score > 0 || f.path === page || i < 3)).map(({ score, ...f }) => ({ ...f, url: `${base}/blob/${g.branch}/${f.path.split('/').map(encodeURIComponent).join('/')}`, isPage: f.path === page }));
  out.look = rule.look || null; out.find = findInfo(rule.find);
  if (rule.find && !out.files.some((f) => f.matches && f.matches.length)) out.miss = missText(rule.look || 'this');
  return out;
}

// Everything a fix recipe needs for one URL: the page file, its layouts and its imports, with their text (or, for site-wide items, the layouts).
export async function codeContext(rawUrl, site = false) {
  const g = cfg.github, full = cleanPath(rawUrl), { country, locale, path } = splitLocale(full), { paths } = await tree();
  const ctx = { repo: g.repo, branch: g.branch, url: full, path, route: path, country, locale, site: !!site, pageFile: null, layoutFiles: [], files: [] };
  const load = async (list) => (await Promise.all(list.filter(isSource).map(async (p) => { try { return { path: p, text: await fileText(p) }; } catch { return null; } }))).filter(Boolean);
  if (site) { ctx.layoutFiles = LAYOUTS.filter((f) => paths.includes(f)); ctx.files = await load([...ctx.layoutFiles, ...SITE_EXTRA.filter((f) => paths.includes(f))]); return ctx; }
  const page = matchRoute(paths, path);
  if (!page) return ctx;
  ctx.pageFile = page; ctx.route = page;
  ctx.layoutFiles = layoutsFor(paths, page);
  const pageSrc = await fileText(page), cand = [page, ...ctx.layoutFiles];
  for (const f of importsOf(paths, page, pageSrc)) if (!cand.includes(f)) cand.push(f);
  ctx.files = await load(cand.slice(0, MAX_FILES + 4));
  return ctx;
}
