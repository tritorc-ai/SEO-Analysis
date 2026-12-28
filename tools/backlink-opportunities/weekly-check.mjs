#!/usr/bin/env node
// Weekly automatic check for the "Backlink opportunities" dashboard tab.
//
// Reads the BL_OPPS data embedded in dashboard/TRITORC_Website_SEO_Dashboard.html and, for every listed site and
// industrial route:
//   1. refreshes the Tranco rank and 30-day trend (free public API, tranco-list.eu)
//   2. checks that the submission page still loads (two attempts)
//   3. re-applies the qualification rules that depend on those two checks
// then writes the updated data back into the page. No login, API key or paid tool is needed.
//
// What it does NOT do (needs a Toolzbuy login, see README.md): re-screen the Backlink Repository list or refresh
// Majestic Trust Flow / Citation Flow. Those values are kept as they are.
//
// Usage: node tools/backlink-opportunities/weekly-check.mjs [path/to/dashboard.html] [--dry-run]
// Node 18+ (uses global fetch). No dependencies.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.argv.slice(2).find((a) => !a.startsWith("--")) || path.join(HERE, "..", "..", "dashboard", "TRITORC_Website_SEO_Dashboard.html");
const DRY = process.argv.includes("--dry-run");
const TODAY = new Date().toISOString().slice(0, 10);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const BLOCKED = new Set([400, 401, 403, 406, 412, 429, 503, 999]);
const TRANCO_LIMIT = 200000; // rule: without Majestic data a site must be in Tranco's top 200,000
// A page can load (HTTP 200) and still be dead: treat these titles as "down".
const DEAD_TITLE = /site unavailable|page not found|not found|404|shut ?down|has been closed|no longer available|suspended|domain (is )?for sale|parked|coming soon|under construction|\bjudi\b|togel|slot gacor|situs slot|sbobet|deposit qris/i; // last ones: expired domains taken over by gambling sites
// States confirmed by a person in a real browser are not overwritten by the robot check.
const HAND_DEAD = /^Not available/; // e.g. Stack Overflow Jobs: page loads but the service is shut down
const HAND_BLOCKED = /^Blocked even in a real browser/; // geo or Cloudflare blocks: robot results are meaningless
const OKS_TO_RESTORE = 2; // good weekly checks in a row before a down site is restored (same reason)
const FAILS_TO_DOWN = 2; // weekly failures in a row before a live site is marked down (GitHub runs from US servers)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- read the embedded data ----------
const html = fs.readFileSync(FILE, "utf8");
const sm = html.match(/\r?\nconst BL_OPPS=/);
const START = sm ? sm[0] : "\nconst BL_OPPS=";
const i = sm ? sm.index : -1;
const em = i < 0 ? null : /;\r?\nconst BL_SEED=/.exec(html.slice(i));
const j = em ? i + em.index : -1;
if (i < 0 || j < 0) throw new Error("BL_OPPS block not found in " + FILE);
const O = JSON.parse(html.slice(i + START.length, j));

// Scheduled runs have several start times because GitHub delays or drops some; only the first one each week does the work.
const minAge = Number((process.argv.find((a) => a.startsWith("--min-age-days=")) || "").split("=")[1] || 0);
if (minAge && O.checked && (Date.parse(TODAY) - Date.parse(O.checked)) / 864e5 < minAge) {
  console.log("Already checked on " + O.checked + ", nothing to do.");
  process.exit(0);
}

// ---------- helpers ----------
function registrable(host) {
  const p = host.toLowerCase().replace(/^www\./, "").split(".");
  const two = /\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(host);
  return p.slice(two ? -3 : -2).join(".");
}
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en" }, redirect: "follow", signal: ctl.signal });
    const body = (await r.text()).slice(0, 300000);
    const title = ((body.match(/<title[^>]*>([^<]{0,120})/i) || [])[1] || "").replace(/\s+/g, " ").trim();
    return { status: r.status, title };
  } catch (e) {
    return { status: 0, err: String(e.name === "AbortError" ? "timeout" : e.cause?.code || e.message).slice(0, 60) };
  } finally {
    clearTimeout(t);
  }
}
async function check(url) {
  let r = await get(url);
  if (!r.status || (r.status >= 400 && !BLOCKED.has(r.status))) {
    await sleep(4000);
    const r2 = await get(url);
    if (r2.status) r = r2; // second attempt wins when it got any HTTP answer
  }
  const ok = r.status >= 200 && r.status < 400;
  const deadTitle = ok && DEAD_TITLE.test(r.title || "");
  return { ...r, live: ok && !deadTitle, blocked: BLOCKED.has(r.status), deadTitle };
}
const tranco = {};
async function rank(domain) {
  if (domain in tranco) return tranco[domain];
  for (let k = 0; k < 3; k++) {
    try {
      const res = await fetch("https://tranco-list.eu/api/ranks/domain/" + domain);
      if (res.status === 429) { await sleep(10000); continue; }
      const j = await res.json();
      const r = j.ranks || [];
      const now = r.length ? r[0].rank : null;
      const ago = r.length > 29 ? r[29].rank : r.length ? r[r.length - 1].rank : null;
      const trend = now && ago ? (now < ago * 0.95 ? "Rising" : now > ago * 1.05 ? "Falling" : "Stable") : null;
      await sleep(1100);
      return (tranco[domain] = { rank: now, trend });
    } catch { await sleep(3000); }
  }
  return (tranco[domain] = null); // API unreachable: keep the old value
}
async function pool(items, n, fn) {
  let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const it = items[k++]; await fn(it); } }));
}
const downNote = (c, n) => "Site down - " + (c.deadTitle ? "page loads but says \"" + c.title.slice(0, 60) + "\"" : c.status === 404 ? "submission page not found (HTTP 404); the site may have moved it" : c.err || "HTTP " + c.status) + " - failed " + n + " weekly check(s), last on " + TODAY;

// ---------- run ----------
const changes = [];
(async () => {
  // 1. Tranco for every domain
  const domains = [...new Set([...O.sites.map((s) => hostOf(s.url)), ...O.routes.map((r) => hostOf(r.url))].filter(Boolean).map(registrable))];
  for (const d of domains) await rank(d);

  // 2. site checks
  await pool(O.sites, 6, async (s) => {
    const host = hostOf(s.url);
    const t = host ? tranco[registrable(host)] : null;
    if (t) { if (t.rank !== s.tr && !(t.rank == null && s.tr === "Not ranked")) changes.push(`${s.dom}: Tranco ${s.tr} -> ${t.rank ?? "Not ranked"}`); s.tr = t.rank ?? "Not ranked"; s.trend = t.trend; }
    const was = s.st;
    if (HAND_DEAD.test(s.note || "") || HAND_BLOCKED.test(s.note || "")) return; // keep what a person confirmed
    const c = await check(s.url);
    if (c.live || c.blocked) {
      s.fails = 0;
      if (s.st === "Down") {
        s.oks = (s.oks || 0) + 1;
        if (s.oks < OKS_TO_RESTORE) { changes.push(`${s.dom} [${s.cat}]: loaded this week (HTTP ${c.status}), restored if it loads again next week`); return; }
      }
      s.oks = 0;
      // back online, or online but blocking robots: keep the note from the full refresh unless it said "down"
      if (/^Site down|^Not reachable|^Not available/.test(s.note || "")) s.note = (c.live ? "Live" : "Blocks automated visits (HTTP " + c.status + ")") + " on weekly check " + TODAY + (c.title ? " - " + c.title : "");
      s.st = s.tier;
      // Tranco rule applies only when there is no Majestic Trust Flow
      if (s.tf == null && (typeof s.tr !== "number" || s.tr > TRANCO_LIMIT)) s.st = "Low traffic";
    } else {
      s.fails = (s.fails || 0) + 1;
      s.oks = 0;
      if (s.st === "Down" || s.fails >= FAILS_TO_DOWN) { s.st = "Down"; s.note = downNote(c, s.fails); }
      else changes.push(`${s.dom} [${s.cat}]: failed this week (${c.deadTitle ? c.title : c.err || "HTTP " + c.status}), marked down if it fails again`);
    }
    if (s.st !== was) changes.push(`${s.dom} [${s.cat}]: ${was} -> ${s.st}`);
  });

  // 3. industrial routes
  const prio = { High: "Do first", Medium: "Do next", Low: "Later" };
  await pool(O.routes, 6, async (r) => {
    if (!r.url) return;
    const host = hostOf(r.url);
    const t = host ? tranco[registrable(host)] : null;
    if (t) { r.tr = t.rank ?? "Not ranked"; r.trend = t.trend; }
    const was = r.status;
    if (HAND_DEAD.test(r.check || "") || HAND_BLOCKED.test(r.check || "")) return;
    const c = await check(r.url);
    const wasDown = /^Not reachable/.test(r.check || "");
    if ((c.live || c.blocked) && wasDown && (r.oks = (r.oks || 0) + 1) < OKS_TO_RESTORE) {
      r.fails = 0;
      changes.push(`${r.name}: loaded this week, restored if it loads again next week`);
      return;
    }
    if (c.live || c.blocked) r.oks = 0;
    if (c.live) { r.fails = 0; r.check = "Live - checked " + TODAY + (c.title ? " - " + c.title : ""); }
    else if (c.blocked) { r.fails = 0; if (!/^Opened in Chrome/.test(r.check || "")) r.check = "Blocks automated visits (HTTP " + c.status + ") - checked " + TODAY; }
    else {
      r.fails = (r.fails || 0) + 1;
      r.oks = 0;
      const already = /^Not reachable/.test(r.check || "");
      if (already || r.fails >= FAILS_TO_DOWN) r.check = "Not reachable (" + (c.deadTitle ? "page says \"" + c.title.slice(0, 50) + "\"" : c.err || "HTTP " + c.status) + ") - failed " + r.fails + " weekly check(s), last on " + TODAY;
      else changes.push(`${r.name}: failed this week, marked not reachable if it fails again`);
    }
    r.status = /^Yes/.test(r.exist || "") ? "Update existing listing" : /^Not reachable/.test(r.check) ? "Check - site not reachable" : prio[r.pri] || "Later";
    if (r.status !== was) changes.push(`${r.name}: ${was} -> ${r.status}`);
  });

  O.checked = TODAY;
  const counts = O.sites.reduce((a, s) => ((a[s.st] = (a[s.st] || 0) + 1), a), {});
  const summary = `Backlink weekly check ${TODAY}: ${Object.entries(counts).map(([k, v]) => k + " " + v).join(", ")}; ${changes.length} change(s)`;
  console.log(summary);
  for (const c of changes.slice(0, 80)) console.log("  " + c);

  if (DRY) return;
  const data = JSON.stringify(O).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  fs.writeFileSync(FILE, html.slice(0, i) + START + data + html.slice(j));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `summary=${summary}\n`);
})().catch((e) => { console.error(e); process.exit(1); });
