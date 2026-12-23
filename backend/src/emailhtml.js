// The look of the emailed SEO report: plain data (from reportData in emailreport.js) in, HTML and text out.
// Desktop Outlook draws mail with Word, so the layout is tables with inline styles and bgcolor only: no flex, no images, no scripts.
export const E = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const n0 = (v) => Math.round(v).toLocaleString('en-IN'), n1 = (v) => (Math.round(v * 10) / 10).toLocaleString('en-IN');
const FONT = 'font-family:Arial,Helvetica,sans-serif;', INK = '#111827', MUTE = '#6b7280', LINE = '#e5e7eb', RED = '#c8202f', GOOD = '#15803d', BAD = '#b91c1c', WARN = '#92400e', BAR = '#2563eb';
const T = (inner, extra = '') => '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;' + extra + '">' + inner + '</table>';
const colour = (x) => (!x || x.good == null ? MUTE : x.good ? GOOD : BAD);

const section = (title, sub, inner) => (inner ? '<tr><td style="padding:26px 28px 0;' + FONT + '"><div style="font-size:16px;font-weight:bold;color:' + INK + '">' + E(title) + '</div>' + (sub ? '<div style="font-size:12px;color:' + MUTE + ';padding-top:3px">' + E(sub) + '</div>' : '') + '<div style="font-size:8px;line-height:8px">&nbsp;</div>' + inner + '</td></tr>' : '');
// rows: arrays of cells; a cell is text, or { html } for ready-made HTML
function grid(head, rows) {
  if (!rows.length) return '';
  const cell = (v, i, h) => '<td align="' + (i ? 'right' : 'left') + '" style="padding:' + (h ? '6px' : '8px') + ' 6px;border-bottom:1px solid ' + LINE + ';' + FONT + 'font-size:' + (h ? '11px;color:' + MUTE : '13px;color:' + INK) + ';' + (i ? 'white-space:nowrap;' : 'word-break:break-word;') + '">' + (v && v.html != null ? v.html : E(v)) + '</td>';
  return T((head ? '<tr>' + head.map((x, i) => cell(x, i, true)).join('') + '</tr>' : '') + rows.map((r) => '<tr>' + r.map((v, i) => cell(v, i)).join('') + '</tr>').join(''));
}
const chg = (x) => ({ html: '<span style="color:' + colour(x) + '">' + E(x ? x.text : '-') + '</span>' });
const bar = (pct, colourOf = BAR) => { const w = Math.max(1, Math.min(100, Math.round(pct))); return T('<tr><td width="' + w + '%" bgcolor="' + colourOf + '" style="font-size:9px;line-height:9px">&nbsp;</td>' + (w < 100 ? '<td width="' + (100 - w) + '%" bgcolor="#eef2f7" style="font-size:9px;line-height:9px">&nbsp;</td>' : '') + '</tr>'); };
const bars = (rows) => (rows.length ? T(rows.map((r) => '<tr><td width="34%" style="padding:6px;' + FONT + 'font-size:13px;color:' + INK + '">' + E(r.label) + '</td><td width="44%" style="padding:6px">' + bar(r.pct) + '</td><td width="22%" align="right" style="padding:6px;white-space:nowrap;' + FONT + 'font-size:13px;color:' + INK + '">' + E(r.text) + '</td></tr>').join('')) : '');
const bullets = (rows) => (rows.length ? T(rows.map((t) => '<tr><td width="16" valign="top" style="padding:4px 0;' + FONT + 'font-size:13px;color:' + RED + '">&#9632;</td><td style="padding:4px 0 4px 4px;' + FONT + 'font-size:13px;line-height:19px;color:' + INK + '">' + (t && t.html != null ? t.html : E(t)) + '</td></tr>').join('')) : '');
const small = (t, c = MUTE) => '<div style="padding-top:8px;' + FONT + 'font-size:12px;line-height:17px;color:' + c + '">' + E(t) + '</div>';

function tiles(list) {
  if (!list.length) return '';
  const w = Math.floor(100 / Math.min(list.length, 4));
  return '<tr><td style="padding:18px 22px 0">' + T('<tr>' + list.map((k) => '<td width="' + w + '%" valign="top" style="padding:0 6px">' + T('<tr><td bgcolor="#f8fafc" style="border:1px solid ' + LINE + ';padding:12px;' + FONT + '"><div style="font-size:11px;line-height:14px;color:' + MUTE + '">' + E(k.short || k.label) + '</div><div style="font-size:21px;line-height:30px;font-weight:bold;color:' + INK + '">' + E(k.value) + '</div><div style="font-size:12px;color:' + colour(k.change) + '">' + E(k.change ? k.change.text : 'no comparison') + '</div></td></tr>') + '</td>').join('') + '</tr>') + '</td></tr>';
}

export function reportHtml(d, dashboardUrl) {
  const max = Math.max(1, ...d.weeks.map((w) => w.perDay)), total = d.channels.reduce((n, c) => n + c.sessions, 0) || 1;
  const cl = d.clarity, clRows = cl ? [['Rage clicks (repeated angry clicking)', cl.rage], ['Dead clicks (nothing happened)', cl.dead], ['Quick-backs (left almost at once)', cl.quick]].filter((x) => x[1] != null) : [];
  const card = [
    '<tr><td bgcolor="' + RED + '" style="padding:22px 28px;' + FONT + '"><div style="font-size:12px;letter-spacing:2px;font-weight:bold;color:#ffffff">TRITORC</div><div style="font-size:22px;line-height:30px;font-weight:bold;color:#ffffff">Website SEO report</div><div style="font-size:13px;color:#ffe4e6">' + E(d.period.label) + ' &middot; compared with ' + E(d.period.versus) + '</div></td></tr>',
    section('Summary', '', bullets(d.summary)),
    tiles(d.kpis.filter((k) => k.short)),
    d.notes.length ? '<tr><td style="padding:8px 28px 0">' + d.notes.map((t) => small(t, WARN)).join('') + '</td></tr>' : '',
    section('Visits week by week', 'Average visits per day in each week', bars(d.weeks.map((w) => ({ label: w.label, pct: (w.perDay / max) * 100, text: n0(w.perDay) + ' a day' })))),
    section('All key numbers', '', d.kpis.length ? grid(['', 'This period', 'Before', 'Change'], d.kpis.map((k) => [k.label, { html: '<b>' + E(k.value) + '</b>' }, k.before, chg(k.change)])) : small('No traffic or search data was recorded for this period.')),
    section('Where visits came from', '', bars(d.channels.map((c) => ({ label: c.channel, pct: (c.sessions / total) * 100, text: n0(c.sessions) + ' (' + Math.round((c.sessions / total) * 100) + '%)' })))
      + (d.audience.length ? d.audience.map((t) => small(t)).join('') : '')),
    section('Top search terms on Google', 'Without the TRITORC name, latest 28 days', grid(['Search term', 'Clicks', 'Shown', 'Position'], d.queries.map((x) => [x.query, n0(x.clicks), n0(x.impressions), x.avg_position == null ? '-' : n1(x.avg_position)]))),
    section('Search terms close to page one', 'People see these but rarely click yet. Improving the page can win visits.', grid(['Search term', 'Shown', 'Position'], d.chances.map((x) => [{ html: E(x.query) + '<br><span style="font-size:11px;color:' + MUTE + '">' + E(x.top_page) + '</span>' }, n0(x.impressions), n1(x.avg_position)]))),
    section('Top pages from Google', 'Latest 28 days against the 28 days before', grid(['Page', 'Clicks', 'Change'], d.pages.map((x) => [x.path, n0(x.clicks), chg(x.change)]))),
    section('Pages that lost clicks', 'Latest 28 days against the 28 days before', grid(['Page', 'Before', 'Now', 'Change'], d.losers.map((x) => [x.path, n0(x.clicks_prev), n0(x.clicks), { html: '<span style="color:' + BAD + '">' + E('-' + n0(x.clicks_prev - x.clicks)) + '</span>' }]))),
    section('Paid advertising', 'As reported by each ad platform', grid(['Platform', 'Spend', 'Clicks', 'Cost per click', 'Conversions'], d.paid.map((x) => [x.name, x.spend, n0(x.clicks), x.cpc, n0(x.conversions)]))),
    section('How visitors behaved', cl ? 'Microsoft Clarity, last 3 days up to ' + cl.date + ', ' + n0(cl.sessions) + ' visits' : '', clRows.length ? grid(['', 'Share of visits'], clRows.map(([t, v]) => [t, n1(v) + '%'])) + (cl.worst ? small('Most dead clicks: ' + cl.worst.path + ' (' + n1(cl.worst.pct) + '% of its visits).') : '') : ''),
    section('Website health', 'Today', grid(null, d.health.map((x) => [x.label, { html: '<span style="color:' + ({ good: GOOD, bad: BAD, warn: WARN }[x.tone] || INK) + '">' + E(x.text) + '</span>' }])).replace(/white-space:nowrap;/g, '')),
    section('What to do next', '', bullets(d.actions.map((a) => ({ html: '<b>' + E(a.title) + '</b>' + (a.where ? '<br><span style="color:' + MUTE + '">' + E(a.where) + '</span>' : '') + (a.how ? '<br>' + E(a.how) : '') })))),
    '<tr><td style="padding:28px;' + FONT + '">' + '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="' + BAR + '" style="padding:12px 22px"><a href="' + E(dashboardUrl) + '" style="' + FONT + 'font-size:14px;font-weight:bold;color:#ffffff;text-decoration:none">Open the SEO dashboard</a></td></tr></table>'
      + small('Sent automatically from the TRITORC SEO dashboard. Position means the average place in Google results, so a lower number is better. To stop receiving this, ask a dashboard administrator to remove your address.') + '</td></tr>'];
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TRITORC website SEO report</title></head><body style="margin:0;padding:0;background:#eef1f5"><div style="display:none;max-height:0;overflow:hidden">' + E(d.summary.slice(0, 2).join(' ')) + '</div>'
    + T('<tr><td align="center" style="padding:20px 8px"><table role="presentation" width="660" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:660px;border-collapse:collapse;border:1px solid ' + LINE + '">' + card.join('') + '</table></td></tr>') + '</body></html>';
}

export const reportText = (d, url) => ['TRITORC website SEO report: ' + d.period.label, 'Compared with ' + d.period.versus, '', ...d.summary.map((x) => '- ' + x), '', ...d.kpis.map((k) => k.label + ': ' + k.value + (k.change ? ' (' + k.change.text + ')' : '')), '', ...d.notes,
  ...(d.actions.length ? ['', 'What to do next:', ...d.actions.map((a) => '- ' + a.title + (a.where ? ' (' + a.where + ')' : ''))] : []), '', 'Open the dashboard: ' + url].join('\n');
