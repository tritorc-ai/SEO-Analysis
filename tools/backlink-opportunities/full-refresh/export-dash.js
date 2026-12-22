// Export the qualification workbook into compact JSON for the SEO dashboard's "Backlink opportunities" tab.
// usage: node export-dash.js <workbook.xlsx> <out.json>
const fs = require("fs");
const ExcelJS = require("exceljs");
const [, , IN, OUT] = process.argv;
const val = (c) => {
  let v = c.value;
  if (v && typeof v === "object") {
    if ("formula" in v || "sharedFormula" in v) v = v.result ?? null;
    else if ("result" in v) v = v.result;
    else if ("text" in v) v = v.text;
    else if ("richText" in v) v = v.richText.map((r) => r.text).join("");
  }
  return v === undefined || v === "" ? null : v;
};
const link = (c) => (c.value && typeof c.value === "object" && c.value.hyperlink) || null;

(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(IN);

  // Tier A / B sites from the scored shortlist (deduplicate by URL + category)
  const sl = wb.getWorksheet("Shortlist (scored)");
  const H = sl.getRow(1).values.slice(1);
  const col = (name) => H.indexOf(name) + 1;
  const sites = [];
  const seen = new Set();
  sl.eachRow((r, i) => {
    if (i < 2) return;
    const st = val(r.getCell(col("Final Status")));
    if (!st || !/^(Tier|Check - page or site down)/.test(st)) return;
    const url = link(r.getCell(col("Website URL"))) || val(r.getCell(col("Website URL")));
    const key = url + "|" + val(r.getCell(col("Backlink Category")));
    if (seen.has(key)) return;
    seen.add(key);
    sites.push({
      st: /^Tier/.test(st) ? st.replace(/ - .*/, "") : "Down", cat: val(r.getCell(col("Backlink Category"))), url,
      dom: val(r.getCell(col("Domain"))), da: val(r.getCell(col("DA"))), tf: val(r.getCell(col("Trust Flow"))),
      cf: val(r.getCell(col("Citation Flow"))), ratio: val(r.getCell(col("TF/CF"))), rd: val(r.getCell(col("Referring Domains"))),
      tr: val(r.getCell(col("Tranco Rank"))), trend: val(r.getCell(col("Trend (30d)"))), topic: val(r.getCell(col("Majestic Topic"))),
      rel: val(r.getCell(col("Relevance"))), ctry: val(r.getCell(col("Country"))), crawl: val(r.getCell(col("Last Crawled"))),
      pricing: val(r.getCell(col("Pricing"))), details: val(r.getCell(col("Price Details"))),
      contact: val(r.getCell(col("Contact"))), note: val(r.getCell(col("Site Check"))),
    });
  });

  // Industrial routes from the Word document
  const dr = wb.getWorksheet("Industrial Routes (doc)");
  const DH = dr.getRow(3).values.slice(1);
  const dc = (name) => DH.indexOf(name) + 1;
  const routes = [];
  const legend = {};
  let inLegend = false;
  dr.eachRow((r, i) => {
    if (i < 4) return;
    const n = val(r.getCell(1));
    if (typeof n === "number") {
      routes.push({
        sec: val(r.getCell(dc("Section"))), type: val(r.getCell(dc("Route Type"))), name: val(r.getCell(dc("Website"))),
        url: link(r.getCell(dc("Website"))), dom: val(r.getCell(dc("Domain"))), mkt: val(r.getCell(dc("Market"))),
        act: val(r.getCell(dc("Free Route / Recommended Action (from doc)"))), tgt: val(r.getCell(dc("Target Pages"))),
        pri: val(r.getCell(dc("Doc Priority"))), exist: val(r.getCell(dc("Existing TRITORC Listing?"))),
        tr: val(r.getCell(dc("Tranco Rank"))), trend: val(r.getCell(dc("Traffic Trend (30d)"))), check: val(r.getCell(dc("Site Check"))),
        contact: val(r.getCell(dc("Contact"))), pnote: val(r.getCell(dc("Pricing Note (from site)"))),
        repo: val(r.getCell(dc("Also in Repo List?"))), status: val(r.getCell(dc("Action Status"))),
      });
    } else if (val(r.getCell(2)) === "Target page codes (from the document)") inLegend = true;
    else if (inLegend && val(r.getCell(2))) legend[val(r.getCell(2))] = val(r.getCell(3));
  });

  // Category summary
  const sm = wb.getWorksheet("Summary");
  const cats = [];
  sm.eachRow((r, i) => {
    if (i < 2) return;
    const cat = val(r.getCell(1));
    const fit = val(r.getCell(2));
    if (!cat || !fit) return;
    const z = (k) => val(r.getCell(k)) ?? 0;
    cats.push({ cat, fit, total: z(3), a: z(4), b: z(5), chk: z(6), low: z(7), rej: z(8), down: z(9), why: val(r.getCell(10)) });
  });

  // Tools log
  const tl = wb.getWorksheet("Tools Log");
  const tools = [];
  tl.eachRow((r, i) => {
    if (i < 2 || typeof val(r.getCell(1)) !== "number") return;
    tools.push([val(r.getCell(2)), val(r.getCell(3)), val(r.getCell(4)), val(r.getCell(5)), val(r.getCell(6)), val(r.getCell(7))]);
  });

  // original tier, so a weekly check can restore a site that comes back online
  const FIT_HIGH = ["Business Listings", "Directory Submission", "Press Release", "PPT & PDF Submission", "Video Submission", "Event Submission"];
  for (const s of sites) s.tier = (s.da >= 40 && FIT_HIGH.includes(s.cat)) || s.rel >= 3 ? "Tier A" : "Tier B";
  const screened = cats.reduce((a, c) => a + (c.total || 0), 0);
  const out = { updated: new Date().toISOString().slice(0, 10), screened, sites, routes, legend, cats, tools };
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(JSON.stringify({ sites: sites.length, routes: routes.length, cats: cats.length, tools: tools.length, legend: Object.keys(legend).length, screened, bytes: fs.statSync(OUT).size }));
})();
