// Fix requests are kept in one JSON file (backend/data/fix-requests.json, never committed), so the review flow works with no database.
// Writes are serialised and atomic (temp file + rename). Move this to MongoDB later if the team needs it shared across machines.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { cfg } from '../config.js';

let queue = Promise.resolve();
const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

async function read() {
  try { const j = JSON.parse(await fs.readFile(cfg.fixes.store, 'utf8')); return Array.isArray(j.items) ? j : { items: [] }; }
  catch (e) { if (e.code === 'ENOENT') return { items: [] }; throw e; }
}
async function write(data) {
  await fs.mkdir(path.dirname(cfg.fixes.store), { recursive: true });
  const tmp = cfg.fixes.store + '.' + process.pid + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(data, null, 1));
  await fs.rename(tmp, cfg.fixes.store);
}

export const listRequests = async () => (await read()).items;
export const getRequest = async (id) => (await read()).items.find((x) => x.id === id) || null;

export const createRequest = (rec) => serial(async () => {
  const data = await read();
  if (data.items.length >= 500) throw Object.assign(new Error('Too many stored requests; archive or delete old ones in ' + cfg.fixes.store), { status: 507, own: true });
  let id; do id = 'FX-' + crypto.randomBytes(3).toString('hex').toUpperCase(); while (data.items.some((x) => x.id === id));
  const r = { id, createdAt: new Date().toISOString(), history: [{ at: new Date().toISOString(), by: rec.by, event: 'submitted' }], ...rec };
  data.items.push(r);
  await write(data);
  return r;
});

// fn(record) mutates the record; returns it saved. `event` is appended to the record's history.
export const updateRequest = (id, fn) => serial(async () => {
  const data = await read(), r = data.items.find((x) => x.id === id);
  if (!r) return null;
  await fn(r);
  await write(data);
  return r;
});
