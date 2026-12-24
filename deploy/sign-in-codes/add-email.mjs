// Adds an "Email ID" to the Users page (/auth/admin): a column, a box in Add/Edit user, and the checks behind it.
// otp.mjs sends a sign-in code only to an email ID that is saved on an active account, so this is where people are allowed in by code.
//   node add-email.mjs /opt/tritorc/auth
// It also stops an edit from signing people out unless their access changed (saving your own details used to sign you out).
// Safe to re-run: each part is skipped if it is already there. Every change must apply exactly once or nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = process.argv[2];
if (!dir) { console.error('usage: node add-email.mjs <folder with server.mjs and views.mjs>'); process.exit(2); }
const MARK = { 'server.mjs': 'emailTaken', 'views.mjs': 'id="fe"' };
const EDITS = {
  'server.mjs': [
    ["login: u.login, name: u.name, designation: u.designation || '', role: u.role, sites: u.sites, active: u.active,", "login: u.login, email: u.email || '', name: u.name, designation: u.designation || '', role: u.role, sites: u.sites, active: u.active,"],
    ["    if ('designation' in b) out.designation", "    if ('email' in b) { out.email = String(b.email || '').trim().toLowerCase(); if (out.email && (out.email.length > 120 || !/^[^\\s@<>()\",;:\\\\]+@[^\\s@<>()\",;:\\\\]+\\.[^\\s@<>()\",;:\\\\]+$/.test(out.email))) throw new Error('That email ID does not look right'); }\n    if ('designation' in b) out.designation"],
    ["  const activeAdmins = () =>", "  // an email ID belongs to one account only: it decides who gets the sign-in code\n  const emailTaken = async (email, id = null) => !!email && !!(await users.findOne({ _id: { $ne: id }, $or: [{ email }, { login: email }] }));\n  const activeAdmins = () =>"],
    ["    try { d = norm(await readBody(req), true); } catch (e) { return json(res, 400, { error: e.message }); }\n", "    try { d = norm(await readBody(req), true); } catch (e) { return json(res, 400, { error: e.message }); }\n    if (await emailTaken(d.email) || await emailTaken(d.login)) return json(res, 409, { error: 'Another user already has that email ID' });\n"],
    ["    if (self && (('role' in d", "    if (await emailTaken(d.email, id)) return json(res, 409, { error: 'Another user already has that email ID' });\n    if (self && (('role' in d"],
  ],
  'views.mjs': [
    ['<th>Login</th><th>Designation</th>', '<th>Login</th><th>Email ID</th><th>Designation</th>'],
    ['<label>Login (email or username)</label><input id="fl" required autocapitalize="none">\n', '<label>Login (email or username)</label><input id="fl" required autocapitalize="none">\n    <label>Email ID (sign-in codes are sent only here)</label><input id="fe" type="email" maxlength="120" autocomplete="off" autocapitalize="none" placeholder="name@company.com">\n'],
    ["<td>'+e(u.login)+'</td><td>'+e(u.designation)", "<td>'+e(u.login)+'</td><td>'+(u.email?e(u.email):u.login.includes('@')?e(u.login):'<span class=\"small\">Not set</span>')+'</td><td>'+e(u.designation)"],
    ["$('#fl').disabled=!!u;", "$('#fl').disabled=!!u;$('#fe').value=u?u.email:'';"],
    ["const body={name:$('#fn').value,", "const body={name:$('#fn').value,email:$('#fe').value.trim(),"],
  ],
};

// Runs on its own mark, so it also reaches a server that already has the email ID.
const KEEP = ["    if (d.active === false || d.role || d.sites) await sessions.deleteMany({ userId: id });",
  "    // sign the person out only when their access really changed; never yourself (you cannot demote or disable your own account)\n    const accessChanged = d.active === false || (d.role && d.role !== u.role) || (d.sites && [...d.sites].sort().join() !== [...(u.sites || [])].sort().join());\n    if (accessChanged && !self) await sessions.deleteMany({ userId: id });"];

const out = {};
for (const [name, edits] of Object.entries(EDITS)) {
  let src = fs.readFileSync(path.join(dir, name), 'utf8');
  const todo = [...(src.includes(MARK[name]) ? [] : edits), ...(name === 'server.mjs' && !src.includes('accessChanged') ? [KEEP] : [])];
  if (!todo.length) continue;
  for (const [from, to] of todo) {
    const n = src.split(from).length - 1;
    if (n !== 1) { console.error(`${name}: cannot apply "${from.trim().slice(0, 50)}" (found ${n} places, expected 1). Nothing was changed.`); process.exit(1); }
    src = src.replace(from, () => to);
  }
  if (name === 'views.mjs') src = src.replaceAll('colspan="8"', 'colspan="9"');
  out[name] = src;
}
if (!Object.keys(out).length) { console.log('Users page: already up to date'); process.exit(0); }
const tmp = (n) => path.join(dir, `${n}.email-new.mjs`);
try {
  for (const [n, src] of Object.entries(out)) { fs.writeFileSync(tmp(n), src); execFileSync(process.execPath, ['--check', tmp(n)], { stdio: 'pipe' }); }
} catch (e) {
  for (const n of Object.keys(out)) fs.rmSync(tmp(n), { force: true });
  console.error(`The patched files do not parse, nothing was changed.\n${String(e.stderr || e.message)}`); process.exit(1);
}
for (const n of Object.keys(out)) fs.renameSync(tmp(n), path.join(dir, n));
console.log(`Users page: updated (${Object.keys(out).join(', ')})`);
