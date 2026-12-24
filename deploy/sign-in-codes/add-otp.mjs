// Wires otp.mjs (email sign-in codes) into an existing sign-in service, without replacing the rest of server.mjs.
//   node add-otp.mjs /opt/tritorc/auth/server.mjs
// Safe to re-run: does nothing if the file already has it. Every change must apply exactly once or nothing is written.
// Keeps a backup next to the file and checks the result parses before saving.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const file = process.argv[2];
if (!file) { console.error('usage: node add-otp.mjs <path to server.mjs>'); process.exit(2); }
let src = fs.readFileSync(file, 'utf8');
if (src.includes("from './otp.mjs'")) { console.log(`${file}: already has email sign-in codes`); process.exit(0); }

const steps = [
  ['load the module', /^(import \{[^}\n]*\} from '\.\/views\.mjs';)/m, "$1\nimport { createOtp } from './otp.mjs';"],
  ['button on the sign-in page', /(const html = \(res, code, body, headers = \{\}\) => send\(res, code, )body,/, '$1otp.decorate(body),'],
  // a code from the person's own inbox stands in for the temporary password, so it lets a "must change password" account in
  ['code sessions skip the forced password change', /if \(user && user\.active\) val = \{ user, session: s \};/, "if (user && user.active) val = { user: s.via === 'otp' && user.mustChange ? { ...user, mustChange: false } : user, session: s };"],
  ['remember how a session started (1/2)', /async function startSession\(res, user, req\) \{/, "async function startSession(res, user, req, via = 'password') {"],
  ['remember how a session started (2/2)', /(await sessions\.insertOne\(\{ _id: sha\(tok\), )/, '$1via, '],
  ['routes', /(const m = req\.method;\r?\n)/, "$1  if (p === '/otp' || p.startsWith('/otp/')) return otp.handle(req, res, p, m, url);\n"],
  ['start', /^(http\.createServer\()/m, "const otp = await createOtp({ db, users, html, redirect, readBody, sameOrigin, safeNext, clientIp, blocked, fail, fails, startSession });\n\n$1"],
];

for (const [name, re, to] of steps) {
  const n = (src.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || []).length;
  if (n !== 1) { console.error(`${file}: cannot apply "${name}" (found ${n} places, expected 1). Nothing was changed.`); process.exit(1); }
  src = src.replace(re, to);
}

const tmp = `${file}.otp-new.mjs`;
fs.writeFileSync(tmp, src);
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
} catch (e) {
  fs.rmSync(tmp, { force: true });
  console.error(`${file}: the patched file does not parse, nothing was changed.\n${String(e.stderr || e.message)}`);
  process.exit(1);
}
const backup = `${file}.before-otp-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
fs.copyFileSync(file, backup);
fs.renameSync(tmp, file);
console.log(`${file}: email sign-in codes added (backup: ${backup})`);
