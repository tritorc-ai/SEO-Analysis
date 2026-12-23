// Sends mail through Outlook / Microsoft 365 with normal SMTP (see SETUP_EMAIL.md). The password lives only in .env and is never logged or returned.
import nodemailer from 'nodemailer';

export const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/;
export class MailError extends Error { constructor(message, status = 502) { super(message); this.status = status; } }

export function mailConfig(env = process.env) {
  const user = (env.SMTP_USER || '').trim();
  return { host: (env.SMTP_HOST || 'smtp.office365.com').trim(), port: Number(env.SMTP_PORT || 587), user, pass: env.SMTP_PASS || '', from: (env.SMTP_FROM || user).trim(), name: (env.SMTP_FROM_NAME || 'TRITORC SEO Dashboard').trim() };
}
export const mailReady = (env = process.env) => { const c = mailConfig(env); return !!(c.user && c.pass); };

// Microsoft's answers in plain words. The raw text goes to the server log only.
export function explain(e, c) {
  const t = String((e && (e.response || e.message)) || '');
  if (/SmtpClientAuthentication is disabled|5\.7\.139|basic authentication is disabled/i.test(t)) return 'Microsoft 365 is blocking the SMTP sign-in for ' + c.user + '. Your Microsoft 365 administrator needs to allow "Authenticated SMTP" for this mailbox (see backend/SETUP_EMAIL.md).';
  if (e && (e.code === 'EAUTH' || e.responseCode === 535)) return 'Outlook did not accept the sign-in for ' + c.user + '. Check SMTP_USER and SMTP_PASS on the server.';
  if (/SendAsDenied|5\.7\.60|not allowed to send as/i.test(t)) return c.user + ' is not allowed to send as ' + c.from + '. Set SMTP_FROM to the same address as SMTP_USER.';
  if (e && ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ENOTFOUND', 'ETLS'].includes(e.code)) return 'Could not make a secure connection to the mail server (' + c.host + ':' + c.port + ').';
  return 'The mail server did not accept the email.' + (e && e.responseCode ? ' (code ' + e.responseCode + ')' : '');
}

export async function sendMail({ to, subject, html, text }, env = process.env) {
  const c = mailConfig(env);
  if (!mailReady(env)) throw new MailError('Email is not set up on the server yet: SMTP_USER and SMTP_PASS are missing (see backend/SETUP_EMAIL.md).', 503);
  const local = c.host === '127.0.0.1' || c.host === 'localhost';   // a fake mail server in the tests; anything else must use TLS
  const tx = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, requireTLS: c.port !== 465 && !local, auth: { user: c.user, pass: c.pass }, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000 });
  try {
    const r = await tx.sendMail({ from: { name: c.name, address: c.from }, to, subject, html, text });
    return { from: c.from, accepted: r.accepted || [], rejected: r.rejected || [] };
  } catch (e) {
    console.error(new Date().toISOString(), 'mail error:', e.code || '', e.responseCode || '', String(e.response || e.message).slice(0, 300));
    throw new MailError(explain(e, c));
  } finally { tx.close(); }
}
