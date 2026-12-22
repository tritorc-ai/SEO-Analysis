// Fetch Tranco ranks for domains.txt -> tranco.json  {domain: {rank, rank30, trend, queried}}
const fs = require("fs");
const doms = fs.readFileSync("domains.txt", "utf8").split(/\r?\n/).filter(Boolean);
const out = fs.existsSync("tranco.json") ? JSON.parse(fs.readFileSync("tranco.json", "utf8")) : {};
// Tranco ranks registrable domains; strip subdomains except multi-part TLDs.
function root(d) {
  const p = d.split(".");
  const twoPart = /\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(d);
  return p.slice(twoPart ? -3 : -2).join(".");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (const d of doms) {
    if (out[d]) continue;
    const r = root(d);
    try {
      const res = await fetch("https://tranco-list.eu/api/ranks/domain/" + r);
      if (res.status === 429) { await sleep(10000); continue; }
      const j = await res.json();
      const ranks = j.ranks || [];
      const rank = ranks.length ? ranks[0].rank : null;
      const rank30 = ranks.length > 29 ? ranks[29].rank : ranks.length ? ranks[ranks.length - 1].rank : null;
      let trend = null;
      if (rank && rank30) trend = rank < rank30 * 0.95 ? "Rising" : rank > rank30 * 1.05 ? "Falling" : "Stable";
      out[d] = { root: r, rank, rank30, trend, queried: new Date().toISOString().slice(0, 10) };
    } catch (e) {
      out[d] = { root: r, error: String(e).slice(0, 80) };
    }
    fs.writeFileSync("tranco.json", JSON.stringify(out));
    await sleep(1100);
  }
  const v = Object.values(out);
  console.log("done", v.length, "ranked", v.filter((x) => x.rank).length, "errors", v.filter((x) => x.error).length);
})();
