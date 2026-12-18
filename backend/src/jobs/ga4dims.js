// GA4 traffic broken down per day (device, geography, landing page, hour of day, first touch vs session touch).
// Feeds the report tabs of the Medium-wise report. One document per site, day and breakdown in "ga4_dim_daily":
//   { siteId, date, kind, rows: [[...dimension values, sessions, engagedSessions, engagementSeconds, keyEvents], ...] }
// Paid / Organic comes from the session default channel group; the team is worked out from the visitor's country (GA4 knows nothing about teams).
import { cfg, ymd, addDays, dayDate, log } from '../config.js';
import { gpost } from './google.js';

const dk = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
const m = (names) => names.map((name) => ({ name }));
const DAYS = Math.max(30, Math.min(800, Number(process.env.GA4_DIM_DAYS || 400)));

const TEAMS = {
  Domestic: ['India'],
  UAE: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Oman', 'Kuwait', 'Bahrain'],
  USA: ['United States', 'Canada'],
  Europe: ['United Kingdom', 'Germany', 'France', 'Italy', 'Spain', 'Portugal', 'Netherlands', 'Belgium', 'Luxembourg', 'Ireland', 'Switzerland', 'Austria', 'Denmark', 'Sweden', 'Norway', 'Finland', 'Iceland', 'Poland', 'Czechia', 'Slovakia', 'Hungary', 'Romania', 'Bulgaria', 'Greece', 'Croatia', 'Slovenia', 'Serbia', 'Lithuania', 'Latvia', 'Estonia', 'Malta', 'Cyprus', 'Ukraine', 'Türkiye', 'Turkey'],
  LATAM: ['Mexico', 'Brazil', 'Argentina', 'Chile', 'Colombia', 'Peru', 'Venezuela', 'Ecuador', 'Uruguay', 'Paraguay', 'Bolivia', 'Costa Rica', 'Panama', 'Guatemala', 'Dominican Republic', 'Cuba', 'Honduras', 'El Salvador', 'Nicaragua', 'Trinidad & Tobago', 'Jamaica'],
  APAC: ['Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Vietnam', 'Philippines', 'Australia', 'New Zealand', 'Japan', 'South Korea', 'China', 'Hong Kong', 'Taiwan', 'Bangladesh', 'Sri Lanka', 'Nepal', 'Pakistan', 'Myanmar (Burma)', 'Cambodia', 'Brunei']
};
const TEAM_OF = new Map(Object.entries(TEAMS).flatMap(([t, cs]) => cs.map((c) => [c, t])));
export const teamOfCountry = (c) => TEAM_OF.get(c) || 'Other countries';
const typeOf = (g) => (/^paid/i.test(g) ? 'Paid' : 'Organic');
const HB = ['00–06', '06–09', '09–12', '12–15', '15–18', '18–24'];
const hourBlock = (h) => { h = +h; return HB[h < 6 ? 0 : h < 9 ? 1 : h < 12 ? 2 : h < 15 ? 3 : h < 18 ? 4 : 5]; };

// every row of a report, following GA4's paging
async function rows(url, body) {
  const out = [];
  for (let offset = 0; offset < 2_000_000; offset += 100000) {
    const d = await gpost(url, { limit: 100000, offset, ...body });
    out.push(...(d.rows || [])); if (!d.rows || d.rows.length < 100000) break;
  }
  return out;
}

export async function runGa4Dims(db, days = DAYS) {
  if (!cfg.ga4Property) throw new Error('GA4_PROPERTY_ID is not set in .env');
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${cfg.ga4Property}:runReport`;
  const siteId = cfg.siteId, dr = [{ startDate: `${days}daysAgo`, endDate: 'yesterday' }];
  const metrics = m(['sessions', 'engagedSessions', 'userEngagementDuration', 'keyEvents']);
  // kind -> [dimensions after "date", how one GA4 row becomes the stored key, optional cap per day]
  const KINDS = {
    device: [['deviceCategory', 'country', 'sessionDefaultChannelGroup'], (v) => [typeOf(v[2]), teamOfCountry(v[1]), v[0]]],
    geo: [['country', 'region', 'sessionDefaultChannelGroup'], (v) => [typeOf(v[2]), teamOfCountry(v[0]), v[0], v[1]]],
    landing: [['landingPage', 'sessionSourceMedium', 'sessionDefaultChannelGroup'], (v) => [typeOf(v[2]), v[0], v[1]], 250],
    hour: [['hour', 'country', 'sessionDefaultChannelGroup'], (v) => [typeOf(v[2]), teamOfCountry(v[1]), hourBlock(v[0])]],
    attrib: [['firstUserSource', 'firstUserMedium', 'firstUserCampaignName', 'sessionSource', 'sessionMedium', 'sessionCampaignName'], (v) => v, 300]
  };
  let docs = 0;
  for (const [kind, [dims, keyOf, cap]] of Object.entries(KINDS)) {
    try {
      const byDay = new Map();                                   // date -> Map(key -> [sessions, engaged, seconds, keyEvents])
      for (const r of await rows(url, { dateRanges: dr, dimensions: m(['date', ...dims]), metrics })) {
        const v = r.dimensionValues.map((x) => x.value), date = dk(v[0]), key = JSON.stringify(keyOf(v.slice(1)).map((x) => (x === '(not set)' ? '' : x)));
        const day = byDay.get(date) || byDay.set(date, new Map()).get(date);
        const t = day.get(key) || day.set(key, [0, 0, 0, 0]).get(key);
        r.metricValues.forEach((x, i) => (t[i] += +x.value));
      }
      const ops = [];
      for (const [date, day] of byDay) {
        let list = [...day].map(([k, t]) => [...JSON.parse(k), ...t.map((x) => Math.round(x))]);
        if (cap && list.length > cap) list = list.sort((a, b) => b[b.length - 4] - a[a.length - 4]).slice(0, cap);
        ops.push({ updateOne: { filter: { siteId, date: dayDate(date), kind }, update: { $set: { rows: list } }, upsert: true } });
      }
      if (ops.length) await db.collection('ga4_dim_daily').bulkWrite(ops, { ordered: false });
      docs += ops.length;
    } catch (e) { log(`ga4dims: "${kind}" skipped: ${e.message}`); }
  }
  await db.collection('ga4_dim_daily').createIndex({ siteId: 1, kind: 1, date: 1 }, { unique: true }).catch(() => {});
  if (days >= DAYS) await db.collection('ga4_dim_daily').deleteMany({ siteId, date: { $lt: dayDate(ymd(addDays(new Date(), -(DAYS + 5)))) } });
  return `${docs} day-breakdowns over ${days} days`;
}
