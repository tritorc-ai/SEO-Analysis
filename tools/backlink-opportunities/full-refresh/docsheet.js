// Adds the "Industrial Routes (doc)" tab from docx_agent/doc_backlinks.json.
module.exports = function addDocSheet(wb, DOC, S) {
  const { FONT, HEAD_FILL, TOOL_FILL, INPUT_FILL, BORDER, hrefOf, chromeInfo } = S;
  const recs = DOC.records || [];
  const ws = wb.addWorksheet("Industrial Routes (doc)", {
    views: [{ state: "frozen", xSplit: 4, ySplit: 3 }],
    properties: { tabColor: { argb: "FFB45309" } },
  });
  const COLS = [
    ["#", 5], ["Section", 24], ["Route Type", 18], ["Website", 30], ["Domain", 24], ["Market", 16],
    ["Free Route / Recommended Action (from doc)", 60], ["Target Pages", 12], ["Doc Priority", 9],
    ["Existing TRITORC Listing?", 11], ["Tranco Rank", 11, "tool"], ["Traffic Trend (30d)", 10, "tool"],
    ["Site Check", 34, "tool"], ["Contact", 40, "tool"], ["Pricing Note (from site)", 26, "tool"],
    ["Also in Repo List?", 22], ["Action Status", 28], ["Owner", 14, "input"], ["Submitted On", 12, "input"],
    ["Live Link URL", 30, "input"], ["Notes", 30, "input"],
  ];
  ws.columns = COLS.map((c) => ({ width: c[1] }));
  ws.addRow([`${DOC.doc_title || "TRITORC Free Industrial Backlink Opportunities"} (${DOC.doc_date || ""}): ${recs.length} routes. Source: Word document supplied by the marketing team; enriched with Tranco and a website visit on ${new Date().toISOString().slice(0, 10)}.`]);
  ws.mergeCells(1, 1, 1, COLS.length);
  ws.getCell("A1").font = { ...FONT, bold: true, size: 11, color: { argb: "FFB45309" } };
  ws.addRow(["Priority in this tab comes from the document (sector relevance and practicality), not from DA. Yellow columns are for the team to track submissions."]);
  ws.mergeCells(2, 1, 2, COLS.length);
  ws.getCell("A2").font = { ...FONT, italic: true };
  const head = ws.addRow(COLS.map((c) => c[0]));
  head.height = 32;
  head.eachCell((c, i) => {
    const k = COLS[i - 1][2];
    c.font = { ...FONT, bold: true, color: { argb: k === "input" ? "FF111111" : "FFFFFFFF" } };
    c.fill = k === "input" ? { type: "pattern", pattern: "solid", fgColor: { argb: "FFFDE68A" } } : k === "tool" ? TOOL_FILL : HEAD_FILL;
    c.alignment = { wrapText: true, vertical: "middle" };
    c.border = BORDER;
  });
  const prioRank = { High: 0, Medium: 1, Low: 2 };
  const sorted = recs.slice().sort((a, b) => (prioRank[a.priority] ?? 3) - (prioRank[b.priority] ?? 3));
  sorted.forEach((r, i) => {
    const n = i + 4;
    const v = r.visit || {};
    const t = r.tranco || {};
    let check = !r.url ? "No URL in document"
      : v.live ? "Live" + (v.title ? " - " + String(v.title).slice(0, 60) : "")
      : v.blocked ? "Blocks automated visits (HTTP " + v.status + ")"
      : "Not reachable (" + (v.error || "HTTP " + v.status) + ")";
    let contact = [((v.emails || []).join(", ")) || null, v.contact_url || null].filter(Boolean).join(" | ") || null;
    let pnote = v.pricing_note || null;
    const ch = r.url && chromeInfo ? chromeInfo(r.url) : null;
    if (ch) { check = ch.note; if (ch.contact) contact = ch.contact; if (ch.fr) pnote = ch.fr + (ch.details ? " | " + ch.details : ""); else if (ch.details) pnote = ch.details; }
    const row = ws.addRow([
      i + 1, r.section || null, r.route_type || null,
      r.url ? { text: r.name || r.domain, hyperlink: hrefOf(r.url) } : r.name || null,
      r.domain || null, r.market || null, r.action || null, r.target_codes || null, r.priority || null,
      r.existing_tritorc_listing ? "Yes - update it" : "No",
      t.rank != null ? t.rank : r.domain ? "Not ranked" : null, t.trend || null,
      check, contact, pnote,
      r.already_in_repo_list ? "Yes: " + (r.repo_categories || []).join(", ") : "No",
      {
        formula: `IF(J${n}="Yes - update it","Update existing listing",IF(OR(ISNUMBER(SEARCH("Not reachable",M${n})),ISNUMBER(SEARCH("Not available",M${n}))),"Check - site not reachable",IF(I${n}="High","Do first",IF(I${n}="Medium","Do next","Later"))))`,
        result: r.existing_tritorc_listing ? "Update existing listing" : /^Not reachable|Not available/.test(check) ? "Check - site not reachable" : r.priority === "High" ? "Do first" : r.priority === "Medium" ? "Do next" : "Later",
      },
      null, null, null, null,
    ]);
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.font = col === 4 && r.url ? { ...FONT, color: { argb: "FF1D4ED8" }, underline: true } : { ...FONT };
      c.border = BORDER;
      c.alignment = { wrapText: col === 7 || col === 13 || col === 14, vertical: "top" };
      if (COLS[col - 1][2] === "input") c.fill = INPUT_FILL;
    });
    row.getCell(11).numFmt = "#,##0";
  });
  const last = sorted.length + 3;
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: COLS.length } };
  ws.addConditionalFormatting({ ref: `Q4:Q${last}`, rules: [
    { type: "containsText", operator: "containsText", text: "Do first", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFC6F6D5" } }, font: { bold: true, color: { argb: "FF065F46" } } } },
    { type: "containsText", operator: "containsText", text: "Update existing", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFE9D5FF" } }, font: { bold: true } } },
    { type: "containsText", operator: "containsText", text: "Do next", style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFDBEAFE" } } } },
    { type: "containsText", operator: "containsText", text: "not reachable", style: { font: { color: { argb: "FFB91C1C" } } } },
  ] });
  const legend = DOC.target_code_legend || {};
  if (Object.keys(legend).length) {
    ws.addRow([]);
    const lh = ws.addRow(["", "Target page codes (from the document)"]);
    lh.getCell(2).font = { ...FONT, bold: true };
    for (const [k, v] of Object.entries(legend)) ws.addRow(["", k, v]).eachCell((c) => (c.font = { ...FONT }));
  }
  const stats = {
    total: recs.length,
    high: recs.filter((r) => r.priority === "High").length,
    existing: recs.filter((r) => r.existing_tritorc_listing).length,
    live: recs.filter((r) => r.visit && r.visit.live).length,
    blocked: recs.filter((r) => r.visit && r.visit.blocked).length,
    ranked: recs.filter((r) => r.tranco && r.tranco.rank != null).length,
    overlap: recs.filter((r) => r.already_in_repo_list).length,
    last,
  };
  stats.unreachable = recs.filter((r) => r.url && r.visit && !r.visit.live && !r.visit.blocked).length;
  return stats;
};
