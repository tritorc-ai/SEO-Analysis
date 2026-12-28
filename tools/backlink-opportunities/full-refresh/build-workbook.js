// Tritorc backlink workbook v2: repo scrape + Majestic metrics.
// usage: node build2.js <raw.tsv> <metrics.json> <out.xlsx>
const fs = require("fs");
const ExcelJS = require("exceljs");
const [, , IN, MET, OUT, TRA, VIS, PLAT, DOCP, CHP] = process.argv;
// read JSON and turn HTML entities in scraped titles and links back into plain characters
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8").replace(/&amp;/g, "&").replace(/&quot;|&#0?34;/g, '\\"').replace(/&#0?39;|&#x27;|&apos;|&rsquo;/gi, "'").replace(/&nbsp;|&#160;/g, " ").replace(/&mdash;|&ndash;|&#821[12];/g, "-"));
const CH = CHP && fs.existsSync(CHP) ? readJson(CHP) : {};
const normU = (u) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").toLowerCase();
function chromeInfo(url) {
  const r = CH[normU(url)];
  if (!r) return null;
  const note = r.hard ? "Blocked even in a real browser (Cloudflare / regional block) - check by hand, e.g. via VPN" : r.dead ? "Not available: " + (r.ti || "site down") : "Opened in Chrome " + (r.on || "22-Dec-2026") + " - " + (r.ti || "");
  const contact = [(r.em || []).join(", ") || null, r.c || null].filter(Boolean).join(" | ") || null;
  const details = r.p ? "Pricing / advertise page: " + r.p + (r.pr && r.pr.length ? " (prices seen: " + r.pr.join(", ") + ")" : "") : null;
  return { note, contact, details, pricing: r.pricing || null, ok: !r.hard && !r.dead, fr: r.fr || "" };
}
const DOC = DOCP && fs.existsSync(DOCP) ? readJson(DOCP) : null;
const DR = DOC ? DOC.records || [] : [];
const DS = { total: DR.length, live: DR.filter((r) => r.visit && r.visit.live).length, blocked: DR.filter((r) => r.visit && r.visit.blocked).length, ranked: DR.filter((r) => r.tranco && r.tranco.rank != null).length, overlap: DR.filter((r) => r.already_in_repo_list).length, high: DR.filter((r) => r.priority === "High").length, existing: DR.filter((r) => r.existing_tritorc_listing).length };
const V = VIS && fs.existsSync(VIS) ? readJson(VIS) : {};
const RC = fs.existsSync(process.cwd() + "/recheck.json") ? JSON.parse(fs.readFileSync(process.cwd() + "/recheck.json", "utf8")) : {};
const P = PLAT && fs.existsSync(PLAT) ? JSON.parse(fs.readFileSync(PLAT, "utf8")) : {};
function siteInfo(url, d) {
  const v = V[hrefOf(url)] || null;
  const p = P[d] || null;
  const usePlat = !!p;
  let pricing = null, details = null, contact = null, note = null;
  if (v) {
    const state = v.live ? "Live" : v.blocked ? "Blocks automated visits (HTTP " + v.status + ")" : "Not reachable (" + (v.err || "HTTP " + v.status) + ")";
    note = state + " - visited " + v.visited + (v.guestPostPage ? " - has guest-post page" : "") + (v.title ? " - " + v.title.slice(0, 80) : "");
    const rc = RC[hrefOf(url)];
    const down = !v.live && !v.blocked && !(rc && rc.st >= 200 && rc.st < 400);
    const code = rc ? (rc.err || rc.st) : (v.err || v.status);
    if (!v.live && rc && rc.st >= 200 && rc.st < 400) note = "Live on recheck " + (rc.on || "22-Dec-2026") + (rc.title ? " - " + rc.title : "") + " (first visit failed: " + (v.err || "HTTP " + v.status) + ")";
    if (down) note = (code === 404 ? "Site down - submission page not found (HTTP 404); the site may have moved it" : "Site down - " + (typeof code === "number" ? "HTTP " + code : code)) + " - failed 2 checks on " + ((rc && rc.on) || "22-Dec-2026") + "; recheck before use";
    if (v.live) {
      const articleSrc = /\/articles?\/|\/news\/|detail\.php|\.pdf|\/moving\/|\/blog\//i.test(v.pricingUrl || "") || /\/[^/?#]*-[^/?#]*-[^/?#]*-[^/?#]*/.test((v.pricingUrl || "").replace(/^https?:\/\/[^/]+/, ""));
      pricing = v.pricing === "Unclear" || (v.pricing === "Paid" && articleSrc) ? "To check" : v.pricing === "Paid" ? "Paid options" : v.pricing;
      details = articleSrc ? null : v.prices && v.prices.length ? "Prices on " + (v.pricingUrl || "the page") + ": " + v.prices.join(", ") + " - may be ad rates or premium tiers; check whether a free listing exists" : v.pricingUrl ? "See " + v.pricingUrl : null;
      const c = [];
      const own = (v.emails || []).filter((e) => e.split("@")[1].includes(new URL(hrefOf(url)).hostname.split(".").slice(-2)[0]));
      const foreign = new Set((v.emails || []).map((e) => e.split("@")[1]));
      const em = own.length ? own : foreign.size > 1 ? [] : v.emails || []; // several unrelated domains = listed companies' emails, not the site's
      if (em.length) c.push(em.join(", "));
      if (v.contactUrl && !/constantcontact|list-manage|mailchimp/i.test(v.contactUrl)) c.push(v.contactUrl);
      contact = c.length ? c.join(" | ") : null;
    }
  }
  const ch = chromeInfo(url);
  if (ch) { note = ch.note; if (ch.contact) contact = ch.contact; if (ch.details && !usePlat) details = ch.details; if (ch.pricing && !usePlat) pricing = ch.pricing; else if (ch.ok && !usePlat && (!pricing || pricing === "To check") && /free/i.test(ch.fr)) pricing = "Free (wording on page - verify)"; }
  if (usePlat) { pricing = p[0]; details = p[1] + (p[3] ? " (seen on the site " + p[3] + ")" : " (known platform terms - verify)"); contact = p[3] ? p[2] || null : contact || p[2]; }
  return { pricing, details, contact, note, visited: !!v };
}
const M = fs.existsSync(MET) ? JSON.parse(fs.readFileSync(MET, "utf8")) : {};
const T = TRA && fs.existsSync(TRA) ? JSON.parse(fs.readFileSync(TRA, "utf8")) : {};

const FIT = {
  "Business Listings": "High", "Directory Submission": "High", "Press Release": "High",
  "PPT & PDF Submission": "High", "Video Submission": "High", "Event Submission": "High",
  "Guest Blogging": "Medium", "Article Submission": "Medium", "Image Submission": "Medium",
  "Infographic Submission": "Medium", "Q&A": "Medium", "Job Posting": "Medium",
  "Podcast Submission": "Medium", "SEO Audit Sites": "Medium",
  "Social Bookmarking": "Low", "Web 2.0": "Low", "Forum Submission": "Low",
  "Micro Blogging": "Low", "RSS Feed Submission": "Low",
  "Classified Listings": "Reject", "Rough Draft Links": "Reject",
};
const WHY_FIT = {
  High: "Editorial or B2B profile link that buyers in industry actually see",
  Medium: "Useful only when the site matches industry or business topics",
  Low: "Mostly user-generated links with little SEO value for B2B",
  Reject: "Spam-prone or unvetted list; risk outweighs value",
};
const ORDER = ["Press Release", "Business Listings", "Directory Submission", "PPT & PDF Submission",
  "Video Submission", "Event Submission", "Guest Blogging", "Article Submission", "Image Submission",
  "Infographic Submission", "Q&A", "Job Posting", "Podcast Submission", "SEO Audit Sites",
  "Social Bookmarking", "Web 2.0", "Forum Submission", "Micro Blogging", "RSS Feed Submission",
  "Classified Listings", "Rough Draft Links"];

const INDUSTRIAL = /industr|engineer|manufactur|petro|oil-?(and-?)?gas|energy|pipeline|hydraul|valve|bolt|torque|flange|\bb2b|tradeindia|indiamart|exportersindia|nexport|traderscity|indiatradezone|tradesights|onestopb2b|rajb2b|steel|construction/i;
const BUSINESS = /business|biz|entrepreneur|startup|company|corporat|commerce|chamber|newswire|press|release|\bpr|news|linkedin|bing|google|yahoo|bbb\.org|mapquest|here\.com|openstreetmap|yellowpages|hotfrog|crunchbase|slideshare|scribd|issuu|youtube|vimeo|dailymotion|event|expo|job|career|hiring|marketing|b2b|forbes|inc\.com|fastcompany|entrepreneur/i;
const LIFESTYLE = /\bmom|mama|baby|food|kitchen|recipe|fashion|dress|style|travel|trip|booking|zomato|salon|\bpet|dog|music|guitar|game|gaming|crypto|bitcoin|coin|ethereum|wedding|health|fitness|bodybuild|kpop|comic|movie|sport|cycling|bmx|knitting|garden|homeopath|sweepstake|casino|deaf|ocd|distill|shroom|unicycl|equestria|purse|fragrance|basenotes|lifehack|cafemom|hellogiggles|thekitchn|disney|coupon|militar|attorney|law|accountant|cpadirectory|magicpin|learnpick|edutopia|elephant|tim\.blog|t-nation|dogs|bark|crunchyroll|9gag|ebaumsworld|dailyhaha|stupidvideos|bookmyshow|wattpad|twitch|break\.com|vidmax|disclose\.tv/i;
const TLD = [
  [/\.co\.in$|\.in$/, "India"], [/\.ae$/, "UAE"], [/\.sa$/, "Saudi Arabia"], [/\.qa$/, "Qatar"],
  [/\.om$/, "Oman"], [/\.co\.uk$|\.uk$/, "United Kingdom"], [/\.de$/, "Germany"], [/\.fr$/, "France"],
  [/\.it$/, "Italy"], [/\.ru$/, "Russia"], [/\.se$/, "Sweden"], [/\.ca$/, "Canada"],
  [/\.com\.au$|\.au$/, "Australia"], [/\.com\.ar$|\.ar$/, "Argentina"], [/\.za$/, "South Africa"],
  [/\.be$/, "Belgium"], [/\.nl$/, "Netherlands"], [/\.es$/, "Spain"], [/\.br$/, "Brazil"],
  [/\.nz$/, "New Zealand"], [/\.vn$/, "Vietnam"],
  [/\.edu$|\.gov$|\.us$/, "United States"], [/\.eu$/, "Europe"],
];
const domainOf = (u) => u.trim().replace(/^https?:\/\//i, "").replace(/^www\.|^w\./i, "").split(/[\/?#]/)[0].toLowerCase();
const hrefOf = (u) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : "https://" + u.trim());
const country = (d) => { for (const [re, c] of TLD) if (re.test(d)) return c; return "Global .com/.org/.net (verify)"; };
function relevance(cat, url) {
  const fit = FIT[cat];
  if (fit === "Reject") return [0, "Category rejected for Tritorc"];
  if (LIFESTYLE.test(url)) return [0, "Consumer or lifestyle topic, no Tritorc buyers"];
  if (INDUSTRIAL.test(url)) return [3, "Industrial / B2B trade keyword in site"];
  if (BUSINESS.test(url)) return [2, "Business, PR or B2B audience"];
  if (fit === "High") return [2, "B2B listing or distribution channel"];
  return [1, "General topic; check the site's audience by hand"];
}
const metricsFor = (d) => M[d] || M[d.replace(/^www\./, "")] || null;
// mirror of the Excel status formula
function status(da, tf, cf, rel, fit, tr, note) {
  const ratio = tf != null && cf ? tf / cf : null;
  if (fit === "Reject") return "Reject - category";
  if (rel < 2) return "Reject - not relevant";
  if (da != null && da < 30) return "Reject - DA below 30";
  if (ratio != null && ratio < 0.5) return "Reject - spam risk (TF/CF below 0.5)";
  if (tf != null && tf < 15) return "Reject - Trust Flow below 15";
  if (da != null && tf == null && tr === "Not ranked") return "Reject - low traffic (not ranked)";
  if (da != null && tf == null && typeof tr === "number" && tr > 200000) return "Reject - low traffic (rank below 200k)";
  if (note && /^Site down|^Not available/.test(note)) return "Check - page or site down";
  if (fit === "Low" && rel < 3) return "Low priority";
  // the repo gives no DA for this row: at most Tier B, on Trust Flow or a top-200k Tranco rank
  if (da == null) return tf != null || (typeof tr === "number" && tr <= 200000) ? "Tier B" : "Check DA";
  return ((da >= 40 && fit === "High") || rel >= 3 ? "Tier A" : "Tier B") + (tf != null || tr != null ? "" : " - verify TF");
}

// ---------- read ----------
const lines = fs.readFileSync(IN, "utf8").split(/\r?\n/).filter(Boolean);
lines.shift();
const byCat = {};
for (const l of lines) {
  const [cat, url, daRaw] = l.split("\t");
  if (!url) continue;
  const da = daRaw && /^\d+$/.test(daRaw.trim()) ? Number(daRaw) : null;
  (byCat[cat] ||= []).push({ url: url.trim(), da });
}

// ---------- workbook ----------
const wb = new ExcelJS.Workbook();
wb.creator = "Tritorc SEO";
wb.created = new Date();
wb.calcProperties.fullCalcOnLoad = true;
const FONT = { name: "Arial", size: 10 };
const HEAD_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
const TOOL_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
const INPUT_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF9C4" } };
const thin = { style: "thin", color: { argb: "FFD0D5DD" } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

const COLS = [
  { h: "#", w: 6 },                                   // A
  { h: "Website URL", w: 46 },                        // B
  { h: "Domain", w: 26 },                             // C
  { h: "Domain Authority (DA, repo)", w: 11 },        // D
  { h: "Trust Flow (Majestic)", w: 10, tool: true },  // E
  { h: "Citation Flow (Majestic)", w: 10, tool: true }, // F
  { h: "TF/CF Ratio (spam check)", w: 10, tool: true }, // G
  { h: "Referring Domains", w: 11, tool: true },      // H
  { h: "Tranco Rank (global, lower = bigger)", w: 12, tool: true }, // I
  { h: "Traffic Trend (30 days)", w: 10, tool: true }, // J
  { h: "Majestic Topic", w: 26, tool: true },         // I
  { h: "Relevance to Tritorc (0-3)", w: 11, input: true }, // J
  { h: "Relevance Reason", w: 32 },                   // K
  { h: "Pricing (Free / Paid)", w: 12, input: true }, // L
  { h: "Price Details (if paid)", w: 22, input: true }, // M
  { h: "Recency (last crawled)", w: 14, input: true }, // N
  { h: "Contact Details", w: 26, input: true },       // O
  { h: "Country (from domain)", w: 20, input: true }, // P
  { h: "Backlink Category", w: 18 },                  // Q
  { h: "Category Fit", w: 9 },                        // R
  { h: "Qualification Status", w: 32 },               // S
  { h: "Notes", w: 28, input: true },                 // T
];
const STATUS_COL = "U";

// ---- Read Me ----
const rm = wb.addWorksheet("Read Me", { properties: { tabColor: { argb: "FFD42426" } } });
rm.columns = [{ width: 30 }, { width: 115 }];
const nMet = Object.values(M).filter((x) => x && x.tf != null).length;
const DOMF = require("path").join(require("path").dirname(IN), "domains.txt"); // shortlisted domains to look up
const nTot = fs.existsSync(DOMF) ? fs.readFileSync(DOMF, "utf8").split(/\r?\n/).filter(Boolean).length : nMet;
[
  ["TRITORC BACKLINK QUALIFICATION WORKBOOK", ""],
  ["Sources", "1) Backlink Repository (repo.accesstool.in): all 21 categories, URL + DA. 2) Majestic Site Explorer (via Toolzbuy): Trust Flow, Citation Flow, referring domains, topic and last-crawled date for the " + nMet + " shortlisted domains. Pulled " + new Date().toISOString().slice(0, 10) + ". 3) Tranco (free public ranking): global rank and 30-day trend for every shortlisted domain."],
  ["Tabs to read first", "Tools Log = every tool tried and what it gave. Column Guide = what each column means and how to use the workbook. Shortlist (scored) = the ranked list to work from. Industrial Routes (doc) = industry-specific routes from the marketing team's Word document; start with these."],
  ["Why Majestic, not Moz", "Moz PA and Spam Score could not be pulled (shared Moz and Semrush logins were down). Majestic gives equivalent signals: Trust Flow = link quality (stands in for PA), TF/CF ratio = spam check (stands in for Spam Score)."],
  ["", ""],
  ["HOW TO USE", ""],
  ["Blue columns", "Filled from Majestic. Leave as is."],
  ["Yellow columns", "Pricing, Price Details, Contact and Notes were pre-filled by visiting each Tier A/B site; check and complete them. Relevance, Recency and Country are pre-filled; correct them if wrong."],
  ["Qualification Status", "A formula. It updates on its own when you change DA, Trust Flow, Citation Flow or Relevance. Do not type over it."],
  ["Example row", "Business Listings > exportersindia.com: DA 55, TF 53, CF 40, ratio 1.33, Relevance 3, Free, -, 2026-12-20, contact form, India -> Tier A"],
  ["", ""],
  ["QUALIFICATION RULES", ""],
  ["Domain Authority (DA)", "30 or more. 40+ is strong."],
  ["Trust Flow (TF)", "15 or more. Measures how close the site is to trusted seed sites; replaces Page Authority."],
  ["TF/CF ratio", "0.5 or more. Below 0.5 means many links but few trusted ones, the usual sign of a spammy link profile; replaces Spam Score."],
  ["Relevance to Tritorc", "3 = oil & gas, power, pipeline, industrial, B2B trade, or links to a competitor (Hytorc, Enerpac, Norbar, Hydratight, ITH, Atlas Copco, Plarad, Alkitronic, Climax, Mirage, T.D. Williamson, Furmanite). 2 = business, PR or B2B directory. 1 = general. 0 = consumer or lifestyle. Need 2 or more."],
  ["Keywords checked", "bolting tools, hydraulic torque wrench, bolt tensioner, flange management, on-site machining, flange facing, hot tapping, line stopping, pipeline integrity, leak sealing"],
  ["Pricing", "Free first. Paid only if fairly priced (about USD 150-300 for DA 30-50, up to USD 500 for DA 50+) and the link is do-follow and permanent."],
  ["Tranco Rank", "Free research ranking of the world's top 1 million sites (tranco-list.eu). Lower = more traffic. Used for domains Majestic could not check: must be in the top 200,000. 'Not ranked' = not in Tranco's list at all = rejected. Ranks above 1,000,000 come from Tranco's extended list."],
  ["Traffic Trend", "Tranco rank today vs 30 days ago: Rising, Stable or Falling. A falling site is a warning sign."],
  ["Recency", "Tie-breaker, not a hard filter. Pre-filled with Majestic's last successful crawl date."],
  ["Country", "Pre-filled from the domain ending. Prefer India, Middle East, US, UK/EU, SE Asia audiences."],
  ["Category Fit", "High: Press Release, Business Listings, Directory, PPT & PDF, Video, Event. Medium: Guest Blogging, Article, Image, Infographic, Q&A, Job Posting, Podcast, SEO Audit. Low: Social Bookmarking, Web 2.0, Forum, Micro Blogging, RSS. Reject: Classified Listings, Rough Draft Links."],
  ["", ""],
  ["STATUS MEANINGS", ""],
  ["Tier A", "DA 40+ in a High-fit category, or relevance 3, and passes TF and spam checks. Do these first."],
  ["Tier B", "DA 30+, relevance 2+, passes TF and spam checks. Do after Tier A."],
  ["... - verify TF", "No Majestic or Tranco data for this row (not on the shortlist)."],
  ["Check DA", "The repo gives no DA (Press Release, SEO Audit), there is no Majestic data yet and the site is outside Tranco's top 200,000. Not counted as qualified. Type the DA or Trust Flow in to score it."],
  ["No DA in the repo", "Press Release sites have no DA in the repository. They qualify as Tier B at most, on Trust Flow 15+ or, without Majestic data, a Tranco rank in the top 200,000."],
  ["Low priority", "Low-fit category; only worth it for brand presence."],
  ["Check - page or site down", "The submission page did not load on two separate checks, or the site no longer offers what the list says (hijacked, closed or repurposed; the note gives the reason). Not counted as qualified."],
  ["Reject - ...", "Fails a rule. The reason is shown."],
  ["", ""],
  ["Caveat", "Relevance and Country are automatic guesses from the domain text. Spot-check before outreach. Majestic values are for the root domain or subdomain, not the exact submission page."],
].forEach((r) => rm.addRow(r));
rm.eachRow((row, i) => {
  row.eachCell((c) => { c.font = { ...FONT }; c.alignment = { wrapText: true, vertical: "top" }; });
  const a = row.getCell(1).value;
  if (i === 1) row.getCell(1).font = { ...FONT, size: 14, bold: true, color: { argb: "FFD42426" } };
  else if (a && a === String(a).toUpperCase() && !row.getCell(2).value) row.getCell(1).font = { ...FONT, bold: true, size: 11 };
  else row.getCell(1).font = { ...FONT, bold: true };
});
rm.getCell("A6").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
rm.getCell("A7").fill = INPUT_FILL;


// ---- Tools Log ----
const nTr = Object.values(T).filter((x) => x && x.rank).length;
const VV = Object.values(V); const nVis = VV.length, nLive = VV.filter((x) => x.live).length, nBlock = VV.filter((x) => x.blocked).length, nDead = nVis - nLive - nBlock;
const nTrNot = Object.values(T).filter((x) => x && !x.rank && !x.error).length;
const tl = wb.addWorksheet("Tools Log", { properties: { tabColor: { argb: "FF7C3AED" } } });
tl.columns = [{ width: 5 }, { width: 26 }, { width: 28 }, { width: 12 }, { width: 50 }, { width: 13 }, { width: 50 }];
const TL = [
  ["#", "Tool", "How we accessed it", "Date", "What we tried and what happened", "Outcome", "What it gave the workbook"],
  [1, "backlinkrepo.com", "Direct website", "21-Dec-2026", "Site kept redirecting between backlinkrepo.com and www.backlinkrepo.com and never loaded.", "FAILED", "Nothing. Wrong address; the real repository is repo.accesstool.in."],
  [2, "Backlink Repository (repo.accesstool.in)", "Toolzbuy login (user's Chrome)", "21-Dec-2026", "Opened the dashboard, read all 21 category tables directly from each page.", "WORKED", "All 8,274 sites: Website URL, Domain Authority (DA) and Backlink Category. DA is missing for Press Release, SEO Audit Sites and Rough Draft Links (the repo does not list it)."],
  [3, "Moz Link Explorer (free)", "moz.com, no account", "21-Dec-2026", "Not signed in. Free account allows only 10 lookups a month, far short of 327.", "NOT USED", "Nothing."],
  [4, "Moz Pro", "Toolzbuy shared access (moz.accesstool.in)", "21-Dec-2026", "Opened on Moz's own login page; the shared Moz account was signed out. Retried Link Explorer directly, same result.", "FAILED", "Nothing. This is why Page Authority (PA) and Moz Spam Score are not in the workbook."],
  [5, "Semrush", "Toolzbuy shared access, Server 1 (semnew.accesstool.in)", "21-Dec-2026", "Worked for a single test: indiamart.com = Authority Score 90, 98.8K referring domains, 80% follow links. Bulk Analysis (200 domains per run) was available.", "WORKED (test only)", "Test value only, not used in scoring."],
  [6, "Semrush", "Toolzbuy shared access, Servers 1 and 2", "22-Dec-2026", "Both servers showed Semrush's 'Register to get 10 free requests' popup: the shared login was signed out.", "FAILED", "Nothing."],
  [7, "Majestic - Bulk Backlink Checker (paste)", "Toolzbuy shared access (maj.accesstool.in)", "22-Dec-2026", "Pasted 327 domains. Refused: 'Not enough analysis units' (costs 200 units per domain; shared account had about 12,200 left).", "FAILED", "Nothing."],
  [8, "Majestic - Bulk Backlink Checker (file upload)", "Toolzbuy shared access", "22-Dec-2026", "Uploaded the domain list (10 units per domain). Submitted twice; no report appeared on the Downloads page. The upload is likely blocked by the Toolzbuy proxy.", "FAILED", "Nothing."],
  [9, "Majestic - Site Explorer (one domain at a time)", "Toolzbuy shared access", "22 and 24-Dec-2026", "Read each domain's summary page, in two runs. The first run (22-Dec) stopped after 169 domains with 'Fair Usage Limit Reached'; the second run (24-Dec) continued with the rest at a slower pace. On 28-Dec the Toolzbuy plan had expired, so the 112 sites added that day (mostly press release sites) were judged on Tranco rank. Total read: " + nMet + " of " + nTot + " shortlisted domains.", nMet >= nTot ? "WORKED" : "PARTLY WORKED", "For " + nMet + " domains: Trust Flow, Citation Flow, TF/CF ratio, Referring Domains, Majestic Topic, Last crawled date (Recency)."],
  [10, "SE Ranking", "Toolzbuy shared access", "22-Dec-2026", "Toolzbuy showed 'Warning: Fake Reseller Detected' instead of opening the tool.", "FAILED", "Nothing."],
  [11, "Ahrefs", "-", "-", "Not included in the Toolzbuy Advance Plan.", "NOT AVAILABLE", "Nothing."],
  [12, "Tranco list (tranco-list.eu)", "Free public API, no login", "22-Dec-2026", "Looked up every shortlisted domain. " + nTr + " have a Tranco rank (" + Object.values(T).filter((x) => x && x.rank && x.rank <= 1000000).length + " within the top 1 million); " + nTrNot + " are not in Tranco's list.", "WORKED", "Tranco Rank and 30-day Traffic Trend for every shortlisted domain. Used to judge the domains Majestic could not check."],
  [13, "Website visits (automated)", "Direct visit from this computer: submission page, homepage, contact and pricing pages", "22, 24 and 28-Dec-2026", "Visited " + nVis + " shortlisted submission pages (plus homepage, contact and pricing pages). Pricing is detected from page wording and prices shown, so 'Paid' may really be 'Freemium' (spot-check: slides.com has a free plan). " + nLive + " live, " + nBlock + " blocked automated visits, " + nDead + " not reachable.", "WORKED", "Pricing (Free / Paid / Freemium), prices seen, contact emails or contact-page links, live status and page title (in Notes)."],
  [14, "Known platform terms", "General knowledge of big platforms' standard terms", "22-Dec-2026", "Used for big, well-known platforms (LinkedIn, Facebook, YouTube, Yelp, IndiaMART, TradeIndia and similar) because their pages block automated visits or show ad prices that are not listing prices.", "FILLED - VERIFY", "Pricing and Price Details marked '(known platform terms - verify)'."],
...(DOC ? [[15, "Word document: TRITORC Free Industrial Backlink Opportunities", "File supplied by the marketing team (Downloads folder)", "22-Dec-2026", "Read by a separate AI subagent: all tables, hyperlinks, section, market, recommended action, target pages and priority. " + DS.total + " routes extracted.", "WORKED", "New tab 'Industrial Routes (doc)': " + DS.total + " routes, " + DS.high + " High priority, " + DS.existing + " existing TRITORC listings to update, " + DS.overlap + " already in the repo list."], [16, "Tranco + website visit for the document's routes", "Same method as rows 12-13", "22-Dec-2026", "Ranked " + DS.ranked + " of " + DS.total + "; " + DS.live + " live, " + DS.blocked + " blocked automated visits.", "WORKED", "Tranco Rank, Traffic Trend, Site Check, Contact and Pricing Note columns on the doc tab."]] : []),
  [DOC ? 17 : 15, "Real browser visits (Claude in Chrome)", "The user's own Chrome browser", "22-Dec-2026", "Opened the 53 sites that blocked automated visits (rows 13 and 16), waited for security checks to clear, and read each page. 39 opened, 12 blocked even in a real browser (Cloudflare / regional blocks: Yellow Pages, Superpages, Angi, 10times, Visual.ly, EnrollBusiness, BiggerPockets, Business.com, JobsDB, Yachting Pages, aiHitData), 2 confirmed dead (OilRegistry 'Site Unavailable'; Stack Overflow Jobs shut down).", "WORKED", "Contact emails and contact pages, pricing / advertise pages, free wording and live status for those sites (Notes start with 'Opened in Chrome' or 'Blocked even in a real browser'). On 24-Dec-2026 every site that newly qualified on Majestic data was also checked for what it shows today; sites that were hijacked, closed or repurposed are marked 'Not available' with the reason."],
  [DOC ? 18 : 16, "Anything still blank", "-", "-", "Pricing 'To check' or empty Contact means the site gave no clear answer.", "MANUAL", "Team to check by hand."],
];
TL.forEach((r) => tl.addRow(r));
tl.eachRow((row, i) => {
  row.eachCell({ includeEmpty: true }, (c, col) => {
    c.font = i === 1 ? { ...FONT, bold: true, color: { argb: "FFFFFFFF" } } : { ...FONT };
    if (i === 1) c.fill = HEAD_FILL;
    c.border = BORDER;
    c.alignment = { wrapText: true, vertical: "top" };
  });
  if (i > 1) {
    const o = String(row.getCell(6).value);
    const col = /^WORKED$/.test(o) ? "FFC6F6D5" : /PARTLY|test/.test(o) ? "FFFEF3C7" : /FAILED/.test(o) ? "FFFECACA" : "FFE5E7EB";
    row.getCell(6).fill = { type: "pattern", pattern: "solid", fgColor: { argb: col } };
    row.getCell(6).font = { ...FONT, bold: true };
  }
});
tl.addRow([]);
tl.addRow(["", "Note", "Toolzbuy is a group-buy service: tools are shared logins, so they can sign out or hit limits at any time. The Toolzbuy Advance Plan expired on 24-Dec-2026."]).eachCell((c) => { c.font = { ...FONT, italic: true }; c.alignment = { wrapText: true }; });
tl.views = [{ state: "frozen", ySplit: 1 }];

// ---- Column Guide ----
const cg = wb.addWorksheet("Column Guide", { properties: { tabColor: { argb: "FF0891B2" } } });
cg.columns = [{ width: 32 }, { width: 22 }, { width: 55 }, { width: 40 }];
const CG = [
  ["Column (on each category tab)", "Source", "What it means", "Good value / how to use it"],
  ["Website URL", "Backlink Repository", "The page where you submit or list Tritorc. Click to open.", "-"],
  ["Domain", "Worked out from the URL", "The site's domain name.", "-"],
  ["Domain Authority (DA, repo)", "Backlink Repository (Moz DA)", "How strong the whole site is, 0-100.", "30+ to qualify, 40+ is strong."],
  ["Trust Flow (Majestic)", "Majestic", "How close the site is to trusted websites, 0-100. Used instead of Page Authority.", "15+ to qualify."],
  ["Citation Flow (Majestic)", "Majestic", "How many links point to the site, 0-100 (volume, not quality).", "Compare with Trust Flow."],
  ["TF/CF Ratio (spam check)", "Formula: Trust Flow / Citation Flow", "Quality of the site's links versus their quantity. Used instead of Moz Spam Score.", "0.5+ is fine. Below 0.5 = spam risk, rejected."],
  ["Referring Domains", "Majestic", "Number of different websites linking to this site.", "Higher is better."],
  ["Tranco Rank", "Tranco (free)", "The site's position among the world's top 1 million sites. Lower number = more traffic. 'Not ranked' = not in Tranco's list.", "Top 200,000 to qualify when Majestic data is missing."],
  ["Traffic Trend (30 days)", "Tranco", "Rank today vs 30 days ago.", "Rising or Stable is good. Falling is a warning sign."],
  ["Majestic Topic", "Majestic", "Main subject of the sites that link to this one.", "Business, Industry or Science topics fit Tritorc best."],
  ["Relevance to Tritorc (0-3)", "Automatic guess from the domain, editable", "3 industrial/B2B trade, 2 business/PR, 1 general, 0 consumer.", "2+ to qualify. Correct it if wrong."],
  ["Relevance Reason", "Automatic", "Why the relevance score was given.", "-"],
  ["Pricing (Free / Paid)", "Website visit, or known platform terms (verify); 'To check' = unclear", "Whether a listing or post costs money.", "Free first."],
  ["Price Details (if paid)", "Website visit (prices seen + pricing page), or known platform terms", "Price, currency, do-follow or no-follow, permanent or time-limited.", "Up to about USD 300 for DA 30-50, USD 500 for DA 50+."],
  ["Recency (last crawled)", "Majestic, editable", "Last date Majestic crawled the site; shows it is alive.", "Recent date is good. Tie-breaker only."],
  ["Contact Details", "Website visit: emails found and contact-page link", "Email or contact form for the site.", "-"],
  ["Country (from domain)", "Automatic guess from the domain ending, editable", "Likely audience country.", "India, Middle East, US, UK/EU, SE Asia preferred."],
  ["Backlink Category", "Backlink Repository", "Type of backlink (one tab per category).", "-"],
  ["Category Fit", "Our rule", "How useful this backlink type is for an industrial B2B company.", "High > Medium > Low > Reject."],
  ["Qualification Status", "Formula", "Final verdict, recalculated automatically.", "Work Tier A first, then Tier B. Reasons are shown for rejects."],
  ["Notes", "Website visit, then the team", "Live status, visit date, guest-post page found, page title. Add your own notes after it.", "'Not reachable' = probably dead; skip."],
  ["", "", "", ""],
  ["HOW TO USE THIS WORKBOOK", "", "", ""],
  ["Industrial Routes (doc) tab", "", "99 industry-specific routes from the marketing team's Word document. Action Status: 'Update existing listing' (Thomasnet, Enggpro), 'Do first' (High), 'Do next' (Medium), 'Later'. Use Owner, Submitted On and Live Link URL to track progress.", ""],
  ["Step 1", "", "Open 'Shortlist (scored)'. It lists every checked site, best first. Green = Tier A, blue = Tier B.", ""],
  ["Step 2", "", "Click a site's URL, check it really suits Tritorc, and fix Relevance on its category tab if needed.", ""],
  ["Step 3", "", "On the category tab, fill the yellow columns: Pricing, Price Details, Contact Details, Notes.", ""],
  ["Step 4", "", "Submit or pitch Tier A sites first, then Tier B. Record what was done in Notes.", ""],
  ["Step 5", "", "'Summary' shows live counts per category. 'Tools Log' explains where every number came from.", ""],
  ["Colours", "", "Dark headers = from the repository. Blue headers = from Majestic or Tranco. Yellow headers and cells = fill in by hand.", ""],
];
CG.forEach((r) => cg.addRow(r));
cg.eachRow((row, i) => {
  row.eachCell({ includeEmpty: true }, (c) => { c.font = i === 1 ? { ...FONT, bold: true, color: { argb: "FFFFFFFF" } } : { ...FONT }; if (i === 1) c.fill = HEAD_FILL; c.alignment = { wrapText: true, vertical: "top" }; if (i <= 22) c.border = BORDER; });
  if (i > 1) row.getCell(1).font = { ...FONT, bold: true };
  if (row.getCell(1).value === "HOW TO USE THIS WORKBOOK") row.getCell(1).font = { ...FONT, bold: true, size: 12, color: { argb: "FFD42426" } };
});
cg.views = [{ state: "frozen", ySplit: 1 }];

const sum = wb.addWorksheet("Summary", { properties: { tabColor: { argb: "FF2563EB" } } });
const short = wb.addWorksheet("Shortlist (scored)", { properties: { tabColor: { argb: "FF059669" } } });
if (DOC) require(__dirname + "/docsheet.js")(wb, DOC, { FONT, HEAD_FILL, TOOL_FILL, INPUT_FILL, BORDER, hrefOf, chromeInfo });

const shortlist = [];
const cats = ORDER.filter((c) => byCat[c]).concat(Object.keys(byCat).filter((c) => !ORDER.includes(c)));
const sheetNames = {};
const pre = {};

for (const cat of cats) {
  const fit = FIT[cat] || "Medium";
  const name = cat.slice(0, 31);
  sheetNames[cat] = name;
  pre[cat] = [];
  const ws = wb.addWorksheet(name, {
    views: [{ state: "frozen", xSplit: 3, ySplit: 1 }],
    properties: { tabColor: { argb: { High: "FF059669", Medium: "FFD97706", Low: "FF94A3B8", Reject: "FFDC2626" }[fit] } },
  });
  ws.columns = COLS.map((c) => ({ width: c.w }));
  const head = ws.addRow(COLS.map((c) => c.h));
  head.height = 42;
  head.eachCell((c, i) => {
    const col = COLS[i - 1];
    c.font = { ...FONT, bold: true, color: { argb: col.input ? "FF111111" : "FFFFFFFF" } };
    c.fill = col.input ? { type: "pattern", pattern: "solid", fgColor: { argb: "FFFDE68A" } } : col.tool ? TOOL_FILL : HEAD_FILL;
    c.alignment = { wrapText: true, vertical: "middle" };
    c.border = BORDER;
  });

  const rows = byCat[cat].slice().sort((a, b) => (b.da ?? -1) - (a.da ?? -1));
  rows.forEach((r, i) => {
    const n = i + 2;
    const d = domainOf(r.url);
    const [rel, why] = relevance(cat, r.url);
    const m = metricsFor(d);
    const tf = m && m.tf != null ? m.tf : null;
    const cf = m && m.cf != null ? m.cf : null;
    const t = T[d];
    const tr = t ? (t.rank != null ? t.rank : t.error ? null : "Not ranked") : null;
    const si = siteInfo(r.url, d);
    const st = status(r.da, tf, cf, rel, fit, tr, si.note);

    pre[cat].push(st);
    const row = ws.addRow([
      i + 1,
      { text: r.url, hyperlink: hrefOf(r.url) },
      d,
      r.da,
      tf, cf,
      { formula: `IF(AND(ISNUMBER(E${n}),ISNUMBER(F${n}),F${n}>0),ROUND(E${n}/F${n},2),"")`, result: tf != null && cf ? Math.round((tf / cf) * 100) / 100 : "" },
      m && m.rd != null ? m.rd : null,
      tr,
      t && t.trend ? t.trend : null,
      m && m.topic ? m.topic : null,
      rel, why,
      si.pricing || "To check", si.details,
      m && m.lastCrawl ? m.lastCrawl.slice(0, 10) : null,
      si.contact,
      country(d),
      cat, fit,
      {
        formula:
          `IF($T${n}="Reject","Reject - category",IF($L${n}<2,"Reject - not relevant",` +
          `IF(AND(ISNUMBER($D${n}),$D${n}<30),"Reject - DA below 30",` +
          `IF(AND(ISNUMBER($G${n}),$G${n}<0.5),"Reject - spam risk (TF/CF below 0.5)",` +
          `IF(AND(ISNUMBER($E${n}),$E${n}<15),"Reject - Trust Flow below 15",` +
          `IF(AND(ISNUMBER($D${n}),NOT(ISNUMBER($E${n})),$I${n}="Not ranked"),"Reject - low traffic (not ranked)",` +
          `IF(AND(ISNUMBER($D${n}),NOT(ISNUMBER($E${n})),ISNUMBER($I${n}),$I${n}>200000),"Reject - low traffic (rank below 200k)",` +
          `IF(OR(LEFT($V${n},9)="Site down",LEFT($V${n},13)="Not available"),"Check - page or site down",` +
          `IF(AND($T${n}="Low",$L${n}<3),"Low priority",` +
          `IF(NOT(ISNUMBER($D${n})),IF(OR(ISNUMBER($E${n}),AND(ISNUMBER($I${n}),$I${n}<=200000)),"Tier B","Check DA"),` +
          `IF(OR(AND($D${n}>=40,$T${n}="High"),$L${n}>=3),"Tier A","Tier B")&` +
          `IF(OR(ISNUMBER($E${n}),ISNUMBER($I${n}),$I${n}="Not ranked"),""," - verify TF")))))))))))`,
        result: st,
      },
      si.note,
    ]);
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.font = col === 2 ? { ...FONT, color: { argb: "FF1D4ED8" }, underline: true } : { ...FONT };
      c.border = BORDER;
      if (COLS[col - 1].input) c.fill = INPUT_FILL;
    });
    row.getCell(7).numFmt = "0.00";
    row.getCell(8).numFmt = "#,##0";
    row.getCell(9).numFmt = "#,##0";
    if (m || t) shortlist.push({ cat, url: r.url, d, da: r.da, tf, cf, rd: m && m.rd, topic: m && m.topic, tr, trend: t && t.trend, rel, why, fit, st, ctry: country(d), crawl: m && m.lastCrawl, si });
  });

  const last = rows.length + 1;
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: last, column: COLS.length } };
  ws.dataValidations.add(`N2:N${last}`, { type: "list", allowBlank: true, formulae: ['"Free,Paid,Freemium,To check"'] });
  ws.dataValidations.add(`L2:L${last}`, { type: "whole", operator: "between", allowBlank: false, formulae: [0, 3], showErrorMessage: true, error: "Enter 0, 1, 2 or 3" });
  ws.dataValidations.add(`E2:F${last}`, { type: "whole", operator: "between", allowBlank: true, formulae: [0, 100], showErrorMessage: true, error: "Enter a number from 0 to 100" });
  ws.addConditionalFormatting({ ref: `${STATUS_COL}2:${STATUS_COL}${last}`, rules: [
    { type: "containsText", operator: "containsText", text: "Tier A", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFC6F6D5" } }, font: { bold: true, color: { argb: "FF065F46" } } } },
    { type: "containsText", operator: "containsText", text: "Tier B", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFDBEAFE" } }, font: { color: { argb: "FF1E40AF" } } } },
    { type: "containsText", operator: "containsText", text: "Reject", style: { font: { color: { argb: "FFB91C1C" } } } },
    { type: "containsText", operator: "containsText", text: "Check DA", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFEF3C7" } } } },
  ] });
}

// ---- Summary ----
sum.columns = [{ width: 26 }, { width: 11 }, { width: 10 }, { width: 9 }, { width: 9 }, { width: 10 }, { width: 11 }, { width: 10 }, { width: 12 }, { width: 58 }];
const sh = sum.addRow(["Backlink Category", "Category Fit", "Total sites", "Tier A", "Tier B", "Check DA", "Low priority", "Rejected", "Page / site down", "Why this fit"]);
sh.eachCell((c) => { c.font = { ...FONT, bold: true, color: { argb: "FFFFFFFF" } }; c.fill = HEAD_FILL; c.border = BORDER; c.alignment = { wrapText: true, vertical: "middle" }; });
sh.height = 30;
cats.forEach((cat) => {
  const s = `'${sheetNames[cat].replace(/'/g, "''")}'`;
  const fit = FIT[cat] || "Medium";
  const cnt = (p) => pre[cat].filter((x) => x.startsWith(p)).length;
  const row = sum.addRow([
    { text: cat, hyperlink: `#${s}!A1` }, fit,
    { formula: `COUNTA(${s}!B:B)-1`, result: byCat[cat].length },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Tier A*")`, result: cnt("Tier A") },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Tier B*")`, result: cnt("Tier B") },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Check DA")`, result: cnt("Check DA") },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Low priority")`, result: cnt("Low priority") },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Reject*")`, result: cnt("Reject") },
    { formula: `COUNTIF(${s}!${STATUS_COL}:${STATUS_COL},"Check - page or site down")`, result: cnt("Check - page") },
    WHY_FIT[fit],
  ]);
  row.eachCell((c, col) => { c.font = col === 1 ? { ...FONT, color: { argb: "FF1D4ED8" }, underline: true } : { ...FONT }; c.border = BORDER; });
});
const lastS = cats.length + 1;
const tot = sum.addRow(["Total", "", ...["C", "D", "E", "F", "G", "H", "I"].map((L) => ({ formula: `SUM(${L}2:${L}${lastS})` })), ""]);
tot.eachCell((c) => { c.font = { ...FONT, bold: true }; c.border = BORDER; });
sum.addRow([]);
sum.addRow(["Counts are live. Click a category name to open its tab."]).getCell(1).font = { ...FONT, italic: true };
sum.views = [{ state: "frozen", ySplit: 1 }];

// ---- Shortlist ----
const SC = ["#", "Final Status", "Backlink Category", "Website URL", "Domain", "DA", "Trust Flow", "Citation Flow", "TF/CF", "Referring Domains", "Tranco Rank", "Trend (30d)", "Majestic Topic", "Relevance", "Country", "Last Crawled", "Pricing", "Price Details", "Contact", "Site Check"];
short.columns = [6, 30, 20, 44, 26, 7, 9, 9, 8, 11, 11, 10, 30, 9, 22, 12, 11, 40, 44, 50].map((w) => ({ width: w }));
const shh = short.addRow(SC);
shh.height = 30;
shh.eachCell((c) => { c.font = { ...FONT, bold: true, color: { argb: "FFFFFFFF" } }; c.fill = HEAD_FILL; c.border = BORDER; c.alignment = { wrapText: true, vertical: "middle" }; });
const rank = (s) => (s.startsWith("Tier A") ? 0 : s.startsWith("Tier B") ? 1 : 2);
shortlist.sort((a, b) => rank(a.st) - rank(b.st) || (b.tf ?? -1) - (a.tf ?? -1) || (typeof a.tr === "number" ? a.tr : 9e9) - (typeof b.tr === "number" ? b.tr : 9e9));
shortlist.forEach((s, i) => {
  const r = short.addRow([i + 1, s.st, s.cat, { text: s.url, hyperlink: hrefOf(s.url) }, s.d, s.da, s.tf, s.cf,
    s.tf != null && s.cf ? Math.round((s.tf / s.cf) * 100) / 100 : null, s.rd, s.tr, s.trend, s.topic, s.rel, s.ctry, s.crawl ? s.crawl.slice(0, 10) : null, s.si.pricing || "To check", s.si.details, s.si.contact, s.si.note]);
  r.eachCell((c, col) => { c.font = col === 4 ? { ...FONT, color: { argb: "FF1D4ED8" }, underline: true } : { ...FONT }; c.border = BORDER; });
  r.getCell(10).numFmt = "#,##0";
  r.getCell(11).numFmt = "#,##0";
  const fill = rank(s.st) === 0 ? "FFC6F6D5" : rank(s.st) === 1 ? "FFDBEAFE" : null;
  if (fill) r.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
});
short.autoFilter = { from: { row: 1, column: 1 }, to: { row: shortlist.length + 1, column: SC.length } };
short.views = [{ state: "frozen", ySplit: 1 }];
short.addRow([]);
short.addRow(["", "All rows that were checked in Majestic, best first. Snapshot; the category tabs hold the live status."]).getCell(2).font = { ...FONT, italic: true };

wb.xlsx.writeFile(OUT).then(() => {
  const c = (p) => shortlist.filter((s) => s.st.startsWith(p)).length;
  console.log(JSON.stringify({ rows: lines.length, checked: shortlist.length, tierA: c("Tier A"), tierB: c("Tier B"), rejected: c("Reject"), withMetrics: nMet }));
});
