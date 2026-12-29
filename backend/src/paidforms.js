// Forms sent from the ad landing pages (solutions.tritorc.com), for the "Paid advertising" page. Read only, from the website backend's leads feed
// (GET /api/marketing/leads, which already leaves spam out). Names, e-mails, phone numbers and messages are dropped here, right after reading:
// only counts per day, source, campaign, page, country and status leave this module, plus how many minutes the first reply took.
const FEED = 'https://awrpmqzwtp.ap-south-1.awsapprunner.com/api/marketing/leads', PAGE = 500, MAX_PAGES = 100, KEEP_MS = 10 * 60e3, RETRY_MS = 60e3;
const STATUS = ['new', 'contacted', 'qualified', 'hot', 'closed'];
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
/** The day in India (yyyy-mm-dd) of a date-time. */
export const istDay = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t + 330 * 60e3).toISOString().slice(0, 10) : ''; };

/** Leads -> counts. platformOf: ad campaign id -> google | meta | linkedin. A lead without a Google click tag or a known campaign is 'unknown', never guessed. */
export function countForms(leads, platformOf = new Map()) {
  const seen = new Set(), groups = new Map(); let tests = 0;
  for (const l of leads) {
    const date = istDay(l && l.received_at); if (!date || seen.has(l.id)) continue; seen.add(l.id);
    if (l.status === 'spam') continue;
    if (l.is_test) { tests++; continue; }
    const campaign = text(l.campaign_id, 50), platform = platformOf.get(campaign) || (l.has_gclid ? 'google' : 'unknown');
    const page = (text(l.landing_path, 200).split(/[?#]/)[0].replace(/\/+$/, '')) || '/', country = text(l.country, 60) || 'Not known', status = STATUS.includes(l.status) ? l.status : 'new';
    const key = JSON.stringify([date, platform, campaign, page, country, status]);
    let g = groups.get(key); if (!g) groups.set(key, g = { date, platform, campaign, page, country, status, n: 0, replies: [] });
    g.n++;
    const mins = l.first_reply_at ? Math.round((Date.parse(l.first_reply_at) - Date.parse(l.received_at)) / 60e3) : NaN; if (mins >= 0) g.replies.push(mins);
  }
  return { rows: [...groups.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), tests };
}

export function createPaidForms({ key = process.env.MARKETING_API_KEY || '', url = process.env.MARKETING_LEADS_URL || FEED, getDb, siteId, fetchImpl = fetch, now = () => Date.now() }) {
  let kept = null, loading = null, failed = null;
  async function readAll() {
    const out = [];
    for (let i = 0, cursor = 0; ; i++) {
      if (i >= MAX_PAGES) throw new Error('the form list is longer than expected');   // a cut-off list would show wrong totals
      const r = await fetchImpl(`${url}?${new URLSearchParams({ limit: PAGE, cursor })}`, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (r.status === 401 || r.status === 403) throw new Error('the website did not accept the saved key');
      const j = r.ok ? await r.json().catch(() => null) : null;
      if (!j || !Array.isArray(j.leads)) throw new Error('the website answered ' + r.status);
      out.push(...j.leads);
      if (j.next_cursor == null) return out;
      if (!(j.next_cursor > cursor)) throw new Error('the website sent the same page twice');
      cursor = j.next_cursor;
    }
  }
  async function load() {
    const [leads, camps] = await Promise.all([readAll(), (async () => (await getDb()).collection('paid_rows').aggregate([{ $match: { siteId } }, { $group: { _id: { c: '$cid', p: '$platform' } } }]).toArray())()]);
    const { rows, tests } = countForms(leads, new Map(camps.filter((c) => c._id.c).map((c) => [String(c._id.c), c._id.p])));
    kept = { ready: true, at: new Date(now()).toISOString(), first: rows.length ? rows[0].date : null, tests, rows };
  }
  /** The counts, at most 10 minutes old. If the website cannot be read, the last good ones with `stale`. */
  async function get() {
    if (!key) return { ready: false, reason: 'no key' };
    if (kept && now() - Date.parse(kept.at) < KEEP_MS) return kept;
    if (!failed || now() - failed.at >= RETRY_MS) {
      loading ||= load().then(() => { failed = null; }, (e) => { failed = { at: now(), why: e.name === 'TimeoutError' ? 'the website took too long' : e.message }; }).finally(() => { loading = null; });
      await loading;
    }
    if (!failed) return kept;
    return kept ? { ...kept, stale: failed.why } : { ready: false, reason: failed.why };
  }
  return { get };
}
