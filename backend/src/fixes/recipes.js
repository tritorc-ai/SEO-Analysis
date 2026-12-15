// Fix recipes: given the website code behind an SEO issue (from github.js codeContext) and the values a person typed in,
// each recipe returns the exact file changes it would make, or says why it cannot.
//
// Result shape (always): { recipe:{id,label}, status, summary, needs:[field], edits:[{path,before,after}], warnings:[], notes:[], cms?, snippet? }
//   status: needs_input | ready | already | nochange | cms | manual | none | error
// Safety rules every recipe follows:
//   * it only patches what it can find with certainty (a plain string in the code); text that comes from the CMS is never overwritten,
//   * typed values are written through JSON.stringify / validated patterns, so they cannot add code,
//   * after patching, the file's brackets must still balance, otherwise the recipe reports an error instead of a change.
import { cfg } from '../config.js';
import { codeChars, matchClose, topProps, isStringLiteral, stringValue, lit, tagAt, lineOf, indentAt, withEol } from './text.js';

const norm = (v, max = 500) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const lf = (t) => t.replace(/^﻿/, '').replace(/\r\n/g, '\n');
const rebuild = (orig, newLf) => withEol(orig, () => newLf);
const field = (o) => ({ type: 'text', required: true, value: '', ...o });
const origin = () => cfg.siteUrl;
const balanced = (t) => { let d = 0; for (const x of codeChars(t)) { if (/[({[]/.test(x.c)) d++; else if (/[)}\]]/.test(x.c)) d--; } return d === 0; };
const done = (recipe, status, summary, extra = {}) => ({ recipe: { id: recipe.id, label: recipe.label }, status, summary, needs: [], edits: [], warnings: [], notes: [], ...extra });

function makeEdits(recipe, pairs) {   // pairs: [{path, before, after}] -> verified edits
  const edits = [];
  for (const p of pairs) {
    if (p.after == null || p.after === p.before) continue;
    if (balanced(lf(p.before)) && !balanced(lf(p.after))) return { error: `The change to ${p.path} would leave unbalanced brackets, so it was not generated.` };
    edits.push(p);
  }
  return { edits };
}

// ---- metadata object ----------------------------------------------------------------------------------------------------
// The object a Next.js page exports as its metadata: `export const metadata = {...}` or the object returned by generateMetadata().
export function findMetaObject(text) {
  const c = /export\s+const\s+metadata\b[^=\n]*=\s*\{/.exec(text);
  if (c) { const open = c.index + c[0].length - 1, close = matchClose(text, open); if (close > 0) return { open, close, kind: 'const' }; }
  const g = /(?:function|const)\s+generateMetadata\b/.exec(text);
  if (!g) return null;
  const po = text.indexOf('(', g.index + g[0].length), pc = po < 0 ? -1 : matchClose(text, po);
  if (pc < 0) return null;
  const bo = text.indexOf('{', pc), bc = bo < 0 ? -1 : matchClose(text, bo);
  if (bc < 0) return null;
  const items = codeChars(text, bo, bc + 1), depthAt = (p) => { let d = 0; for (const x of items) { if (x.i >= p) break; d += /[({[]/.test(x.c) ? 1 : /[)}\]]/.test(x.c) ? -1 : 0; } return d; };
  let best = null;
  for (const m of text.slice(bo, bc).matchAll(/return\s*\(?\s*\{/g)) {
    const open = bo + m.index + m[0].length - 1;
    if (depthAt(open) > 1 + (/\(\s*\{$/.test(m[0]) ? 1 : 0)) continue;   // a return inside a nested block
    const close = matchClose(text, open);
    if (close > 0 && topProps(text, open, close).length) best = { open, close, kind: 'fn' };
  }
  return best;
}

function insertProp(text, obj, key, valueSrc, afterKey) {
  const props = topProps(text, obj.open, obj.close), after = afterKey ? props.find((p) => p.key === afterKey) : null;
  const multi = /^[ \t]*\n/.test(text.slice(obj.open + 1, obj.close));
  const indent = multi ? (props.length ? indentAt(text, props[0].s) : indentAt(text, obj.open) + '  ') : '';
  const piece = key + ': ' + valueSrc;
  if (after) return text.slice(0, after.ve) + (multi ? ',\n' + indent + piece : ', ' + piece) + text.slice(after.ve);
  if (!props.length) return text.slice(0, obj.open + 1) + (multi ? '\n' + indent + piece + ',\n' : ' ' + piece + ' ') + text.slice(obj.open + 1);
  return text.slice(0, obj.open + 1) + (multi ? '\n' + indent + piece + ',' : ' ' + piece + ',') + text.slice(obj.open + 1);
}

// Metadata that exists but is not a plain object we can edit (e.g. generateMetadata() returning cmsMetadata(...)): adding a second
// metadata export would break the Next.js build, so recipes must never insert one next to it.
function opaqueMetadata(text) {
  if (!/generateMetadata|export\s+const\s+metadata\b|export\s*\{[^}]*\bmetadata\b/.test(text)) return null;
  const g = /(?:function|const)\s+generateMetadata\b/.exec(text);
  let via = '';
  if (g) { const body = text.slice(g.index), m = /return\s+(?:await\s+)?([A-Za-z_$][\w$.]*)\s*\(/.exec(body); if (m) via = m[1] + '(...)'; }
  return { via: via || 'a function or an import' };
}
const pageFileOf = (ctx) => ctx.pageFile && ctx.files.find((f) => f.path === ctx.pageFile);

// ---- title / meta description -----------------------------------------------------------------------------------------
function metaRecipe(key, o) {
  const R = {
    id: 'meta-' + key, label: o.label,
    match: (type, site) => !site && o.re.test(type),
    run(ctx, raw) {
      const page = pageFileOf(ctx);
      if (!page) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
      const text = lf(page.text), obj = findMetaObject(text), where = ctx.path;
      let mode = 'insert', current = '', expr = '';
      if (obj) {
        const props = topProps(text, obj.open, obj.close), p = props.find((x) => x.key === key);
        if (p) { const v = text.slice(p.vs, p.ve); if (isStringLiteral(v)) { mode = 'replace'; current = stringValue(v); } else { mode = 'cms'; expr = v.trim(); } }
        else if (props.some((x) => x.spread && new RegExp('\\b' + key + '\\s*:').test(text.slice(x.s, x.e)))) { mode = 'cms'; expr = '(set conditionally in a spread, for regional pages only)'; }
      } else if (opaqueMetadata(text)) { mode = 'cms'; expr = opaqueMetadata(text).via; }
      else if (/^\s*['"]use client['"]/.test(text) || !/export\s+default/.test(text)) mode = 'manual';
      const help = [`Write one sentence for the ${o.noun} of ${where}.`, `Aim for ${o.min}-${o.max} characters so search engines do not cut it.`, o.tip];
      const needs = [field({ key, label: o.label, type: key === 'description' ? 'textarea' : 'text', value: current, placeholder: o.placeholder, min: o.min, max: o.max, help: o.help, howTo: help })];
      if (mode === 'cms') return done(R, 'cms', expr.startsWith('(') ? `The ${o.noun} of this page is only set for regional pages, and its text comes from CMS data, not from the code.` : /\(\.\.\.\)$|^a function/.test(expr) ? `The metadata of this page is built by ${expr}, so its ${o.noun} comes from the CMS or other data, not from text in the code.` : `The ${o.noun} of this page is not typed in the code. It is built from ${expr.length > 90 ? expr.slice(0, 90) + '...' : expr}, so it comes from the CMS.`, {
        cms: { field: key, expr, steps: [`Open the Strapi admin and find the entry for ${where}.`, `Edit its SEO ${o.noun} field${expr.startsWith('(') || expr.length > 60 || /\(\.\.\.\)$|^a function/.test(expr) ? '' : ' (the one that feeds ' + expr + ')'}.`, 'Save and publish. The live page refreshes on the next revalidation, and the next daily crawl confirms it.'] },
        notes: ['No code change is needed or offered: overwriting a CMS value in code would hide the CMS field from editors.'] });
      if (mode === 'manual') return done(R, 'manual', `This page file has no metadata export and cannot get one automatically (client component or no default export).`, { snippet: `export const metadata = { ${key}: "..." };` });
      const v = norm(raw[key], 400);
      const dup = /duplicate/i.test(ctx.type || '');
      if (!v) return done(R, 'needs_input', mode === 'replace' ? (dup ? `This ${o.noun} is also used on other pages. Write a different one for this page below.` : `The ${o.noun} is typed in the code. Edit it below to see the change.`) : (dup ? `This page has no ${o.noun} of its own, so it shows the shared one from the layout. That is why many pages have the same text. Write one just for this page below.` : `The page has no ${o.noun} in its code. Type one below to see the change.`), { needs });
      if (mode === 'replace' && v === current) return done(R, 'nochange', 'That is already the current value.', { needs });
      const warnings = [];
      if (v.length < o.min) warnings.push(`Only ${v.length} characters: shorter than the ${o.min} recommended.`);
      if (v.length > o.max) warnings.push(`${v.length} characters: longer than the ${o.max} that search results usually show.`);
      let after;
      if (mode === 'replace') { const props = topProps(text, obj.open, obj.close), p = props.find((x) => x.key === key); after = text.slice(0, p.vs) + lit(v) + text.slice(p.ve); }
      else if (obj) after = insertProp(text, obj, key, lit(v), key === 'description' ? 'title' : null);
      else { const at = text.search(/^export\s+default/m); after = text.slice(0, at) + `export const metadata = {\n  ${key}: ${lit(v)},\n};\n\n` + text.slice(at); }
      const r = makeEdits(R, [{ path: page.path, before: page.text, after: rebuild(page.text, after) }]);
      if (r.error) return done(R, 'error', r.error, { needs });
      return done(R, 'ready', `${mode === 'replace' ? 'Replaces' : 'Adds'} the ${o.noun} in ${page.path}.`, { needs, edits: r.edits, warnings, notes: ctx.country ? [`Regional URL: this file serves every region, so the change applies to all of them.`] : [] });
    }
  };
  return R;
}

// ---- canonical --------------------------------------------------------------------------------------------------------
const HOST_RE = /https?:\/\/(?:www\.)?tritorc\.com/g;
const canonical = {
  id: 'canonical', label: 'Canonical URL',
  match: (type, site) => (site ? /single www|www version|one www/i.test(type) : /canonical/i.test(type)),
  run(ctx, raw) {
    const R = canonical, o = norm(raw.origin, 100).replace(/\/+$/, '') || origin();
    const needs = [field({ key: 'origin', label: 'Site address used in canonical URLs', value: o, placeholder: 'https://www.tritorc.com', help: 'The one address every canonical URL must start with (same scheme and www/non-www as the live site).', howTo: ['Open the live site in a browser and look at the address bar: copy everything up to the end of the domain.', 'It must match what the site redirects to, for example https://www.tritorc.com (with www) if tritorc.com redirects to www.', 'No trailing slash.'] })];
    if (!/^https?:\/\/[a-z0-9.-]+$/i.test(o)) return done(R, 'needs_input', 'Enter the site address as scheme + domain only, for example https://www.tritorc.com.', { needs });
    const page = ctx.site ? null : pageFileOf(ctx); if (!ctx.site && !page) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
    const targets = ctx.files.filter((f) => f.path === ctx.pageFile || ctx.layoutFiles.includes(f.path)), notes = [];
    if (ctx.site && !targets.length) return done(R, 'none', 'No layout file was found in the repository.', { needs });
    const cur = new Map(targets.map((f) => [f.path, lf(f.text)]));
    for (const f of targets) {                                   // 1) every canonical / metadataBase address uses the chosen host
      let n = 0;
      const out = cur.get(f.path).split('\n').map((l) => (!/canonical|metadataBase/.test(l) ? l : l.replace(HOST_RE, (m) => { if (m === o) return m; n++; return o; })));
      if (n) { cur.set(f.path, out.join('\n')); if (ctx.layoutFiles.includes(f.path)) notes.push(f.path + ' is a layout: the change applies to every page under it.'); }
    }
    const ptext = page ? cur.get(page.path) : null;                            // 2) a page with no canonical of its own inherits the layout's one (normally the home page)
    if (page && !/canonical/.test(ptext)) {
      const obj = findMetaObject(ptext), val = o + (ctx.path === '/' ? '' : ctx.path);
      const op = obj ? null : opaqueMetadata(ptext);
      if (op) return done(R, 'manual', 'This page\'s metadata is built by ' + op.via + ', so a canonical cannot be added here safely. Set it where that metadata is built (page has no canonical of its own, so it inherits the layout\'s).', { needs, snippet: 'alternates: { canonical: ' + lit(val) + ' }' });
      if (!obj) return done(R, 'manual', 'This page has no metadata object to add a canonical to, so it inherits the layout\'s canonical.', { needs, snippet: 'export const metadata = { alternates: { canonical: ' + lit(val) + ' } };' });
      cur.set(page.path, insertProp(ptext, obj, 'alternates', '{ canonical: ' + lit(val) + ' }', 'description'));
      notes.push('The page had no canonical of its own, so it inherited the layout\'s (the home page). This adds ' + val + '.');
    }
    const pairs = targets.map((f) => ({ path: f.path, before: f.text, after: rebuild(f.text, cur.get(f.path)) }));
    const r = makeEdits(R, pairs); if (r.error) return done(R, 'error', r.error, { needs });
    if (!r.edits.length) return done(R, 'already', ctx.site ? 'The layout\'s canonical and metadataBase already use ' + o + '. If the site still answers on both www and non-www, the redirect is set in next.config.js, middleware.ts or Cloudflare.' : 'Every canonical URL in this page\'s code already starts with ' + o + '.', { needs });
    return done(R, 'ready', 'Makes the canonical URL use ' + o + ' in ' + r.edits.length + ' file' + (r.edits.length > 1 ? 's' : '') + '.', { needs, edits: r.edits, notes });
  }
};

// ---- image alt text ---------------------------------------------------------------------------------------------------
const MAX_ALT = 8;
function missingAlts(ctx) {
  const list = []; let spreads = 0, total = 0;
  for (const f of ctx.files) {
    const text = lf(f.text);
    for (const m of text.matchAll(/<(Image|img)\b/g)) {
      const t = tagAt(text, m.index); if (!t) continue;
      const src = text.slice(t.start, t.end);
      total++;
      if (/\balt\s*=/.test(src)) continue;
      if (/\{\s*\.\.\./.test(src)) { spreads++; continue; }
      const s = /\bsrc\s*=\s*(?:"([^"]*)"|\{([^}]*)\})/.exec(src);
      list.push({ path: f.path, at: m.index, name: m[1], line: lineOf(text, m.index), src: s ? (s[1] || s[2] || '').trim().slice(0, 80) : '' });
    }
  }
  return { list, spreads, total };
}
const alt = {
  id: 'alt-text', label: 'Image alt text',
  match: (type, site) => !site && /\balt (attribute|text)|missing alt|\balt\b.*\bimages?\b|images?\b.*\balt\b/i.test(type),
  run(ctx, raw) {
    const R = alt, { list, spreads, total } = missingAlts(ctx), shown = list.slice(0, MAX_ALT);
    if (!ctx.pageFile) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
    const notes = [];
    if (list.length > MAX_ALT) notes.push(`${list.length - MAX_ALT} more images without alt text were found; fix these first, then run it again.`);
    if (spreads) notes.push(`${spreads} image tag${spreads > 1 ? 's' : ''} pass props through {...spread}; their alt text may be set elsewhere and was left alone.`);
    if (!list.length) return done(R, 'already', total ? `All ${total} image tag${total > 1 ? 's' : ''} in this page\'s files already have an alt attribute.` : 'No image tags were found in this page\'s files (images may sit in deeper components or in CMS content).', { notes: [...notes, 'If the crawler still reports missing alt text, the images may come from CMS rich text, which is edited in Strapi.'] });
    const needs = shown.map((x, k) => field({ key: 'alt_' + k, label: `Image ${k + 1}: ${x.src || '<' + x.name + '>'}`, required: false, value: '', placeholder: 'Describe what the image shows', min: 5, max: 125, help: `${x.path}, line ${x.line}`, howTo: ['Open the live page, find this image and describe what it shows in about 5-15 words.', 'Do not start with "image of" or "picture of". Mention the product name if it is a product photo.', 'Leave the box empty for purely decorative images; they will be left unchanged.'] }));
    const values = shown.map((x, k) => ({ x, v: norm(raw['alt_' + k], 125) })).filter((z) => z.v);
    if (!values.length) return done(R, 'needs_input', `${list.length} image${list.length > 1 ? 's have' : ' has'} no alt text. Describe at least one below to see the change.`, { needs, notes });
    const byFile = new Map();
    for (const z of values) { if (!byFile.has(z.x.path)) byFile.set(z.x.path, []); byFile.get(z.x.path).push(z); }
    const pairs = [];
    for (const [path, items] of byFile) {
      const f = ctx.files.find((q) => q.path === path); let text = lf(f.text);
      for (const z of items.sort((a, b) => b.x.at - a.x.at)) {            // from the bottom up so earlier offsets stay valid
        const at = z.x.at + 1 + z.x.name.length;
        text = text.slice(0, at) + ` alt=${lit(z.v)}` + text.slice(at);
      }
      pairs.push({ path, before: f.text, after: rebuild(f.text, text) });
    }
    const r = makeEdits(R, pairs); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Adds alt text to ${values.length} image${values.length > 1 ? 's' : ''}.`, { needs, edits: r.edits, notes });
  }
};

// ---- JSON-LD -----------------------------------------------------------------------------------------------------------
const hasLd = (f) => /ld\+json|OrganizationSchema|application\/ld|JsonLd|jsonLd/.test(f.text);
function defaultReturn(text) {
  const d = /export\s+default\s+(?:async\s+)?function\s*(\w*)\s*\(/.exec(text), n = /export\s+default\s+(\w+)\s*;?\s*$/m.exec(text);
  let bo = -1;
  if (d) { const pc = matchClose(text, d.index + d[0].length - 1); bo = pc < 0 ? -1 : text.indexOf('{', pc); }
  else if (n) { const c = new RegExp('(?:const|function)\\s+' + n[1] + '\\b').exec(text); if (c) { const arrow = text.indexOf('=>', c.index), fn = text.indexOf('{', c.index); bo = arrow > 0 && (fn < 0 || arrow < fn + 400) ? text.indexOf('{', arrow) : fn; } }
  const bc = bo < 0 ? -1 : matchClose(text, bo);
  if (bc < 0) return null;
  let best = null;
  for (const m of text.slice(bo, bc).matchAll(/return\s+(?=<)/g)) {
    const lt = bo + m.index + m[0].length, t = tagAt(text, lt);
    if (!t || !t.selfClosing || !/^\s*;/.test(text.slice(t.end, t.end + 5))) continue;
    best = { start: bo + m.index, lt, end: t.end };
  }
  return best;
}
const LD_TYPES = ['WebPage', 'AboutPage', 'ContactPage', 'CollectionPage', 'ItemPage', 'FAQPage'];
const jsonld = {
  id: 'json-ld', label: 'Structured data (JSON-LD)',
  match: (type) => /structured data|json-?ld|schema/i.test(type),
  run(ctx, raw) {
    const R = jsonld;
    if (ctx.site) {
      const hit = ctx.files.find(hasLd);
      if (hit) return done(R, 'already', `Site-wide structured data already exists in ${hit.path}.`, { notes: ['Check it in Google\'s Rich Results Test if the crawler still reports it missing.'] });
      return done(R, 'manual', 'No site-wide JSON-LD was found in the layout. Add an Organization block to the root layout.', { snippet: `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: "Tritorc", url: "${origin()}" }) }} />` });
    }
    const page = pageFileOf(ctx); if (!page) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
    const pageLd = ctx.files.filter((f) => !ctx.layoutFiles.includes(f.path)).find(hasLd);
    if (pageLd) return done(R, 'already', `This page already outputs JSON-LD (${pageLd.path}).`, { notes: ['Validate it in Google\'s Rich Results Test if the crawler still reports it missing.'], needs: [] });
    const needs = [
      field({ key: 'type', label: 'Page type', type: 'select', value: ctx.path === '/about-us' ? 'AboutPage' : ctx.path === '/contact-us' ? 'ContactPage' : 'WebPage', options: LD_TYPES, help: 'What kind of page this is.', howTo: ['Pick WebPage if unsure.', 'AboutPage / ContactPage for those pages, CollectionPage for listings such as /blog or /products.'] }),
      field({ key: 'name', label: 'Page name', placeholder: 'About Tritorc', help: 'The page title as people would read it.', howTo: ['Open the live page and copy its main heading (H1) or browser-tab title.'] }),
      field({ key: 'description', label: 'Short description', required: false, type: 'textarea', placeholder: 'One sentence about the page', help: 'Optional. Same text as the meta description is fine.', howTo: ['Copy the page\'s meta description, or write one sentence.'] })
    ];
    const type = LD_TYPES.includes(raw.type) ? raw.type : needs[0].value, name = norm(raw.name, 150), description = norm(raw.description, 300);
    if (!name) return done(R, 'needs_input', 'This page outputs no structured data. Fill in the details to add a JSON-LD block.', { needs });
    const text = lf(page.text), ret = defaultReturn(text);
    const data = { '@context': 'https://schema.org', '@type': type, name, ...(description ? { description } : {}), url: origin() + (ctx.path === '/' ? '' : ctx.path) };
    const jsonSrc = JSON.stringify(data, null, 2);
    if (!ret) return done(R, 'manual', 'The page\'s output is too complex to patch safely. Paste this inside the page component\'s returned JSX.', { needs, snippet: `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(${jsonSrc}) }} />` });
    const ind = indentAt(text, ret.start), i1 = ind + '  ', i2 = i1 + '  ', i3 = i2 + '  ', tag = text.slice(ret.lt, ret.end);
    const obj = JSON.stringify(data, null, 2).split('\n').map((l, k) => (k ? i3 + '  ' + l : l)).join('\n');
    const block = `return (\n${i1}<>\n${i2}<script\n${i3}type="application/ld+json"\n${i3}dangerouslySetInnerHTML={{\n${i3}  __html: JSON.stringify(${obj}),\n${i3}}}\n${i2}/>\n${i2}${tag}\n${i1}</>\n${ind});`;
    const after = text.slice(0, ret.start) + block + text.slice(ret.end).replace(/^\s*;/, '');
    const r = makeEdits(R, [{ path: page.path, before: page.text, after: rebuild(page.text, after) }]); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Adds a ${type} JSON-LD block to ${page.path}.`, { needs, edits: r.edits });
  }
};

// ---- Google Tag Manager ----------------------------------------------------------------------------------------------
const GTM_HEAD = (id, ind) => [`<script`, `  dangerouslySetInnerHTML={{`, `    __html: \`(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':`, `    new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],`, `    j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=`, `    'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);`, `    })(window,document,'script','dataLayer','${id}');\`,`, `  }}`, `/>`].map((l) => ind + l).join('\n');
const GTM_BODY = (id, ind) => [`<noscript>`, `  <iframe`, `    src="https://www.googletagmanager.com/ns.html?id=${id}"`, `    height="0"`, `    width="0"`, `    style={{ display: "none", visibility: "hidden" }}`, `  />`, `</noscript>`].map((l) => ind + l).join('\n');
const gtm = {
  id: 'gtm', label: 'Google Tag Manager',
  match: (type) => /tag manager|\bgtm\b/i.test(type) && !/shopify/i.test(type),
  run(ctx, raw) {
    const R = gtm, layouts = ctx.site ? ctx.files : ctx.files.filter((f) => ctx.layoutFiles.includes(f.path));
    const have = layouts.find((f) => /googletagmanager\.com/.test(f.text));
    if (have) {
      const ids = [...new Set([...have.text.matchAll(/GTM-[A-Z0-9]{4,10}/g)].map((m) => m[0]))];
      return done(R, 'already', `Google Tag Manager is already installed in ${have.path}${ids.length ? ' (container ' + ids.join(', ') + ')' : ''}.`, { notes: ['If the crawler or Tag Assistant still reports it missing, check that the container is published in Tag Manager and that the page is not blocked by consent or a staging domain.'] });
    }
    const root = layouts.find((f) => /<html\b/.test(f.text)) || layouts[0];
    const needs = [field({ key: 'gtmId', label: 'Tag Manager container ID', value: process.env.GTM_ID || '', placeholder: 'GTM-XXXXXXX', help: 'The ID of the container to install, format GTM-XXXXXXX.', howTo: ['Sign in at tagmanager.google.com with the company Google account.', 'Pick the website\'s account and container.', 'The container ID (GTM-XXXXXXX) is shown at the top of the workspace, next to the container name.', 'Optional: Admin > Install Google Tag Manager shows the same ID inside the snippet.'] })];
    const id = norm(raw.gtmId, 20).toUpperCase();
    if (!id) return done(R, 'needs_input', 'No Tag Manager snippet was found in the layout. Enter the container ID to add it.', { needs });
    if (!/^GTM-[A-Z0-9]{4,10}$/.test(id)) return done(R, 'needs_input', 'That is not a container ID. It looks like GTM-ABC1234.', { needs: needs.map((n) => ({ ...n, value: id, error: 'Format must be GTM-XXXXXXX' })) });
    if (!root) return done(R, 'none', 'No layout file was found in the repository.', { needs });
    const text = lf(root.text), head = /<head\b[^>]*>/.exec(text), body = /<body\b[^>]*>/.exec(text);
    if (!head || !body) return done(R, 'manual', 'The layout has no <head> and <body> tags to place the snippet in. Add the two pieces by hand.', { needs, snippet: GTM_HEAD(id, '') + '\n\n' + GTM_BODY(id, '') });
    let after = text;
    const bi = indentAt(text, body.index) + '  ', hi = indentAt(text, head.index) + '  ';
    after = after.slice(0, body.index + body[0].length) + '\n' + GTM_BODY(id, bi) + after.slice(body.index + body[0].length);   // later in the file first
    after = after.slice(0, head.index + head[0].length) + '\n' + GTM_HEAD(id, hi) + after.slice(head.index + head[0].length);
    const r = makeEdits(R, [{ path: root.path, before: root.text, after: rebuild(root.text, after) }]); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Adds the Tag Manager snippet for ${id} to ${root.path}.`, { needs, edits: r.edits, notes: ['The layout is shared by every page, so this installs Tag Manager site-wide.'] });
  }
};

// ---- more fixes: robots.txt, sitemap, noindex, social tags, lazy loading, mixed content, H1 check -----------------------------------
const goodOrigin = (o) => /^https?:\/\/[a-z0-9.-]+$/i.test(o);
const siteFile = (ctx, p) => ctx.files.find((f) => f.path === p);
const originField = (o) => field({ key: 'origin', label: 'Site address', value: o, placeholder: 'https://www.tritorc.com', help: 'The one address the site really answers on (same scheme and www/non-www).', howTo: ['Open the live site in a browser and look at the address bar: copy everything up to the end of the domain.', 'It must match what the site redirects to, for example https://www.tritorc.com (with www) if tritorc.com redirects to www.', 'No trailing slash.'] });
const originOf = (raw) => norm(raw.origin, 100).replace(/\/+$/, '') || origin();
const swapHost = (text, o, lineTest) => { let n = 0; const out = text.split('\n').map((l) => (!lineTest.test(l) ? l : l.replace(HOST_RE, (m) => { if (m === o) return m; n++; return o; }))); return { text: out.join('\n'), n }; };
const ROBOTS_LINE = /^\s*(Sitemap|Host)\s*:/i, SITEMAP_LINE = /siteUrl\s*:/;

// robots.txt: Sitemap / Host lines use the chosen address, and a Sitemap line exists
const robots = {
  id: 'robots', label: 'robots.txt',
  match: (type, site) => site && /robots/i.test(type),
  run(ctx, raw) {
    const R = robots, o = originOf(raw), needs = [originField(o)], f = siteFile(ctx, 'public/robots.txt');
    if (!goodOrigin(o)) return done(R, 'needs_input', 'Enter the site address as scheme + domain only, for example https://www.tritorc.com.', { needs });
    if (!f) return done(R, 'manual', 'There is no public/robots.txt in the repository (it may be generated by app/robots.ts or next-sitemap).', { needs, snippet: `User-agent: *\nAllow: /\n\nSitemap: ${o}/sitemap.xml` });
    let text = lf(f.text); const warnings = [], notes = [];
    if (/^\s*Disallow\s*:\s*\/\s*$/im.test(text)) warnings.push('"Disallow: /" blocks the whole site for crawlers. This fix does not change it; check it is intended.');
    if (!/^\s*User-agent\s*:/im.test(text)) warnings.push('No "User-agent" line: crawlers may ignore the file.');
    const sw = swapHost(text, o, ROBOTS_LINE); text = sw.text;
    if (!/^\s*Sitemap\s*:/im.test(text)) { text = text.replace(/\s*$/, '') + `\n\nSitemap: ${o}/sitemap.xml\n`; notes.push('The file had no Sitemap line; this adds one.'); }
    const r = makeEdits(R, [{ path: f.path, before: f.text, after: rebuild(f.text, text) }]); if (r.error) return done(R, 'error', r.error, { needs });
    if (!r.edits.length) return done(R, 'already', 'robots.txt already points to ' + o + ' and lists the sitemap.', { needs, warnings, notes: ['Submitting the sitemap in Google Search Console is a manual step.'] });
    return done(R, 'ready', 'Updates the Sitemap/Host lines in public/robots.txt.', { needs, edits: r.edits, warnings, notes });
  }
};

// next-sitemap: siteUrl uses the chosen address
const sitemap = {
  id: 'sitemap', label: 'XML sitemap address',
  match: (type, site) => site && /sitemap/i.test(type),
  run(ctx, raw) {
    const R = sitemap, o = originOf(raw), needs = [originField(o)], f = siteFile(ctx, 'next-sitemap.config.js');
    if (!goodOrigin(o)) return done(R, 'needs_input', 'Enter the site address as scheme + domain only, for example https://www.tritorc.com.', { needs });
    if (!f) return done(R, 'none', 'No next-sitemap.config.js was found, so the sitemap is not generated from code here.', { needs });
    const sw = swapHost(lf(f.text), o, SITEMAP_LINE);
    const r = makeEdits(R, [{ path: f.path, before: f.text, after: rebuild(f.text, sw.text) }]); if (r.error) return done(R, 'error', r.error, { needs });
    if (!r.edits.length) return done(R, 'already', 'The sitemap generator already uses ' + o + '.', { needs, notes: ['Adding the sitemap to Google Search Console is a manual step: Search Console > Sitemaps > enter sitemap.xml.'] });
    return done(R, 'ready', 'Makes the generated sitemap use ' + o + '.', { needs, edits: r.edits, notes: ['Sitemap URLs change on the next build (npm run build runs next-sitemap).'] });
  }
};

// noindex: list every "index: false" in the code and let a person choose which pages to open up
const noindex = {
  id: 'noindex', label: 'noindex tags',
  match: (type) => /noindex/i.test(type),
  run(ctx, raw) {
    const R = noindex, hits = [];
    const files = ctx.site ? ctx.files.filter((f) => ctx.layoutFiles.includes(f.path)) : ctx.files;
    for (const f of files) lf(f.text).split('\n').forEach((l, i) => { if (/\bindex\s*:\s*false\b/.test(l) && !/^\s*\/\//.test(l)) hits.push({ path: f.path, line: i + 1, text: l.trim().slice(0, 110), layout: ctx.layoutFiles.includes(f.path) }); });
    if (!hits.length) return done(R, 'already', 'No "index: false" was found in this ' + (ctx.site ? 'site\'s layouts' : 'page\'s files') + '. If a page is still noindex, check robots.txt and the CMS page settings.', { notes: ['A noindex can also come from the CMS or an X-Robots-Tag header, which this tool does not see.'] });
    const shown = hits.slice(0, MAX_ALT);
    const one = hits.length === 1, KEEP = 'No, keep it hidden', SHOW = 'Yes, show it in Google';
    const needs = shown.map((h, k) => field({ key: 'ni_' + k, label: one ? 'Should this page show up in Google?' : `Should this show up in Google? (${k + 1} of ${hits.length})`, type: 'select', required: false, quiet: true, value: KEEP, options: [KEEP, SHOW], help: 'Choose Yes for pages people should find (product, service, blog). Keep it hidden for admin, thank-you or internal pages.' + (h.layout ? ' This setting is shared, so it applies to every page under it.' : ''), detail: `${h.path}, line ${h.line}: ${h.text}` }));
    const picked = shown.map((h, k) => ({ h, v: raw['ni_' + k] })).filter((z) => z.v === SHOW);
    const notes = hits.length > MAX_ALT ? [`${hits.length - MAX_ALT} more noindex lines were found; handle these first, then run it again.`] : [];
    if (!picked.length) return done(R, 'needs_input', (one ? 'This page is hidden from Google (noindex). Choose below if it should show up.' : `${hits.length} settings hide pages from Google (noindex). Choose below which should show up.`), { needs, notes });
    const byFile = new Map();
    for (const z of picked) { if (!byFile.has(z.h.path)) byFile.set(z.h.path, []); byFile.get(z.h.path).push(z.h.line); }
    const pairs = [];
    for (const [p, ls] of byFile) { const f = ctx.files.find((x) => x.path === p), lines = lf(f.text).split('\n'); for (const n of ls) lines[n - 1] = lines[n - 1].replace(/\bindex\s*:\s*false\b/, 'index: true'); pairs.push({ path: p, before: f.text, after: rebuild(f.text, lines.join('\n')) }); }
    const r = makeEdits(R, pairs); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Lets Google show ${picked.length > 1 ? picked.length + ' pages' : 'this page'} (index: true).`, { needs, edits: r.edits, notes, warnings: picked.some((z) => z.h.layout) ? ['One of these is in a layout: indexing opens up every page under it.'] : [] });
  }
};

// Open Graph / Twitter cards on a page
const social = {
  id: 'open-graph', label: 'Social sharing tags',
  match: (type, site) => !site && /social markup|open ?graph|twitter card/i.test(type),
  run(ctx, raw) {
    const R = social, page = pageFileOf(ctx);
    if (!page) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
    const have = ctx.files.find((f) => /openGraph|og:title/.test(f.text));
    if (have) return done(R, 'already', `Open Graph tags are already set in ${have.path}.`, { notes: ['Check how a link looks in the LinkedIn Post Inspector or the Facebook Sharing Debugger.'] });
    const text = lf(page.text), obj = findMetaObject(text), props = obj ? topProps(text, obj.open, obj.close) : [];
    const lit1 = (k) => { const p = props.find((x) => x.key === k); return p && isStringLiteral(text.slice(p.vs, p.ve)) ? stringValue(text.slice(p.vs, p.ve)) : ''; };
    const needs = [
      field({ key: 'title', label: 'Share title', value: lit1('title'), placeholder: 'Page title as it should look when shared', howTo: ['Usually the same as the page title.', 'Keep it under about 60 characters.'] }),
      field({ key: 'description', label: 'Share description', type: 'textarea', value: lit1('description'), placeholder: 'One sentence shown under the title', howTo: ['Usually the same as the meta description.'] }),
      field({ key: 'image', label: 'Share image (optional)', required: false, placeholder: 'https://www.tritorc.com/images/share.jpg', help: 'Full https address, or a path starting with /.', howTo: ['Open the image on the live site, right-click it and copy the image address.', 'Best size is 1200 x 630 pixels.'] })
    ];
    const t = norm(raw.title, 120), d = norm(raw.description, 300), img = norm(raw.image, 300);
    if (!obj) { const op = opaqueMetadata(text); return done(R, 'manual', op ? `This page's metadata is built by ${op.via}, so social tags cannot be added here safely. Add them where that metadata is built.` : 'This page has no metadata object to add social tags to.', { needs, snippet: 'openGraph: { title: "...", description: "...", type: "website" },\ntwitter: { card: "summary_large_image" },' }); }
    if (!t || !d) return done(R, 'needs_input', 'This page has no social sharing tags. Fill in the title and description to add them.', { needs });
    if (img && !/^(https:\/\/[^\s"']+|\/[^\s"']*)$/.test(img)) return done(R, 'needs_input', 'The image must be a full https address or start with /.', { needs: needs.map((n) => (n.key === 'image' ? { ...n, value: img, error: 'Use https://... or /path' } : n)) });
    const url = origin() + (ctx.path === '/' ? '' : ctx.path);
    const ogSrc = `{ title: ${lit(t)}, description: ${lit(d)}, url: ${lit(url)}, type: "website"${img ? `, images: [{ url: ${lit(img)} }]` : ''} }`;
    const after1 = insertProp(text, obj, 'openGraph', ogSrc, ['alternates', 'description', 'title'].find((k) => props.some((p) => p.key === k)) || null);
    const obj2 = findMetaObject(after1);
    const after = obj2 ? insertProp(after1, obj2, 'twitter', `{ card: "summary_large_image", title: ${lit(t)}, description: ${lit(d)} }`, 'openGraph') : after1;
    const r = makeEdits(R, [{ path: page.path, before: page.text, after: rebuild(page.text, after) }]); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Adds Open Graph and Twitter card tags to ${page.path}.`, { needs, edits: r.edits });
  }
};

// lazy loading for <img> and <iframe> (next/image is already lazy unless it has "priority")
const lazy = {
  id: 'lazy-load', label: 'Lazy loading',
  match: (type, site) => !site && /lazy/i.test(type),
  run(ctx, raw) {
    const R = lazy; if (!ctx.pageFile) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to change.');
    const list = []; let nextImg = 0, prio = 0;
    for (const f of ctx.files) {
      const text = lf(f.text);
      for (const m of text.matchAll(/<(img|iframe|Image)\b/g)) {
        const t = tagAt(text, m.index); if (!t) continue; const src = text.slice(t.start, t.end);
        if (m[1] === 'Image') { nextImg++; if (/\bpriority\b/.test(src)) prio++; continue; }
        if (/\bloading\s*=/.test(src) || /\{\s*\.\.\./.test(src)) continue;
        list.push({ path: f.path, at: m.index, name: m[1], line: lineOf(text, m.index), first: !list.length });
      }
    }
    const notes = [nextImg ? `${nextImg} <Image> tag${nextImg > 1 ? 's' : ''} found: next/image already lazy-loads them${prio ? ` (except ${prio} marked "priority", which is right for a top-of-page image)` : ''}.` : ''].filter(Boolean);
    if (!list.length) return done(R, 'already', 'Every <img> and <iframe> in this page\'s files already has a loading attribute (or there are none).', { notes });
    const shown = list.slice(0, MAX_ALT);
    const needs = shown.map((x, k) => field({ key: 'lz_' + k, label: `<${x.name}> in ${x.path}, line ${x.line}`, type: 'select', required: false, value: x.first ? 'Leave as is' : 'Lazy load', options: ['Lazy load', 'Leave as is'], help: x.first ? 'This is the first one found, often at the top of the page: do not lazy-load images people see first.' : '', howTo: ['Lazy load anything below the first screen (galleries, videos, footers).', 'Leave images at the very top as they are: lazy-loading them makes the page feel slower.'] }));
    const picked = shown.map((x, k) => ({ x, v: raw['lz_' + k] == null ? needs[k].value : raw['lz_' + k] })).filter((z) => z.v === 'Lazy load');
    if (!picked.length) return done(R, 'needs_input', `${list.length} <img>/<iframe> tag${list.length > 1 ? 's have' : ' has'} no loading attribute. Choose which to lazy-load.`, { needs, notes });
    const byFile = new Map();
    for (const z of picked) { if (!byFile.has(z.x.path)) byFile.set(z.x.path, []); byFile.get(z.x.path).push(z.x); }
    const pairs = [];
    for (const [p, xs] of byFile) { const f = ctx.files.find((q) => q.path === p); let text = lf(f.text); for (const x of xs.sort((a, b) => b.at - a.at)) { const at = x.at + 1 + x.name.length; text = text.slice(0, at) + ' loading="lazy"' + text.slice(at); } pairs.push({ path: p, before: f.text, after: rebuild(f.text, text) }); }
    const r = makeEdits(R, pairs); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Adds loading="lazy" to ${picked.length} tag${picked.length > 1 ? 's' : ''}.`, { needs, edits: r.edits, notes });
  }
};

// mixed content: http:// addresses in the site-wide layout
const mixed = {
  id: 'mixed-content', label: 'Mixed content (http:// links)',
  match: (type, site) => site && /mixed content/i.test(type),
  run(ctx, raw) {
    const R = mixed, hits = [];
    for (const f of ctx.files.filter((x) => ctx.layoutFiles.includes(x.path))) {
      const text = lf(f.text);
      for (const m of text.matchAll(/(["'`])(http:\/\/(?!localhost|127\.|0\.0\.0\.0|www\.w3\.org|schemas\.)[^"'`\s)]+)\1?/g)) {
        const line = lineOf(text, m.index); if (/^\s*(\/\/|\*)/.test(text.split('\n')[line - 1])) continue;
        hits.push({ path: f.path, at: m.index + 1, line, url: m[2].slice(0, 90) });
      }
    }
    if (!hits.length) return done(R, 'already', 'No http:// addresses were found in the site-wide layout.', { notes: ['Mixed content can also come from CMS content or other pages: check one page in the browser console (Mixed Content warnings).'] });
    const shown = hits.slice(0, MAX_ALT);
    const needs = shown.map((h, k) => field({ key: 'mx_' + k, label: `${h.path}, line ${h.line}`, type: 'select', required: false, value: 'Change to https', options: ['Change to https', 'Leave as is'], help: h.url, howTo: ['Open this address in the browser with https:// instead of http://.', 'If it loads, choose "Change to https". If it does not load, leave it and ask whoever owns that service.'] }));
    const picked = shown.map((h, k) => ({ h, v: raw['mx_' + k] == null ? needs[k].value : raw['mx_' + k] })).filter((z) => z.v === 'Change to https');
    if (!picked.length) return done(R, 'needs_input', `${hits.length} http:// address${hits.length > 1 ? 'es' : ''} found. Choose which to change.`, { needs });
    const byFile = new Map();
    for (const z of picked) { if (!byFile.has(z.h.path)) byFile.set(z.h.path, []); byFile.get(z.h.path).push(z.h); }
    const pairs = [];
    for (const [p, hs] of byFile) { const f = ctx.files.find((q) => q.path === p); let text = lf(f.text); for (const h of hs.sort((a, b) => b.at - a.at)) text = text.slice(0, h.at) + 'https://' + text.slice(h.at + 'http://'.length); pairs.push({ path: p, before: f.text, after: rebuild(f.text, text) }); }
    const r = makeEdits(R, pairs); if (r.error) return done(R, 'error', r.error, { needs });
    return done(R, 'ready', `Changes ${picked.length} http:// address${picked.length > 1 ? 'es' : ''} to https://.`, { needs, edits: r.edits });
  }
};

// H1: this one only checks and explains (where the heading goes depends on the design)
const h1 = {
  id: 'h1-check', label: 'Single H1 check',
  match: (type, site) => !site && /\bh1\b/i.test(type),
  run(ctx) {
    const R = h1; if (!ctx.pageFile) return done(R, 'none', 'No page file in the repository matches this URL, so there is no code to check.');
    const where = []; for (const f of ctx.files) { const n = (lf(f.text).match(/<h1\b|as=["']h1["']|level=\{1\}/g) || []).length; if (n) where.push(`${f.path} (${n})`); }
    const total = where.reduce((a, w) => a + Number(/\((\d+)\)$/.exec(w)[1]), 0);
    if (total === 1) return done(R, 'already', 'This page\'s files contain exactly one H1: ' + where[0] + '.', { notes: ['Headings that come from CMS rich text are not visible here.'] });
    if (!total) return done(R, 'manual', 'No <h1> was found in this page\'s files. The heading may come from a shared component or the CMS.', { snippet: '<h1>Main heading of the page</h1>', notes: ['Where the heading goes depends on the design, so this one is not changed automatically.'] });
    return done(R, 'manual', `${total} H1 tags were found (${where.join(', ')}). A page should have exactly one.`, { notes: ['Some may be on different branches of a condition and never show together. Check the page in the browser.'] });
  }
};

export const RECIPES = [
  metaRecipe('description', { label: 'Meta description', noun: 'meta description', re: /meta description|\bdescription\b/i, min: 70, max: 160, placeholder: 'What this page offers, in one clear sentence', help: 'Shown under the page title in Google results.', tip: 'Mention the main product or service and one benefit.' }),
  metaRecipe('title', { label: 'Page title', noun: 'title tag', re: /title tag|meta titles?\b|missing title|duplicate title/i, min: 30, max: 60, placeholder: 'Main keyword | Tritorc', help: 'The blue headline in Google results and the browser tab.', tip: 'Put the main keyword first and end with the brand name.' }),
  canonical, alt, jsonld, gtm, robots, sitemap, noindex, social, lazy, mixed, h1
];

export function recipeFor(type, site) { return RECIPES.find((r) => r.match(String(type || ''), !!site)) || null; }

export function runRecipe(ctx, type, rawInputs) {
  const recipe = recipeFor(type, ctx.site);
  if (!recipe) return { recipe: null, status: 'none', summary: 'There is no automatic fix for this issue type yet. Open the code above and change it by hand.', needs: [], edits: [], warnings: [], notes: ['This row is about an account, a tool, content or hosting, so there is no website code to change. Rows with an automatic fix: meta title and description, canonical and one single WWW version, image alt text, JSON-LD, Tag Manager, robots.txt, sitemap, noindex, social sharing tags, lazy loading, mixed content, and a single-H1 check.'] };
  const raw = {}; for (const [k, v] of Object.entries(rawInputs || {})) if (typeof k === 'string' && k.length < 40) raw[k] = typeof v === 'string' ? v.slice(0, 2000) : '';
  try { return recipe.run({ ...ctx, type }, raw); }
  catch (e) { return done(recipe, 'error', 'The fix could not be generated: ' + e.message); }
}
