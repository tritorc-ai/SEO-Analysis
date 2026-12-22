// Write opps.json into the dashboard page as the BL_OPPS constant (keeps the last weekly-check date if present).
// usage: node inject-data.js <opps.json> <dashboard.html>
const fs = require("fs");
const [, , JSONF, PAGE] = process.argv;
const O = JSON.parse(fs.readFileSync(JSONF, "utf8"));
let s = fs.readFileSync(PAGE, "utf8");
const m = s.match(/\r?\nconst BL_OPPS=/);
const i = m ? m.index : -1;
const START = m ? m[0] : "";
const e = i < 0 ? null : /;\r?\nconst BL_SEED=/.exec(s.slice(i));
const j = e ? i + e.index : -1;
if (i < 0 || j < 0) throw new Error("BL_OPPS block not found in " + PAGE);
const prev = JSON.parse(s.slice(i + START.length, j));
if (prev.checked && !O.checked) O.checked = prev.checked;
const data = JSON.stringify(O).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
s = s.slice(0, i) + START + data + s.slice(j);
for (const c of [...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1])) new Function(c); // syntax check
fs.writeFileSync(PAGE, s);
console.log(`BL_OPPS written: ${O.sites.length} sites, ${O.routes.length} routes, snapshot ${O.updated}`);
