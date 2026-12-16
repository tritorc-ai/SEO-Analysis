// Every page listed in the website's sitemap, so new pages show up in the dashboard before they have any traffic data.
// Read-only: one public GET per sitemap file, cached for 6 hours. If the sitemap cannot be read the dashboard simply keeps the pages it already has.
import { cfg, log } from './config.js';

const TTL = 6 * 3600e3, RETRY = 10 * 60e3;
let cache = { at: 0, paths: [] }, inflight = null;

export const normPath = (p) => { const s = String(p || '').split('#')[0]; return (s.length > 1 ? s.replace(/\/+$/, '') : s) || '/'; };
const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
const get = async (u) => { const r = await fetch(u, { headers: { 'User-Agent': 'TRITORC-dashboard/1.0' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(u + ' HTTP ' + r.status); return r.text(); };

async function load() {
  const xml = await get(cfg.sitemapUrl);
  let urls = [];
  if (/<sitemapindex/i.test(xml)) { for (const k of locs(xml).slice(0, 30)) { try { urls.push(...locs(await get(k))); } catch (e) { log('sitemap: ' + e.message); } } }
  else urls = locs(xml);
  const set = new Set();
  for (const u of urls) { try { set.add(normPath(new URL(u).pathname)); } catch { /* not a URL */ } }
  return [...set];
}

export async function sitemapPaths() {
  if (!cfg.sitemapUrl || cfg.sitemapUrl === 'off') return [];
  if (Date.now() - cache.at > TTL && !inflight) {
    inflight = load().then((paths) => { cache = { at: Date.now(), paths }; log(`sitemap: ${paths.length} pages`); })
      .catch((e) => { log('sitemap: ' + e.message); cache.at = Date.now() - TTL + RETRY; })   // try again in 10 minutes
      .finally(() => { inflight = null; });
  }
  if (!cache.at && inflight) await Promise.race([inflight, new Promise((r) => setTimeout(r, 12000))]);
  return cache.paths;
}

// Same group names the rest of the dashboard already uses; nothing new is invented.
export function groupOf(path) {
  const s = String(path).split('/').filter(Boolean);
  if (s[0] && /^([a-z]{2}|gcc|casp|exports|en-us|de-en|en-gcc)$/.test(s[0])) { s.shift(); if (s[0] && /^[a-z]{2}$/.test(s[0])) s.shift(); }
  if (/^(lp|ppc|landing|landing-pages?|campaigns?|promo|promotions?|offers?|lead-gen)(-|$)/i.test(s[0] || '')) return 'Lead gen';
  if (/^blog$/i.test(s[0] || '')) return 'Blog';
  return 'Corporate';
}
