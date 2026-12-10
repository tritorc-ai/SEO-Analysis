// SEO checklist ticks shared by the whole team: one document per (site, page, parameter) in "seo_checklist".
// page is a site path such as "/products/x", or "__site__" for site-wide parameters. item "_page" only records that a page was added to the list.
import { cfg } from './config.js';

const COL = 'seo_checklist';
const str = (v, max) => (v == null || v === '' ? null : String(v).slice(0, max));
const when = (v) => { const d = new Date(v); return isNaN(d) ? new Date() : d; };

export async function listChecklist(db) {
  const rows = await db.collection(COL).find({ siteId: cfg.siteId }, { projection: { _id: 0, siteId: 0 } }).toArray();
  return { items: rows.map((r) => ({ ...r, at: r.at ? new Date(r.at).toISOString() : null })) };
}

export async function saveChecklist(db, body) {
  const items = Array.isArray(body?.items) ? body.items.slice(0, 1000) : [];
  const ops = [];
  for (const x of items) {
    const page = str(x?.page, 500), item = str(x?.item, 20);
    if (!page || !item || !/^(_page|[A-I]\d{1,2})$/.test(item)) continue;
    const at = when(x.at);
    const doc = { siteId: cfg.siteId, page, item, mode: x.mode === 'a' || x.mode === 'm' ? x.mode : null, done: typeof x.done === 'boolean' ? x.done : null, note: str(x.note, 2000), by: str(x.by, 120), at };
    // last write wins: an older change never replaces a newer one
    ops.push({ updateOne: { filter: { siteId: cfg.siteId, page, item, $or: [{ at: { $lt: at } }, { at: null }, { at: { $exists: false } }] }, update: { $set: doc }, upsert: true } });
  }
  if (!ops.length) return { saved: 0 };
  let saved = 0;
  for (const op of ops) {
    try { const r = await db.collection(COL).bulkWrite([op], { ordered: false }); saved += r.upsertedCount + r.modifiedCount; }
    catch (e) { if (e.code !== 11000) throw e; }   // duplicate key = a newer change is already stored
  }
  return { saved };
}

export async function ensureChecklistIndex(db) {
  await db.collection(COL).createIndex({ siteId: 1, page: 1, item: 1 }, { unique: true });
}
