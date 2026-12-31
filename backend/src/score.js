// The dashboard's page score, computed for one page's HTML. A line-for-line copy of the rules in data/tritorc-crawler.ps1
// and data/ai-signals.ps1, so "now" and "with this draft" are measured the same way as the dashboard's own numbers.
// Keep the three in step. No AI and no randomness: the same HTML always gets the same score.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', deg: '°', trade: '™', reg: '®', copy: '©' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
const clean = (s) => decode(String(s ?? '').replace(/\s+/g, ' ').trim());
const wordCount = (s) => (s.match(/[\p{L}\p{N}']+/gu) || []).length;
const strip = (h) => decode(String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
const count = (s, re) => (s.match(re) || []).length;
const meta = (html, name) => clean((html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i')) ||
  html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, 'i')))?.[1]);
const round = (v) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
const AEO = { qHead: .2, shortAns: .2, faqSchema: .2, lists: .15, sections: .1, opening: .15 };
const GEO = { entitySchema: .2, brand: .1, author: .075, date: .075, trust: .15, facts: .15, sources: .1, sameAs: .15 };

function aiSignals(html, host) {
  const main = html.replace(/<(script|style|noscript|svg|head|nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  const plain = strip(main);
  // "not found" and nearly empty pages are not scored for AEO / GEO
  const heading = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '') + ' ' + (main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '');
  if (/\b(page not found|blog not found|not found|404|does not exist|no longer available)\b/i.test(strip(heading)) || wordCount(plain) < 30) return { aeo: null, geo: null, sig: { aeo: {}, geo: {} } };
  const ld = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join(' ');
  let qHead = false, shortAns = false;
  for (const h of main.matchAll(/<h([2-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const t = strip(h[2]);
    if (!/\?\s*$/.test(t) && !/^(what|how|why|when|where|which|who|can|could|does|do|is|are|should|will|whats)\b/i.test(t)) continue;
    qHead = true;
    const p = main.slice(h.index + h[0].length, h.index + h[0].length + 2500).match(/<(p|dd)\b[^>]*>([\s\S]*?)<\/\1>/i);
    if (p) { const w = wordCount(strip(p[2])); if (w >= 15 && w <= 80) shortAns = true; }
  }
  let opening = false;
  for (const p of main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) { const w = wordCount(strip(p[1])); if (w >= 12) { opening = w <= 70; break; } }
  const a = { qHead, shortAns, faqSchema: /(FAQPage|HowTo|QAPage)/i.test(ld), lists: count(main, /<li\b/gi) >= 4 || /<table\b/i.test(main), sections: count(main, /<h2\b/gi) >= 3, opening };
  const own = host.toLowerCase().replace('www.', '');
  const g = {
    entitySchema: /"@type"\s*:\s*\[?\s*"(Organization|LocalBusiness|Corporation|Product|Service|Article|BlogPosting|NewsArticle|Person)"/i.test(ld),
    brand: /tritorc/i.test(plain),
    author: /<meta[^>]+name=["']author["']/i.test(html) || /"author"/i.test(ld) || /rel=["']author["']/i.test(html),
    date: /"(datePublished|dateModified)"/i.test(ld) || /<time\b/i.test(html) || /article:(published|modified)_time/i.test(html),
    trust: /href=["'][^"']*(about|contact|privacy|terms|certificat|accredit|quality)[^"']*["']/i.test(html),
    facts: count(plain, /\b\d+(?:[.,]\d+)?\s?(?:%|mm|cm|kg|nm|bar|psi|kn|mpa|years?|tons?|ft|hrs?|hours?|days?)\b/gi) >= 2 || count(plain, /\b\d+(?:[.,]\d+)?\b/g) >= 10,
    sources: [...html.matchAll(/<a\b[^>]*href=["']https?:\/\/([^/"']+)[^"']*["']/gi)].some((m) => { const h = m[1].toLowerCase(); return !(own && h.includes(own)) && !/(facebook|twitter|x\.com|linkedin|instagram|youtube|wa\.me|whatsapp|tritorc)/.test(h); }),
    sameAs: /"sameAs"/i.test(ld)
  };
  const sum = (sig, w) => round(Object.keys(w).reduce((n, k) => n + (sig[k] ? w[k] : 0), 0));
  return { aeo: sum(a, AEO), geo: sum(g, GEO), sig: { aeo: a, geo: g } };
}

// url is the address that answered; ms and redirected describe the fetch itself
export function scorePage(html, url, { ms = 0, redirected = false, robotsHeader = '' } = {}) {
  const gaps = [], gap = (part, text) => gaps.push({ part, text });
  const title = clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]), desc = meta(html, 'description');
  const noindex = /noindex/i.test(meta(html, 'robots') + ' ' + robotsHeader);
  const canon = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || html.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i))?.[1] || '';
  const bare = (u) => u.replace(/^(https?:\/\/)www\./i, '$1').replace(/\/+$/, '').toLowerCase(), slashless = (u) => u.replace(/\/+$/, '').toLowerCase();

  let crawl = 1;
  if (redirected) { crawl -= .2; gap('crawl', 'The address redirects'); }
  if (noindex) { crawl -= .5; gap('crawl', 'The page is set to noindex'); }
  if (!canon) { crawl -= .2; gap('crawl', 'No canonical tag'); }
  else if (bare(canon) !== bare(url)) { crawl -= .3; gap('crawl', 'The canonical tag points to another page'); }
  else if (slashless(canon) !== slashless(url)) { crawl -= .1; gap('crawl', 'The canonical tag uses a different www form'); }
  if (ms > 3000) { crawl -= .1; gap('crawl', 'The server took over 3 seconds'); }

  let m = 0;
  if (title) m += .3; if (title.length >= 30 && title.length <= 65) m += .2; else gap('meta', title ? `Title is ${title.length} characters, outside 30 to 65` : 'No title');
  if (desc) m += .3; if (desc.length >= 70 && desc.length <= 170) m += .1; else gap('meta', desc ? `Description is ${desc.length} characters, outside 70 to 170` : 'No meta description');
  if (/./.test(meta(html, 'viewport'))) m += .1; else gap('meta', 'No mobile viewport tag');

  const words = wordCount(clean(html.replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')));
  const h1 = count(html, /<h1\b/gi), h2 = count(html, /<h2\b/gi);
  const content = .6 * (words >= 600 ? 1 : words >= 300 ? .5 + .5 * ((words - 300) / 300) : .5 * words / 300) + (h1 === 1 ? .3 : h1 > 1 ? .15 : 0) + (h2 >= 1 ? .1 : 0);
  if (words < 600) gap('content', `${words} words on the page, full marks need 600`);
  if (h1 !== 1) gap('content', `${h1} main headings (H1), should be 1`);
  if (!h2) gap('content', 'No section headings (H2)');

  const imgs = html.match(/<img\b[^>]*>/gi) || [], noAlt = imgs.filter((i) => !/\balt\s*=/i.test(i)).length;
  const internal = new Set(); let anchors = 0, named = 0;
  for (const [, href, inner] of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (/^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    if (/^\/(?!\/)/.test(href) || /tritorc\.com/i.test(href)) internal.add(href.toLowerCase());
    anchors++; if (clean(inner.replace(/<[^>]+>/g, ' ')) !== '' || /<img/i.test(inner)) named++;
  }
  // One deliberate difference from the crawler: its [math]::Min(1, n / 10) rounds to a whole number in PowerShell (6 links score
  // like 10, 5 like none). Here the points grow with each link, as the rule intends.
  const links = .7 * Math.min(1, internal.size / 10) + .3 * (anchors ? named / anchors : 0);
  if (internal.size < 10) gap('links', `${internal.size} internal links, full marks need 10`);
  if (named < anchors) gap('links', `${anchors - named} links have no text`);

  const ld = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((x) => x[1]);
  const valid = ld.some((b) => { try { JSON.parse(b); return true; } catch { return false; } });
  const known = ld.some((b) => [...b.matchAll(/"@type"\s*:\s*"([^"]+)"/g)].some((t) => /^(Product|Organization|Article|BlogPosting|BreadcrumbList|FAQPage|WebSite|WebPage|LocalBusiness|Service)$/i.test(t[1])));
  const schema = (valid ? .5 : 0) + (known ? .5 : 0);
  if (!valid || !known) gap('schema', 'Structured data (JSON-LD) is missing or not a recognised type');

  const lang = /<html[^>]*\blang=["']/i.test(html), ogT = meta(html, 'og:title') !== '', ogI = meta(html, 'og:image') !== '';
  const other = .4 * (imgs.length ? (imgs.length - noAlt) / imgs.length : 1) + (lang ? .2 : 0) + (ogT && ogI ? .2 : ogT || ogI ? .1 : 0) + (/^https:\/\//i.test(url) ? .2 : 0);
  if (noAlt) gap('other', `${noAlt} of ${imgs.length} images have no alt text`);
  if (!lang) gap('other', 'No language set on the page');
  if (!ogT || !ogI) gap('other', 'Social sharing tags are incomplete');

  return { chk: { crawl: round(crawl), meta: round(m), content: round(content), links: round(links), schema: round(schema), other: round(other) }, ...aiSignals(html, new URL(url).hostname), words, gaps };
}

// The page's HTML as it would be with the draft published: new title and description, the page's own text blocks swapped
// for the draft, and the new alt texts. Menus, header, footer, images, forms, scripts and structured data stay as they are,
// so nothing is credited that the draft does not bring.
export function withDraft(html, s, bodyHtml) {
  const attr = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');
  let out = html;
  const setMeta = (name, value) => {
    if (!value) return;
    let found = false;
    out = out.replace(/<meta\b[^>]*>/gi, (t) => (new RegExp(`(?:name|property)=["']${name}["']`, 'i').test(t) ? ((found = true), `<meta name="${name}" content="${attr(value)}">`) : t));
    if (!found) out = out.replace(/<\/head>/i, () => `<meta name="${name}" content="${attr(value)}"></head>`);
  };
  if (s.title) out = /<title[^>]*>[\s\S]*?<\/title>/i.test(out) ? out.replace(/<title[^>]*>[\s\S]*?<\/title>/i, () => `<title>${attr(s.title)}</title>`) : out.replace(/<\/head>/i, () => `<title>${attr(s.title)}</title></head>`);
  setMeta('description', s.description);
  for (const a of s.alts || []) {
    const file = a.src.split('?')[0].split('/').pop();
    out = out.replace(/<img\b[^>]*>/gi, (t) => (!/\balt\s*=/i.test(t) && file && (t.includes(file) || t.includes(encodeURIComponent(file))) ? t.replace(/^<img/i, () => `<img alt="${attr(a.alt)}"`) : t));
  }
  if (!bodyHtml) return out;
  const own = (segment) => segment.split(/(<(?:script|style|nav|header|footer|aside|form)\b[\s\S]*?<\/(?:script|style|nav|header|footer|aside|form)>)/i)
    .map((part, i) => (i % 2 ? part : part.replace(/<(h[1-6]|p|ul|ol|table)\b[^>]*>(?:(?!<img|<\1\b)[\s\S])*?<\/\1>/gi, ' '))).join('');
  if (/<main\b[\s\S]*<\/main>/i.test(out)) return out.replace(/<main\b[\s\S]*<\/main>/i, (main) => own(main).replace(/<\/main>$/i, () => bodyHtml + '</main>'));
  return out.replace(/<body\b[^>]*>[\s\S]*<\/body>/i, (body) => own(body).replace(/<\/body>$/i, () => bodyHtml + '</body>'));
}
