// Nightly Microsoft Clarity save, run by the backend itself so the history in MongoDB grows by one day every day.
// Clarity only answers for the last 1-3 days, so a day nobody fetches is lost. This runs once a day from 18:00 UTC (11:30 pm IST): the
// "last 24 hours" is then very close to that calendar day in India. A failed run is retried hourly until midnight UTC, and when one or both
// of the two previous days are missing they are worked out first from the 2- and 3-day windows (see runClarityBackfill).
// Needs CLARITY_API_TOKEN; without it nothing runs. The daily limit of 10 calls is enforced by the jobs (gap fill 6 + run 3, or a plain run 5).
import { cfg, ymd, dayDate, log } from './config.js';
import { runClarity, runClarityBackfill } from './jobs/clarity.js';

const START_HOUR_UTC = 18, RETRY_MS = 60 * 60e3;

export function createClarityDaily({ getDb, fetch: f = fetch, now = () => new Date() }) {
  let lastTry = 0, busy = false;

  async function tick() {
    const t = now();
    if (!cfg.clarity.token || busy || t.getUTCHours() < START_HOUR_UTC || t - lastTry < RETRY_MS) return null;
    busy = true;
    try {
      const db = await getDb(), siteId = cfg.siteId, snaps = db.collection('clarity_snapshots'), logs = db.collection('sync_log');
      const has = async (ago) => { const s = await snaps.findOne({ siteId, windowDays: 1, date: dayDate(ymd(new Date(t - ago * 864e5))) }, { projection: { deviceBehaviour: 1 } }); return !!(s && s.deviceBehaviour); };
      const last = await logs.find({ siteId, source: 'clarity', status: 'ok' }).sort({ finishedAt: -1 }).limit(1).next();
      if (last && ymd(new Date(last.finishedAt)) === ymd(t) && await has(0)) return null;      // today is already stored
      lastTry = +t;
      const step = async (name, job) => {
        try {
          const r = await job(db, f, t);
          log(`${name}: ${r.msg}`);
          if (!r.skipped) await logs.insertOne({ siteId, source: 'clarity', finishedAt: t, status: 'ok', detail: r.msg });
          return r.msg;
        } catch (e) {
          log(`${name}: FAILED, ${e.message}`);
          await logs.insertOne({ siteId, source: 'clarity', finishedAt: t, status: 'error', error: String(e.message).slice(0, 300) });
          return 'failed: ' + e.message;
        }
      };
      const out = {};
      if (!(await has(1)) || !(await has(2))) out.gap = await step('clarity gap fill', runClarityBackfill);
      out.run = await step('clarity nightly', runClarity);
      return out;
    } finally { busy = false; }
  }

  function start() {
    if (!cfg.clarity.token) { log('clarity nightly: off (CLARITY_API_TOKEN is not set)'); return; }
    log('clarity nightly: on, saves to MongoDB every day from 18:00 UTC (11:30 pm IST)');
    const run = () => tick().catch((e) => log('clarity nightly: ' + e.message));
    setTimeout(run, 120_000).unref(); setInterval(run, 10 * 60e3).unref();
  }
  return { tick, start };
}
