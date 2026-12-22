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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- read the embedded data ----------
const html = fs.readFileSync(FILE, "utf8");
const START = "\nconst BL_OPPS=";
const END = ";\nconst BL_SEED=";
const i = html.indexOf(START);
const j = html.indexOf(END, i);
if (i < 0 || j < 0) throw new Error("BL_OPPS block not found in " + FILE);
const O = JSON.parse(html.slice(i + START.length, j));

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
  return { ...r, live: r.status >= 200 && r.status < 400, blocked: BLOCKED.has(r.status) };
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
const downNote = (c) => "Site down - " + (c.status === 404 ? "submission page not found (HTTP 404); the site may have moved it" : c.err || "HTTP " + c.status) + " - failed 2 checks on " + TODAY + " (weekly check)";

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
    const c = await check(s.url);
    const was = s.st;
    if (c.live || c.blocked) {
      // back online, or online but blocking robots: keep the note from the full refresh unless it said "down"
      if (/^Site down|^Not reachable|^Not available/.test(s.note || "")) s.note = (c.live ? "Live" : "Blocks automated visits (HTTP " + c.status + ")") + " on weekly check " + TODAY + (c.title ? " - " + c.title : "");
      s.st = s.tier;
      // Tranco rule applies only when there is no Majestic Trust Flow
      if (s.tf == null && (typeof s.tr !== "number" || s.tr > TRANCO_LIMIT)) s.st = "Low traffic";
    } else {
      s.st = "Down";
      s.note = downNote(c);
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
    const c = await check(r.url);
    const was = r.status;
    if (c.live) r.check = "Live - checked " + TODAY + (c.title ? " - " + c.title : "");
    else if (c.blocked) { if (!/^Opened in Chrome/.test(r.check || "")) r.check = "Blocks automated visits (HTTP " + c.status + ") - checked " + TODAY; }
    else r.check = "Not reachable (" + (c.err || "HTTP " + c.status) + ") - failed 2 checks on " + TODAY;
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
