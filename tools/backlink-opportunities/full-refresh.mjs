#!/usr/bin/env node
// Full refresh of the backlink opportunities data (see README.md). Run from this folder after `npm install`:
//   node full-refresh.mjs shortlist   build the workbook from the inputs, list the shortlisted domains to check
//   node full-refresh.mjs auto        Tranco ranks + website visits for the shortlist (automatic, ~15 min)
//   node full-refresh.mjs build       final workbook + audit + write the data into the dashboard page
//   node full-refresh.mjs all         auto, then build
// Inputs and outputs live in ./data (git-ignored: the repository is public). Override with BACKLINK_DATA=<folder>.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const S = path.join(HERE, "full-refresh");
const DATA = path.resolve(process.env.BACKLINK_DATA || path.join(HERE, "data"));
const PAGE = path.join(HERE, "..", "..", "dashboard", "TRITORC_Website_SEO_Dashboard.html");
const WB = path.join(DATA, "Tritorc_Backlink_Qualification.xlsx");
const step = process.argv[2];

const need = (f, how) => { if (!fs.existsSync(path.join(DATA, f))) { console.error(`Missing ${path.join(DATA, f)}: ${how}`); process.exit(1); } };
const run = (script, ...args) => {
  console.log(`\n> ${script} ${args.map((a) => path.basename(a)).join(" ")}`);
  const r = spawnSync(process.execPath, [path.join(S, script), ...args], { cwd: DATA, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 1);
};
const opt = (f) => path.join(DATA, f); // optional inputs: the builder skips files that do not exist
const build = () => run("build-workbook.js", opt("backlinks_raw.tsv"), opt("metrics.json"), WB, opt("tranco.json"), opt("visited.json"), opt("platforms.json"), opt("doc_backlinks.json"), opt("chrome.json"));

async function shortlistFiles() {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(WB);
  const sl = wb.getWorksheet("Shortlist (scored)");
  const doms = new Set();
  const visit = new Map();
  sl.eachRow((r, i) => {
    if (i < 2) return;
    const d = r.getCell(5).value;
    if (typeof d === "string") doms.add(d.replace(/^www\./, ""));
    const st = String(r.getCell(2).value || "");
    const u = r.getCell(4).value && r.getCell(4).value.hyperlink;
    if (/^Tier/.test(st) && u) visit.set(u, { url: u, domain: d, cat: r.getCell(3).value, tier: st });
  });
  fs.writeFileSync(path.join(DATA, "domains.txt"), [...doms].join("\n"));
  fs.writeFileSync(path.join(DATA, "visit.json"), JSON.stringify([...visit.values()]));
  console.log(`domains.txt: ${doms.size} domains to check in Majestic and Tranco; visit.json: ${visit.size} pages to visit`);
}

if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true });
if (step === "shortlist") {
  need("backlinks_raw.tsv", "scrape the Backlink Repository first (README step 1)");
  build();
  await shortlistFiles();
} else if (step === "auto" || step === "all") {
  need("domains.txt", "run `node full-refresh.mjs shortlist` first");
  for (const f of ["tranco.json", "visited.json"]) if (fs.existsSync(opt(f))) fs.renameSync(opt(f), opt(f + ".bak"));
  run("tranco.js");
  run("visit.js");
  if (step === "all") { build(); run("export-dash.js", WB, opt("opps.json")); run("audit.js"); run("inject-data.js", opt("opps.json"), PAGE); }
} else if (step === "build") {
  need("backlinks_raw.tsv", "README step 1");
  build();
  run("export-dash.js", WB, opt("opps.json"));
  run("audit.js");
  run("inject-data.js", opt("opps.json"), PAGE);
  console.log(`\nWorkbook: ${WB}\nDashboard page updated: ${PAGE}\nReview the audit above, then commit the page and push to the dashboard branch.`);
} else {
  console.log("Usage: node full-refresh.mjs shortlist | auto | build | all   (see README.md)");
  process.exit(step ? 1 : 0);
}
