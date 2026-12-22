// Visit each Tier A/B URL: live status, title, emails, contact link, pricing signals -> visited.json
const fs = require("fs");
const list = JSON.parse(fs.readFileSync("visit.json", "utf8"));
const out = fs.existsSync("visited.json") ? JSON.parse(fs.readFileSync("visited.json", "utf8")) : {};
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en" }, redirect: "follow", signal: ctl.signal });
    const ct = r.headers.get("content-type") || "";
    const html = /html|text/.test(ct) ? (await r.text()).slice(0, 1500000) : "";
    return { status: r.status, final: r.url, html };
  } catch (e) {
    return { status: 0, final: url, html: "", err: String(e.name === "AbortError" ? "timeout" : e.cause?.code || e.message).slice(0, 60) };
  } finally { clearTimeout(t); }
}
const text = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const title = (h) => ((h.match(/<title[^>]*>([^<]{0,200})/i) || [])[1] || "").replace(/\s+/g, " ").trim();
function emails(h, site) {
  const root = site.split(".").slice(-2)[0];
  const found = new Set();
  for (const m of h.matchAll(/mailto:([^"'?>\s]+)/gi)) found.add(decodeURIComponent(m[1]).toLowerCase());
  for (const m of text(h).matchAll(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi)) found.add(m[0].toLowerCase());
  return [...found].map((e) => e.replace(/[\\\/]+$/, "")).filter((e) => (e.split("@")[1] || "").includes(root) || /^(info|contact|support|help|sales|hello|editor|editorial|press|media|pr|news|team|admin|listings?|advertis\w*|partners?\w*|biz|business|submit\w*)@/.test(e)).filter((e) => !/\.(png|jpe?g|gif|svg|webp)$|example\.|sentry|wixpress|@2x|domain\.com|email\.com|yourname|u00/.test(e)).slice(0, 4);
}
function links(h, base, re) {
  const res = [];
  for (const m of h.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (re.test(m[1]) || re.test(label)) { try { res.push(new URL(m[1], base).href); } catch {} }
  }
  return [...new Set(res)].filter((u) => /^https?:/.test(u)).slice(0, 3);
}
function prices(t) {
  const set = new Set();
  for (const m of t.matchAll(/(?:US\$|\$|\bUSD\s?|£|€|₹|\bRs\.?\s?|\bINR\s?)\s?\d{2}[\d,]*(?:\.\d{1,2})?(?:\s?(?:\/|per\s)(?:mo|month|year|yr|release|post|listing))?/gi)) set.add(m[0].replace(/\s+/g, " ").trim());
  return [...set].slice(0, 5);
}
const FREE_RE = /\b(free (listing|business listing|account|sign ?up|to (join|list|post|use))|list your business (for )?free|100% free|sign up free|join (for )?free|free forever|create a free)\b/i;
const PAID_RE = /\b(pricing|plans? (start|from)|per month|\/month|buy now|premium (listing|plan|membership)|paid (listing|plan)|sponsored post|price list)\b/i;
const GUEST_RE = /\b(write for us|guest post|contribute|submission guidelines|submit (an )?article)\b/i;

async function visit(item) {
  let first = await get(item.url);
  for (let k = 0; k < 2 && first.status === 0 && !/ENOTFOUND|CERT|SSL|SIGNATURE/.test(first.err || ""); k++) { await new Promise((r) => setTimeout(r, 3000)); first = await get(item.url); }
  let pages = [first];
  const base = first.final || item.url;
  let home = null;
  try {
    const origin = new URL(base).origin + "/";
    if (origin !== base) { home = await get(origin); pages.push(home); }
  } catch {}
  const allHtml = pages.map((p) => p.html).join(" ");
  const contactLinks = links(allHtml, base, /contact|reach[- ]us|get in touch|support|help ?center/i);
  const pricingLinks = links(allHtml, base, /pricing|plans|price|advertis|premium|upgrade|packages/i);
  if (contactLinks[0]) pages.push(await get(contactLinks[0]));
  if (pricingLinks[0]) pages.push(await get(pricingLinks[0]));
  const html = pages.map((p) => p.html).join(" ");
  const t = text(html);
  const live = first.status >= 200 && first.status < 400;
  const blocked = [400, 401, 403, 406, 412, 429, 503, 999].includes(first.status);
  const priceText = text(first.html + " " + (pricingLinks[0] ? pages[pages.length - 1].html : ""));
  const pr = prices(priceText);
  const isFree = FREE_RE.test(t);
  const isPaid = PAID_RE.test(priceText) || pr.length > 0;
  let pricing = "Unclear";
  if (isFree && isPaid) pricing = "Freemium";
  else if (isFree) pricing = "Free";
  else if (isPaid) pricing = "Paid";
  return {
    status: first.status, err: first.err || null, finalUrl: first.final, live, blocked,
    title: title(first.html) || (home && title(home.html)) || "",
    emails: emails(html, new URL(base).hostname), contactUrl: contactLinks[0] || null, pricingUrl: pricingLinks[0] || null,
    pricing, prices: pr, guestPostPage: GUEST_RE.test(text(first.html)),
    visited: new Date().toISOString().slice(0, 16).replace("T", " "),
  };
}

(async () => {
  const todo = list.filter((x) => !out[x.url]);
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const item = todo[i++];
      out[item.url] = { domain: item.domain, ...(await visit(item)) };
      fs.writeFileSync("visited.json", JSON.stringify(out));
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const v = Object.values(out);
  console.log(JSON.stringify({ visited: v.length, live: v.filter((x) => x.live).length, blocked: v.filter((x) => x.blocked).length, dead: v.filter((x) => !x.live && !x.blocked).length, withEmail: v.filter((x) => x.emails.length).length, withContact: v.filter((x) => x.contactUrl).length, pricing: v.reduce((a, x) => ((a[x.pricing] = (a[x.pricing] || 0) + 1), a), {}) }));
})();
