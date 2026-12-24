// When the automatic report goes out and which dates it covers. Pure functions, all times are India time (UTC+5:30, no daylight saving).
// The Content Engine has the same file as backend/schedule.js: keep the two alike.
const DAY = 864e5, HOUR = 36e5, IST = 330 * 60e3, PAD = (n) => String(n).padStart(2, '0');
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CATCH_UP = { daily: 12 * HOUR, weekly: 48 * HOUR, monthly: 72 * HOUR, once: 72 * HOUR };   // how late a missed send may still go out after an outage
export const RANGES = { 7: 'the last 7 days', week: 'last week (Monday to Sunday)', 30: 'the last 30 days', month: 'last month', custom: 'chosen dates' };
const bad = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
const iso = (ms) => new Date(ms).toISOString().slice(0, 10), at = (d) => Date.parse(d + 'T00:00:00Z');
export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(at(v)) && iso(at(v)) === v;
export const niceDate = (d) => { const x = new Date(at(d)); return x.getUTCDate() + ' ' + MON[x.getUTCMonth()] + ' ' + x.getUTCFullYear(); };
export const today = (now) => iso(+now + IST);
const clock = (t) => { const [h, m] = t.split(':').map(Number); return (h % 12 || 12) + (m ? ':' + PAD(m) : '') + (h < 12 ? ' am' : ' pm'); };
const utc = (day, time) => { const [h, m] = time.split(':').map(Number); return at(day) + (h * 60 + m) * 60e3 - IST; };

/** The dates a report covers, seen from `now`, and the equally long time before it. */
export function datesOf(range, now, from, to) {
  const t = today(now), back = (d, n) => iso(at(d) - n * DAY);
  if (range === 'month') { const [y, m] = t.split('-').map(Number), d = (k, x) => iso(Date.UTC(y, m - 1 + k, x)); return { from: d(-1, 1), to: d(0, 0), prevFrom: d(-2, 1), prevTo: d(-1, 0) }; }
  let a, b;
  if (range === 'custom') { a = from; b = to; }
  else if (range === 'week') { b = back(t, (new Date(at(t)).getUTCDay() + 6) % 7 + 1); a = back(b, 6); }
  else { b = back(t, 1); a = back(b, (range === '7' ? 7 : 30) - 1); }
  const days = Math.round((at(b) - at(a)) / DAY) + 1;
  return { from: a, to: b, prevFrom: back(a, days), prevTo: back(a, 1) };
}
/** Checks chosen dates. `last` is the last day that may be included. */
export function checkDates(from, to, last) {
  if (!isDate(from) || !isDate(to)) bad('Choose both a from date and a to date.');
  if (from > to) bad('The from date must be before the to date.');
  if (to > last) bad('The to date can be ' + niceDate(last) + ' at the latest.');
  if (at(to) - at(from) > 366 * DAY) bad('Choose at most one year.');
  return { from, to };
}

/** Turns what the browser sent into a clean schedule, or throws a message for the person. */
export function cleanSchedule(b, now) {
  const s = { on: b.on !== false, freq: String(b.freq), time: String(b.time), range: String(b.range) };
  if (!CATCH_UP[s.freq]) bad('Choose how often the report goes out.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) bad('Choose a time.');
  if (!RANGES[s.range]) bad('Choose which dates the report covers.');
  if (s.freq === 'weekly') { s.weekday = Number(b.weekday); if (!Number.isInteger(s.weekday) || s.weekday < 0 || s.weekday > 6) bad('Choose a day of the week.'); }
  if (s.freq === 'monthly') { s.dom = Number(b.dom); if (!Number.isInteger(s.dom) || s.dom < 1 || s.dom > 31) bad('Choose a day of the month.'); }
  if (s.freq === 'once') { if (!isDate(b.date)) bad('Choose the date to send it.'); s.date = b.date; if (s.on && utc(s.date, s.time) <= +now) bad('That date and time have already passed.'); if (at(s.date) - +now > 366 * DAY) bad('Choose a date within one year.'); }
  if (s.range === 'custom') { if (s.freq !== 'once') bad('Chosen dates work with "Once" only: a repeating report would send the same dates every time.'); Object.assign(s, checkDates(b.from, b.to, iso(at(s.date) - DAY))); }
  return s;
}

const onDay = (y, m, dom) => { const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return iso(Date.UTC(y, m, Math.min(dom, last))); };   // the 31st means the last day in shorter months
function slots(s, now) {                                             // the send times around now, oldest first
  const t = today(now), n = new Date(at(t));
  if (s.freq === 'once') return [utc(s.date, s.time)];
  if (s.freq === 'monthly') return [-1, 0, 1, 2].map((k) => { const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + k, 1)); return utc(onDay(d.getUTCFullYear(), d.getUTCMonth(), s.dom), s.time); });
  if (s.freq === 'weekly') { const base = at(t) + (s.weekday - n.getUTCDay()) * DAY; return [-1, 0, 1].map((k) => utc(iso(base + k * 7 * DAY), s.time)); }
  return [-1, 0, 1].map((k) => utc(iso(at(t) + k * DAY), s.time));
}
/** The send that is due now (its planned time in ms), or null. A time that had passed before the schedule was saved does not count. */
export function dueSlot(s, now, savedAt = 0, late = CATCH_UP[s.freq]) {
  if (!s.on) return null;
  const last = slots(s, now).filter((x) => x <= +now).pop();
  return last != null && last > +savedAt && +now - last < late ? last : null;
}
export function nextSlot(s, now) { return s.on ? slots(s, now).find((x) => x > +now) ?? null : null; }
export const slotText = (ms) => { const d = new Date(ms + IST), day = d.toISOString(); return WD[d.getUTCDay()] + ' ' + niceDate(day.slice(0, 10)) + ' at ' + clock(day.slice(11, 16)); };
const nth = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
export function describe(s) {
  const when = s.freq === 'daily' ? 'Every day' : s.freq === 'weekly' ? 'Every ' + WD[s.weekday] : s.freq === 'monthly' ? (s.dom === 31 ? 'On the last day of every month' : 'On the ' + nth(s.dom) + ' of every month') : 'Once, on ' + niceDate(s.date);
  return when + ' at ' + clock(s.time) + ' India time';
}
export const describeDates = (s) => (s.range === 'custom' ? niceDate(s.from) + ' to ' + niceDate(s.to) : RANGES[s.range]);
