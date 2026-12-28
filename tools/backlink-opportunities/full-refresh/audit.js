// Audit opps.json (dashboard data) against the source files and the qualification rules.
const fs = require("fs");
const O = JSON.parse(fs.readFileSync("opps.json", "utf8"));
const raw = fs.readFileSync("backlinks_raw.tsv", "utf8").split(/\r?\n/).filter(Boolean).slice(1).map((l) => l.split("\t"));
const M = JSON.parse(fs.readFileSync("metrics.json", "utf8"));
const T = JSON.parse(fs.readFileSync("tranco.json", "utf8"));
const D = JSON.parse(fs.readFileSync("doc_backlinks.json", "utf8"));
const issues = [];
const add = (k, m) => issues.push([k, m]);

// 1. totals
const byCat = {};
for (const [c] of raw) byCat[c] = (byCat[c] || 0) + 1;
if (O.screened !== raw.length) add("totals", `screened ${O.screened} vs raw ${raw.length}`);
for (const c of O.cats) {
  if (byCat[c.cat] !== c.total) add("cat-total", `${c.cat}: dashboard ${c.total} vs raw ${byCat[c.cat]}`);
  const sum = c.a + c.b + c.chk + c.low + c.rej + (c.down || 0);
  const verify = c.total - sum;
  if (verify !== 0) add("cat-sum", `${c.cat}: A+B+chk+low+rej=${sum} vs total ${c.total} (${verify} rows with other status)`);
}
// tier counts in cats vs site rows
const sitesPerCat = {};
for (const s of O.sites.filter((x) => /^Tier/.test(x.st))) sitesPerCat[s.cat] = (sitesPerCat[s.cat] || 0) + 1;
for (const c of O.cats) if ((c.a + c.b) !== (sitesPerCat[c.cat] || 0)) add("cat-vs-sites", `${c.cat}: cats A+B=${c.a + c.b}, site rows=${sitesPerCat[c.cat] || 0}`);

// 2. rule check per qualified site (rows marked Down are expected to be down)
const downRows = O.sites.filter((s) => s.st === "Down");
for (const s of downRows) if (!/^(Site down|Not available)/.test(s.note || "")) add("down-without-reason", `${s.dom} [${s.cat}]`);
for (const s of O.sites.filter((x) => /^Tier/.test(x.st))) {
  const id = `${s.dom} [${s.cat}]`;
  if (s.da == null ? s.st !== "Tier B" || !["Press Release", "SEO Audit Sites"].includes(s.cat) : s.da < 30) add("rule-da", `${id} DA ${s.da}`);
  if (s.rel < 2) add("rule-rel", `${id} relevance ${s.rel}`);
  if (s.tf != null && s.tf < 15) add("rule-tf", `${id} TF ${s.tf}`);
  if (s.ratio != null && s.ratio < 0.5) add("rule-ratio", `${id} ratio ${s.ratio}`);
  if (s.tf == null && (s.tr === "Not ranked" || (typeof s.tr === "number" && s.tr > 200000))) add("rule-tranco", `${id} tranco ${s.tr}`);
  if (s.tf == null && s.tr == null) add("no-metric", `${id} has neither TF nor Tranco`);
  // metric matches source
  const m = M[s.dom];
  if (m && (m.tf !== s.tf || m.cf !== s.cf)) add("tf-mismatch", `${id} TF/CF ${s.tf}/${s.cf} vs source ${m.tf}/${m.cf}`);
  if (s.tf != null && s.cf) { const r = Math.round((s.tf / s.cf) * 100) / 100; if (r !== s.ratio) add("ratio-calc", `${id} ratio ${s.ratio} vs ${r}`); }
  const t = T[s.dom];
  if (t && t.rank != null && t.rank !== s.tr) add("tranco-mismatch", `${id} tranco ${s.tr} vs source ${t.rank}`);
  // DA matches raw
  const rr = raw.find((x) => x[0] === s.cat && (x[1].replace(/^https?:\/\//, "").replace(/\/$/, "") === s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")));
  if (!rr) add("url-not-in-raw", `${id} ${s.url}`);
  else if ((rr[2] ? Number(rr[2]) : null) !== s.da) add("da-mismatch", `${id} DA ${s.da} vs raw ${rr[2]}`);
  // site health
  if (s.note && /^(Not reachable|Not available|Site down)/.test(s.note)) add("dead-but-qualified", `${id}: ${s.note.slice(0, 70)}`);
  if (s.note && /^Blocked even/.test(s.note)) add("blocked-qualified", `${id}`);
  // contact sanity
  for (const e of String(s.contact || "").match(/[^\s,|]+@[^\s,|]+/g) || []) {
    const ed = e.split("@")[1];
    const root = s.dom.split(".").slice(-2)[0];
    if (!ed.includes(root)) add("contact-other-domain", `${id}: ${e}`);
  }
  if (s.pricing === "Paid" && !/known platform/.test(s.details || "")) add("paid-heuristic", `${id}: ${String(s.details || "").slice(0, 90)}`);
  if (typeof s.tr === "number" && s.tr > 1000000) add("tranco-over-1M", `${id} ${s.tr}`);
}
// duplicates
const seen = {};
for (const s of O.sites) { const k = s.url + "|" + s.cat; seen[k] = (seen[k] || 0) + 1; }
for (const [k, n] of Object.entries(seen)) if (n > 1) add("dup-site", k);

// 3. routes vs subagent file
if (O.routes.length !== D.records.length) add("routes-count", `${O.routes.length} vs ${D.records.length}`);
for (const r of O.routes) {
  const d = D.records.find((x) => x.url === r.url);
  if (!d) { add("route-missing-src", r.name); continue; }
  if (d.priority !== r.pri) add("route-pri", `${r.name} ${r.pri} vs ${d.priority}`);
  if (d.market !== r.mkt) add("route-mkt", `${r.name}`);
  const want = d.existing_tritorc_listing ? "Update existing listing" : null;
  if (want && r.status !== want) add("route-status", `${r.name} ${r.status}`);
  if (!want && r.status === "Update existing listing") add("route-status", `${r.name} wrongly marked existing`);
  if (!want && /Not reachable|Not available/.test(r.check || "") && r.status !== "Check - site not reachable") add("route-dead-status", `${r.name}: ${r.status}`);
  if (!want && !/Not reachable|Not available/.test(r.check || "")) { const exp = { High: "Do first", Medium: "Do next", Low: "Later" }[r.pri]; if (r.status !== exp) add("route-status-pri", `${r.name}: ${r.status} vs ${exp}`); }
  if (typeof r.tr === "number" && r.tr > 1000000) add("route-tranco-over-1M", `${r.name} ${r.tr}`);
  for (const e of String(r.contact || "").match(/[^\s,|]+@[^\s,|]+/g) || []) { const root = (r.dom || "").split(".").slice(-2)[0]; if (!e.split("@")[1].includes(root)) add("route-contact-other-domain", `${r.name}: ${e}`); }
}
// KPI numbers as shown
const kpi = {
  qualified: O.sites.filter((s) => /^Tier/.test(s.st)).length, down: O.sites.filter((s) => s.st === "Down").length, tierA: O.sites.filter((s) => s.st === "Tier A").length, tierB: O.sites.filter((s) => s.st === "Tier B").length,
  doFirst: O.routes.filter((r) => r.status === "Do first").length, update: O.routes.filter((r) => r.status === "Update existing listing").length,
  contacts: O.routes.filter((r) => r.contact).length + O.sites.filter((s) => s.contact && !/^Self-serve/.test(s.contact)).length,
  uniqueDomains: new Set(O.sites.map((s) => s.dom)).size,
};
const g = {};
for (const [k, m] of issues) (g[k] ||= []).push(m);
console.log("KPI", JSON.stringify(kpi));
for (const [k, a] of Object.entries(g)) console.log(`\n## ${k} (${a.length})\n` + a.slice(0, 25).join("\n"));
