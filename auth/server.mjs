// TRITORC sign-in service. One login for the SEO and Social dashboards.
// nginx asks /verify (auth_request) before serving either site; /login, /admin etc. are reached through /auth/ on each site.
import http from 'node:http';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';
import { loginPage, changePwPage, adminPage, messagePage } from './views.mjs';

const scrypt = promisify(crypto.scrypt);
const PORT = Number(process.env.AUTH_PORT || 8791);
const COOKIE = 'tritorc_session';
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN || ''; // e.g. .tritorc.com so one sign-in covers both sites
const SECURE = process.env.COOKIE_INSECURE !== '1';
const SESSION_MS = Number(process.env.SESSION_HOURS || 24) * 3600e3;
const ROLES = ['admin', 'editor', 'viewer'];
const SITES = ['seo', 'social'];
const MIN_PW = 10;

if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set'); process.exit(1); }
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, maxPoolSize: 5 });
await client.connect();
const db = client.db(process.env.AUTH_DB || 'tritorc_auth');
const users = db.collection('users');
const sessions = db.collection('sessions');
await users.createIndex({ login: 1 }, { unique: true });
await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
await sessions.createIndex({ userId: 1 });

/* ---------- passwords ---------- */
async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `s1$${salt.toString('base64')}$${key.toString('base64')}`;
}
const DUMMY = await hashPw('not-a-real-password');
async function checkPw(pw, stored) {
  try {
    const [v, s, k] = String(stored).split('$');
    if (v !== 's1') return false;
    const key = await scrypt(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const want = Buffer.from(k, 'base64');
    return key.length === want.length && crypto.timingSafeEqual(key, want);
  } catch { return false; }
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const tempPassword = () => Array.from({ length: 12 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/* ---------- http helpers ---------- */
const parseCookies = (req) => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'Cache-Control': 'no-store', ...headers }); res.end(body); };
const html = (res, code, body, headers = {}) => send(res, code, body, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', ...headers });
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json' });
const redirect = (res, to, headers = {}) => send(res, 302, '', { Location: to, ...headers });
async function readBody(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 100_000) throw new Error('Request too large'); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString('utf8');
  if ((req.headers['content-type'] || '').includes('application/json')) return raw ? JSON.parse(raw) : {};
  return Object.fromEntries(new URLSearchParams(raw));
}
/** Forms and API calls must come from our own pages (blocks cross-site posts). */
function sameOrigin(req) {
  const o = req.headers.origin || req.headers.referer;
  if (!o) return false;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) && !n.startsWith('/auth/login') ? n : '/');
const cookieHeader = (value, maxAgeSec) =>
  `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${SECURE ? '; Secure' : ''}${COOKIE_DOMAIN ? `; Domain=${COOKIE_DOMAIN}` : ''}`;

/* ---------- rate limiting (per client and per login) ---------- */
const fails = new Map();
const LIMIT = 8, WINDOW = 15 * 60e3;
function blocked(key) { const f = fails.get(key); return f && f.n >= LIMIT && Date.now() - f.t < WINDOW; }
function fail(key) { const f = fails.get(key); if (!f || Date.now() - f.t > WINDOW) fails.set(key, { n: 1, t: Date.now() }); else { f.n++; f.t = Date.now(); } }
setInterval(() => { for (const [k, f] of fails) if (Date.now() - f.t > WINDOW) fails.delete(k); }, 60_000).unref();
const clientIp = (req) => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

/* ---------- sessions ---------- */
const cache = new Map(); // token hash -> { at, val }; cleared on any change
async function sessionOf(req) {
  const tok = parseCookies(req)[COOKIE];
  if (!tok) return null;
  const h = sha(tok);
  const hit = cache.get(h);
  if (hit && Date.now() - hit.at < 20_000) return hit.val;
  const s = await sessions.findOne({ _id: h });
  let val = null;
  if (s && s.expiresAt > new Date()) {
    const user = await users.findOne({ _id: s.userId });
    if (user && user.active) val = { user, session: s };
  }
  cache.set(h, { at: Date.now(), val });
  return val;
}
async function startSession(res, user, req) {
  const tok = crypto.randomBytes(32).toString('base64url');
  await sessions.insertOne({ _id: sha(tok), userId: user._id, createdAt: new Date(), expiresAt: new Date(Date.now() + SESSION_MS), ua: String(req.headers['user-agent'] || '').slice(0, 200), ip: clientIp(req) });
  await users.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  return cookieHeader(tok, Math.floor(SESSION_MS / 1000));
}
const publicUser = (u) => ({ id: String(u._id), login: u.login, name: u.name, designation: u.designation || '', role: u.role, sites: u.sites, active: u.active, mustChange: !!u.mustChange, lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt });

/* ---------- handlers ---------- */
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  // nginx auth_request: 200 = let the request through, 401 = go to login, 403 = signed in but no access to this site
  if (p === '/verify') {
    const r = await sessionOf(req);
    if (!r || r.user.mustChange) return send(res, 401, '');
    const site = url.searchParams.get('site') || '';
    if (r.user.role !== 'admin' && !r.user.sites.includes(site)) return send(res, 403, '');
    return send(res, 200, '', { 'X-User-Login': r.user.login, 'X-User-Name': encodeURIComponent(r.user.name), 'X-User-Role': r.user.role });
  }

  if (p === '/login' && m === 'GET') {
    const r = await sessionOf(req);
    if (r && !r.user.mustChange) return redirect(res, safeNext(url.searchParams.get('next')));
    return html(res, 200, loginPage({ next: safeNext(url.searchParams.get('next')), error: url.searchParams.get('e') ? 'Wrong login or password.' : '', locked: url.searchParams.get('e') === 'locked' }));
  }
  if (p === '/login' && m === 'POST') {
    if (!sameOrigin(req)) return html(res, 400, messagePage('Request blocked', 'Please open the sign-in page again and retry.'));
    const b = await readBody(req);
    const login = String(b.login || '').trim().toLowerCase();
    const next = safeNext(b.next);
    const ip = clientIp(req);
    const back = (e) => redirect(res, `/auth/login?e=${e}&next=${encodeURIComponent(next)}`);
    if (blocked('ip:' + ip) || blocked('u:' + login)) return back('locked');
    const user = login ? await users.findOne({ login }) : null;
    const ok = await checkPw(String(b.password || ''), user ? user.passwordHash : DUMMY);
    if (!user || !ok || !user.active) { fail('ip:' + ip); if (login) fail('u:' + login); return back('1'); }
    fails.delete('u:' + login);
    const cookie = await startSession(res, user, req);
    return redirect(res, user.mustChange ? `/auth/change-password?next=${encodeURIComponent(next)}` : next, { 'Set-Cookie': cookie });
  }

  if (p === '/logout' && m === 'POST') {
    if (!sameOrigin(req)) return html(res, 400, messagePage('Request blocked', 'Please try again.'));
    const tok = parseCookies(req)[COOKIE];
    if (tok) await sessions.deleteOne({ _id: sha(tok) });
    cache.clear();
    return redirect(res, '/auth/login', { 'Set-Cookie': cookieHeader('', 0) });
  }

  if (p === '/change-password') {
    const r = await sessionOf(req);
    if (!r) return redirect(res, '/auth/login');
    if (m === 'GET') return html(res, 200, changePwPage({ name: r.user.name, forced: !!r.user.mustChange, next: safeNext(url.searchParams.get('next')), minLen: MIN_PW }));
    if (m === 'POST') {
      if (!sameOrigin(req)) return html(res, 400, messagePage('Request blocked', 'Please try again.'));
      const b = await readBody(req);
      const next = safeNext(b.next);
      const again = (error) => html(res, 200, changePwPage({ name: r.user.name, forced: !!r.user.mustChange, next, minLen: MIN_PW, error }));
      if (blocked('pw:' + r.user._id)) return again('Too many attempts. Try again in a few minutes.');
      if (!(await checkPw(String(b.current || ''), r.user.passwordHash))) { fail('pw:' + r.user._id); return again('Your current (or temporary) password is not right.'); }
      const np = String(b.password || '');
      if (np.length < MIN_PW) return again(`Choose a password of at least ${MIN_PW} characters.`);
      if (np !== String(b.password2 || '')) return again('The two new passwords do not match.');
      if (np === String(b.current)) return again('The new password must be different from the old one.');
      await users.updateOne({ _id: r.user._id }, { $set: { passwordHash: await hashPw(np), mustChange: false, passwordChangedAt: new Date() } });
      await sessions.deleteMany({ userId: r.user._id, _id: { $ne: r.session._id } }); // sign out other devices
      cache.clear();
      return redirect(res, next);
    }
  }

  if (p === '/me' && m === 'GET') {
    const r = await sessionOf(req);
    if (!r) return json(res, 401, { error: 'not signed in' });
    return json(res, 200, { login: r.user.login, name: r.user.name, designation: r.user.designation || '', role: r.user.role, sites: r.user.sites });
  }
  if (p === '/denied') return html(res, 403, messagePage('No access to this dashboard', 'You are signed in, but your account does not include this dashboard. Ask an administrator to add it.', '<a href="/auth/logout-link">Sign in as someone else</a>'));
  if (p === '/logout-link') return html(res, 200, messagePage('Sign out', 'Sign out of TRITORC?', '<form method="post" action="/auth/logout"><button class="btn">Sign out</button></form>'));

  /* ----- admin ----- */
  if (p === '/admin' || p.startsWith('/api/')) {
    const r = await sessionOf(req);
    if (!r || r.user.mustChange) return p === '/admin' ? redirect(res, '/auth/login?next=/auth/admin') : json(res, 401, { error: 'sign in first' });
    if (r.user.role !== 'admin') return p === '/admin' ? html(res, 403, messagePage('Administrators only', 'Only an administrator can manage users.')) : json(res, 403, { error: 'administrators only' });
    if (p === '/admin' && m === 'GET') return html(res, 200, adminPage({ me: r.user.login, name: r.user.name }));
    if (m !== 'GET' && (!sameOrigin(req) || req.headers['x-requested-with'] !== 'tritorc')) return json(res, 400, { error: 'request blocked' });
    return admin(req, res, p, m, r.user);
  }
  return send(res, 404, 'Not found');
}

async function admin(req, res, p, m, me) {
  if (p === '/api/users' && m === 'GET') {
    const list = await users.find({}).sort({ createdAt: 1 }).toArray();
    return json(res, 200, { me: me.login, users: list.map(publicUser) });
  }
  const norm = (b, creating) => {
    const out = {};
    if (creating || 'login' in b) { out.login = String(b.login || '').trim().toLowerCase(); if (!/^[a-z0-9][a-z0-9._@+-]{2,79}$/.test(out.login)) throw new Error('Login must be an email address or a username of 3 to 80 letters, numbers or . _ @ + -'); }
    if (creating || 'name' in b) { out.name = String(b.name || '').trim().slice(0, 80); if (!out.name) throw new Error('Enter the person\'s name'); }
    if ('designation' in b) out.designation = String(b.designation || '').trim().slice(0, 80);
    if (creating || 'role' in b) { out.role = String(b.role || ''); if (!ROLES.includes(out.role)) throw new Error('Choose a role'); }
    if (creating || 'sites' in b) { out.sites = (Array.isArray(b.sites) ? b.sites : []).filter((s) => SITES.includes(s)); if (out.role !== 'admin' && !out.sites.length) throw new Error('Give access to at least one dashboard'); }
    if (out.role === 'admin') out.sites = [...SITES];
    return out;
  };
  const activeAdmins = () => users.countDocuments({ role: 'admin', active: true });

  if (p === '/api/users' && m === 'POST') {
    let d;
    try { d = norm(await readBody(req), true); } catch (e) { return json(res, 400, { error: e.message }); }
    const temp = tempPassword();
    try {
      await users.insertOne({ ...d, designation: d.designation || '', active: true, mustChange: true, passwordHash: await hashPw(temp), createdAt: new Date(), createdBy: me.login });
    } catch (e) { return json(res, e.code === 11000 ? 409 : 500, { error: e.code === 11000 ? 'That login already exists' : 'Could not create the user' }); }
    return json(res, 201, { user: d.login, tempPassword: temp });
  }

  const mm = p.match(/^\/api\/users\/([0-9a-f]{24})(\/reset)?$/);
  if (!mm) return json(res, 404, { error: 'not found' });
  const { ObjectId } = await import('mongodb');
  const id = new ObjectId(mm[1]);
  const u = await users.findOne({ _id: id });
  if (!u) return json(res, 404, { error: 'user not found' });
  const self = String(u._id) === String(me._id);

  if (mm[2] && m === 'POST') { // new temporary password
    const temp = tempPassword();
    await users.updateOne({ _id: id }, { $set: { passwordHash: await hashPw(temp), mustChange: true } });
    await sessions.deleteMany({ userId: id });
    cache.clear();
    return json(res, 200, { user: u.login, tempPassword: temp });
  }
  if (m === 'PATCH') {
    let d;
    try { const b = await readBody(req); d = norm(b, false); if ('active' in b) d.active = !!b.active; } catch (e) { return json(res, 400, { error: e.message }); }
    if (self && (('role' in d && d.role !== 'admin') || d.active === false)) return json(res, 400, { error: 'You cannot demote or disable your own account' });
    if (u.role === 'admin' && u.active && (d.role && d.role !== 'admin' || d.active === false) && (await activeAdmins()) <= 1) return json(res, 400, { error: 'There must be at least one active administrator' });
    try { await users.updateOne({ _id: id }, { $set: d }); } catch (e) { return json(res, e.code === 11000 ? 409 : 500, { error: e.code === 11000 ? 'That login already exists' : 'Could not save' }); }
    if (d.active === false || d.role || d.sites) await sessions.deleteMany({ userId: id });
    cache.clear();
    return json(res, 200, { ok: true });
  }
  if (m === 'DELETE') {
    if (self) return json(res, 400, { error: 'You cannot delete your own account' });
    if (u.role === 'admin' && u.active && (await activeAdmins()) <= 1) return json(res, 400, { error: 'There must be at least one active administrator' });
    await users.deleteOne({ _id: id });
    await sessions.deleteMany({ userId: id });
    cache.clear();
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'method not allowed' });
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(new Date().toISOString(), 'auth error:', e.message); if (!res.headersSent) send(res, 500, 'Something went wrong'); });
}).listen(PORT, '127.0.0.1', () => console.log(`TRITORC auth listening on 127.0.0.1:${PORT}`));
