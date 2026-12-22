// Write opps.json into the dashboard page as the BL_OPPS constant (keeps the last weekly-check date if present).
// usage: node inject-data.js <opps.json> <dashboard.html>
const fs = require("fs");
const [, , JSONF, PAGE] = process.argv;
const O = JSON.parse(fs.readFileSync(JSONF, "utf8"));
let s = fs.readFileSync(PAGE, "utf8");
const START = "\nconst BL_OPPS=";
const END = ";\nconst BL_SEED=";
const i = s.indexOf(START);
const j = s.indexOf(END, i);
if (i < 0 || j < 0) throw new Error("BL_OPPS block not found in " + PAGE);
const prev = JSON.parse(s.slice(i + START.length, j));
if (prev.checked && !O.checked) O.checked = prev.checked;
const data = JSON.stringify(O).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
s = s.slice(0, i) + START + data + s.slice(j);
for (const c of [...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1])) new Function(c); // syntax check
fs.writeFileSync(PAGE, s);
console.log(`BL_OPPS written: ${O.sites.length} sites, ${O.routes.length} routes, snapshot ${O.updated}`);
