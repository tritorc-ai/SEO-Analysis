// Email sign-in codes for the TRITORC sign-in service. Passwords keep working; this adds a second way in.
// Someone types their email, gets a 6-digit code by email (Brevo), and enters it. Wired into server.mjs by add-otp.mjs.
//
// Settings (in /etc/tritorc/auth.env):
//   BREVO_API_KEY        required; without it the "Email me a sign-in code" button is not shown
//   AUTH_SENDER_EMAIL    optional; one address or several separated by commas, tried in order (the next is used if one is refused);
//                        otherwise REPORT_SENDER_EMAIL, otherwise the first active sender on the Brevo account
//   AUTH_ADMIN_SENDER_EMAIL optional; extra sender(s) tried last, and ONLY when the code is for an administrator account
//   AUTH_SENDER_NAME     optional; default "TRITORC"
//
// Safety: a code works once, for 10 minutes, and is burned after 5 wrong guesses. Only its hash is stored. One code per
// minute and five per hour for an account; thirty per hour from one network. Wrong codes count towards the same lock-out
// as wrong passwords. The pages never say whether an address has an account.
import crypto from 'node:crypto';
import { messagePage } from './views.mjs';

const CODE_MINUTES = 10;
const TRIES = 5;
const GAP_MS = 60e3;
const PER_HOUR = 5;
const IP_PER_HOUR = 30;
const HOUR = 3600e3;
const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mask = (e) => String(e).replace(/^(.)[^@]*(@.*)$/, '$1***$2');

export async function createOtp({ db, users, html, redirect, readBody, sameOrigin, safeNext, clientIp, blocked, fail, fails, startSession }) {
  const KEY = (process.env.BREVO_API_KEY || '').trim();
  const on = !!KEY;
  const codes = db.collection('login_codes');
  // index trouble must never stop the sign-in service from starting
  try { await codes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); await codes.createIndex({ userId: 1 }); } catch (e) { console.error('login_codes index:', e.message); }
  console.log(on ? 'Email sign-in codes: on' : 'Email sign-in codes: off (no BREVO_API_KEY)');
  // look the sender up once now, so the first code after a restart is not slower than the rest
  if (on) setTimeout(() => sendersOf().catch((e) => console.error('Brevo sender lookup:', e.message)), 0);

  /* ---------- limits (in memory, like the password lock-out) ---------- */
  const hits = new Map();
  const last = new Map();
  function overLimit(key, max, windowMs) {
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    const over = list.length >= max;
    if (!over) list.push(now);
    hits.set(key, list);
    return over;
  }
  setInterval(() => {
    const now = Date.now();
    for (const [k, list] of hits) if (!list.some((t) => now - t < HOUR)) hits.delete(k);
    for (const [k, t] of last) if (now - t > GAP_MS) last.delete(k);
  }, 5 * 60e3).unref();

  /* ---------- people and codes ---------- */
  async function findUser(id) {
    if (!id) return null;
    return (await users.findOne({ login: id })) || (EMAIL_RE.test(id) ? await users.findOne({ email: id }) : null);
  }
  const emailOf = (u) => (u.email && EMAIL_RE.test(u.email) ? u.email : EMAIL_RE.test(u.login) ? u.login : '');
  const hashOf = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}`).digest('hex');
  const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

  /* ---------- email (Brevo) ---------- */
  // Sender addresses are tried in order: if Brevo refuses the first (say it stops being allowed), the next one is used.
  // AUTH_SENDER_EMAIL may hold several, separated by commas. With none set, the first active sender on the Brevo account is used.
  let senders = null;
  async function sendersOf() {
    if (senders) return senders;
    const name = (process.env.AUTH_SENDER_NAME || 'TRITORC').trim();
    const emails = (v) => [...new Set(String(v || '').split(',').map((x) => x.trim()).filter((x) => EMAIL_RE.test(x)))];
    const admins = emails(process.env.AUTH_ADMIN_SENDER_EMAIL);
    const set = emails([process.env.AUTH_SENDER_EMAIL, process.env.REPORT_SENDER_EMAIL].filter(Boolean).join(',')).filter((x) => !admins.includes(x));
    if (set.length) return (senders = { all: set.map((email) => ({ name, email })), admin: admins.map((email) => ({ name, email })) });
    const r = await fetch('https://api.brevo.com/v3/senders', { headers: { 'api-key': KEY, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Brevo senders: HTTP ${r.status}`);
    const list = (await r.json()).senders || [];
    const pick = list.find((x) => x.active) || list[0];
    if (!pick) throw new Error('Brevo has no sender');
    return (senders = { all: [{ name, email: pick.email }], admin: [] });
  }
  async function sendCode(to, code, isAdmin = false) {
    const base = {
      to: [{ email: to }],
      subject: `${code} is your TRITORC sign-in code`,
      htmlContent: emailHtml(code),
      textContent: `Your TRITORC sign-in code is ${code}\n\nIt works once, for ${CODE_MINUTES} minutes.\nIf you did not ask for it, you can ignore this email: nobody can sign in without the code.`,
      tags: ['tritorc-sign-in'],
    };
    let lastError;
    const pool = await sendersOf();
    for (const sender of isAdmin ? [...pool.all, ...pool.admin] : pool.all) {
      try {
        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': KEY, accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ ...base, sender }),
          signal: AbortSignal.timeout(20_000),
        });
        if (r.ok) return;
        lastError = new Error(`Brevo send: HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
      } catch (e) {
        lastError = e;
      }
      console.error(new Date().toISOString(), 'sign-in code: sender', mask(sender.email), 'failed:', lastError.message);
    }
    throw lastError;
  }

  /* ---------- pages ---------- */
  const err = (e) => (e ? `<div class="err">${esc(e)}</div>` : '');
  const passwordLink = (next) => `<p class="small" style="margin:16px 0 0"><a href="/auth/login?next=${encodeURIComponent(next)}">Sign in with my password instead</a></p>`;
  const askPage = ({ next, login, error }) =>
    messagePage(
      'Sign in with an email code',
      `Enter the email address of your TRITORC account. We will email you a 6-digit code that works for ${CODE_MINUTES} minutes.`,
      `<form method="post" action="/auth/otp/send">${err(error)}
        <input type="hidden" name="next" value="${esc(next)}">
        <label for="login">Email</label><input id="login" name="login" value="${esc(login)}" autocomplete="username" inputmode="email" autocapitalize="none" spellcheck="false" required autofocus>
        <button class="btn full">Email me a code</button></form>${passwordLink(next)}`,
    );
  const codePage = ({ next, login, error }) =>
    messagePage(
      'Enter your code',
      `If ${login} belongs to a TRITORC account, a 6-digit code is on its way to its inbox. It works for ${CODE_MINUTES} minutes.`,
      `<form method="post" action="/auth/otp/verify">${err(error)}
        <input type="hidden" name="next" value="${esc(next)}"><input type="hidden" name="login" value="${esc(login)}">
        <label for="code">6-digit code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus style="font-size:22px;letter-spacing:.35em;text-align:center">
        <button class="btn full">Sign in</button></form>
      <form method="post" action="/auth/otp/send" style="margin-top:14px"><input type="hidden" name="next" value="${esc(next)}"><input type="hidden" name="login" value="${esc(login)}">
        <p class="small" style="margin:0">No email after a minute? Check spam or junk, then <button class="btn ghost sm">send a new code</button></p></form>${passwordLink(next)}`,
    );

  /** Adds an email box and the "Email me a sign-in code" button to the password sign-in page (the page itself is left untouched otherwise).
   *  They sit inside the same card but belong to a form of their own, so Enter in the email box asks for a code, not a password. */
  function decorate(body) {
    if (!on || typeof body !== 'string' || !body.includes('action="/auth/login"') || body.includes('otp-or')) return body;
    const end = body.indexOf('</form>', body.indexOf('action="/auth/login"'));
    if (end < 0) return body;
    const next = (body.match(/<input type="hidden" name="next" value="([^"]*)">/) || [])[1] || '/'; // already escaped by the page
    const box = '<div class="otp-or"><span>or sign in without a password</span></div><label for="otp-email">Email ID</label>'
      + '<input id="otp-email" name="login" type="email" form="otp-form" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="you@company.com" required>'
      + '<button class="btn ghost full otp-btn" form="otp-form">Email me a sign-in code</button>';
    const form = `<form id="otp-form" method="post" action="/auth/otp/send"><input type="hidden" name="next" value="${next}"></form>`;
    const css = '.otp-or{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:12.5px;margin:16px 0 0}.otp-or:before,.otp-or:after{content:"";flex:1;border-top:1px solid var(--line)}.otp-btn{margin-top:12px}';
    const after = end + '</form>'.length;
    const out = body.slice(0, end) + box + body.slice(end, after) + form + body.slice(after);
    return out.includes('</style>') ? out.replace('</style>', `${css}</style>`) : out;
  }

  /* ---------- routes: /otp, /otp/send, /otp/verify ---------- */
  async function handle(req, res, p, m, url) {
    if (!on) return redirect(res, '/auth/login');
    if (p === '/otp' && m === 'GET') {
      const next = safeNext(url.searchParams.get('next'));
      const login = String(url.searchParams.get('login') || '').trim().toLowerCase().slice(0, 120);
      return html(res, 200, url.searchParams.get('sent') && login ? codePage({ next, login }) : askPage({ next, login }));
    }
    if (m !== 'POST') return redirect(res, '/auth/otp');
    if (!sameOrigin(req)) return html(res, 400, messagePage('Request blocked', 'Please open the sign-in page again and retry.'));
    const b = await readBody(req);
    const next = safeNext(b.next);
    const login = String(b.login || '').trim().toLowerCase().slice(0, 120);
    const ip = clientIp(req);

    if (p === '/otp/send') {
      if (!login) return html(res, 200, askPage({ next, login, error: 'Enter your email address.' }));
      if (overLimit('ip:' + ip, IP_PER_HOUR, HOUR)) return html(res, 200, askPage({ next, login, error: 'Too many codes were asked for from this network. Try again later, or sign in with your password.' }));
      const user = await findUser(login);
      const to = user && user.active ? emailOf(user) : '';
      const id = user ? String(user._id) : '';
      // nothing is sent for an unknown address, a disabled account, an account without an email, or a repeat within a minute,
      // but the page looks the same either way
      if (to && !(last.has(id) && Date.now() - last.get(id) < GAP_MS) && !overLimit('u:' + id, PER_HOUR, HOUR)) {
        const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
        // one database round trip: the account's single code is replaced by the new one
        await codes.replaceOne({ userId: user._id }, { userId: user._id, hash: hashOf(id, code), attempts: 0, createdAt: new Date(), expiresAt: new Date(Date.now() + CODE_MINUTES * 60e3), ip }, { upsert: true });
        last.set(id, Date.now());
        // The page answers at once; the email goes out in the background (Brevo takes about a second to accept it, and
        // waiting for it made the sign-in feel slow). If it fails, the code is dropped and the log says why, so
        // "send a new code" works straight away.
        sendCode(to, code, user.role === 'admin').then(
          () => console.log(new Date().toISOString(), 'sign-in code emailed to', mask(to)),
          async (e) => {
            console.error(new Date().toISOString(), 'sign-in code not sent:', e.message);
            last.delete(id);
            await codes.deleteMany({ userId: user._id }).catch(() => {});
          },
        );
      }
      return redirect(res, `/auth/otp?sent=1&login=${encodeURIComponent(login)}&next=${encodeURIComponent(next)}`);
    }

    if (p === '/otp/verify') {
      const code = String(b.code || '').replace(/\D/g, '');
      if (blocked('ip:' + ip) || (login && blocked('u:' + login))) return html(res, 200, codePage({ next, login, error: 'Too many attempts. Please wait 15 minutes and try again.' }));
      const user = await findUser(login);
      const rec = user && user.active ? await codes.findOne({ userId: user._id }) : null;
      const ok = !!rec && rec.expiresAt > new Date() && rec.attempts < TRIES && code.length === 6 && same(rec.hash, hashOf(String(user._id), code));
      if (!ok) {
        fail('ip:' + ip);
        if (login) fail('u:' + login);
        if (rec) await (rec.attempts + 1 >= TRIES ? codes.deleteOne({ _id: rec._id }) : codes.updateOne({ _id: rec._id }, { $inc: { attempts: 1 } }));
        return html(res, 200, codePage({ next, login, error: 'That code is not right, or it has expired. Use the newest email, or send a new code.' }));
      }
      await codes.deleteOne({ _id: rec._id });
      fails.delete('u:' + login);
      const cookie = await startSession(res, user, req, 'otp');
      console.log(new Date().toISOString(), 'signed in with an email code:', mask(emailOf(user)));
      return redirect(res, next, { 'Set-Cookie': cookie });
    }
    return redirect(res, '/auth/otp');
  }

  return { on, decorate, handle };
}

function emailHtml(code) {
  return `<!doctype html><html><body style="margin:0;background:#F4F6FB;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#172033">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6FB;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #E2E8F0;border-radius:16px;padding:28px">
<tr><td style="font:800 24px Inter,Arial,sans-serif;letter-spacing:-.04em;color:#D42426">TRITORC</td></tr>
<tr><td style="padding-top:14px;font-size:15px">Your sign-in code for the TRITORC dashboards is:</td></tr>
<tr><td style="padding:18px 0"><div style="font:700 32px ui-monospace,Consolas,monospace;letter-spacing:.3em;text-align:center;background:#F8FAFC;border:1px dashed #2563EB;border-radius:12px;padding:14px">${esc(code)}</div></td></tr>
<tr><td style="font-size:13.5px;color:#64748B">It works once, for ${CODE_MINUTES} minutes. If you did not ask for it, you can ignore this email: nobody can sign in without the code.</td></tr>
</table></td></tr></table></body></html>`;
}
