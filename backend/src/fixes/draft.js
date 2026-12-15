// "Draft with AI": for issues no exact recipe can fix, ask Groq for a small find-and-replace change to the real files already loaded for the page.
// The model never writes files. We only accept edits that (1) name a file we loaded, (2) quote text that occurs exactly once in it,
// (3) keep brackets balanced and (4) do not bring in risky code. What survives is shown as an ordinary diff and still needs an admin's approval.
import { askJson } from '../llm.js';
import { cfg } from '../config.js';
import { codeChars } from './text.js';

const MAX_EDITS = 6, MAX_FIND = 2500, MAX_REPLACE = 5000, FILE_CHARS = 9000, TOTAL_CHARS = 22000;
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

const SYSTEM = `You are a careful senior Next.js (app router), React and TypeScript engineer fixing ONE SEO issue on the TRITORC industrial-tools website.
You may only change the files you are given. Reply with exactly one JSON object and nothing else:
{"summary": "one or two sentences: what you changed and why", "edits": [{"path": "file path exactly as given", "find": "text copied character for character from that file, 1 to 12 lines, occurring exactly once", "replace": "the new text"}], "notes": ["short caveats for the reviewer"], "confidence": "high" | "medium" | "low"}
Rules:
- Make the smallest change that fixes the issue. Keep the file's existing style and indentation.
- "find" must be copied exactly (including indentation) and be unique in the file. Never invent files, imports, URLs, secrets or page content you cannot see.
- Do not touch unrelated code. Do not add scripts, network calls, eval, or dangerouslySetInnerHTML.
- If the issue cannot be fixed safely from these files (for example the content comes from a CMS, or you are unsure which of several candidates is right), return an empty "edits" array and explain why in "summary".`;

const net = (t) => { const o = {}; for (const c of codeChars(t)) { const k = '([{'.includes(c.c) ? c.c : ')]}'.includes(c.c) ? '([{'[')]}'.indexOf(c.c)] : null; if (k) o[k] = (o[k] || 0) + ('([{'.includes(c.c) ? 1 : -1); } return JSON.stringify(Object.entries(o).sort()); };
const RISK = [[/\beval\s*\(/, 'eval'], [/new\s+Function\b/, 'new Function'], [/dangerouslySetInnerHTML/, 'dangerouslySetInnerHTML'], [/child_process/, 'child_process'], [/\brequire\s*\(/, 'require()'], [/process\.env/, 'process.env'],
  [/document\.write/, 'document.write'], [/<script\b/i, 'a script tag'], [/\bfetch\s*\(/, 'fetch()'], [/XMLHttpRequest/, 'XMLHttpRequest'], [/localStorage|sessionStorage|document\.cookie/, 'browser storage']];

export function checkEdit(file, e) {
  const find = String(e.find ?? '').replace(/\r\n/g, '\n'), repl = String(e.replace ?? '').replace(/\r\n/g, '\n');
  if (!find.trim()) return 'an edit quoted no existing text';
  if (find.length > MAX_FIND || repl.length > MAX_REPLACE) return 'an edit was too large';
  if (find === repl) return null;
  const text = file.lf, n = text.split(find).length - 1;
  if (n !== 1) return n === 0 ? 'quoted text that is not in ' + file.path : 'quoted text that appears ' + n + ' times in ' + file.path;
  for (const [re, name] of RISK) if (re.test(repl) && !re.test(find)) return 'it adds ' + name;
  for (const u of (repl.match(/https?:\/\/[^\s"'`)<>\\]+/g) || [])) if (!text.includes(u) && !find.includes(u)) return 'it adds a link (' + u.slice(0, 60) + ') that the code did not contain';
  return null;
}

export async function draftFix(ctx, { type, hint }) {
  const base = { recipe: { id: 'ai', label: 'AI draft (Groq)' }, needs: [], edits: [], warnings: [], notes: [] };
  if (!ctx.files.length) return { ...base, status: 'none', summary: 'No website code was found for this page, so the AI has nothing to work on.' };
  const files = ctx.files.map((f) => ({ path: f.path, text: f.text, lf: String(f.text).replace(/\r\n/g, '\n'), crlf: /\r\n/.test(f.text) }));
  let budget = TOTAL_CHARS, sent = '';
  for (const f of files) {
    if (budget < 600) break;
    const body = f.lf.slice(0, Math.min(FILE_CHARS, budget)), cut = body.length < f.lf.length;
    sent += '=== FILE: ' + f.path + (cut ? ' (shown only up to this point; do not edit beyond it)' : '') + ' ===\n' + body + '\n\n'; budget -= body.length;
  }
  const user = 'Issue type: ' + clean(type, 200) + '\nPage: ' + (ctx.site ? 'the whole site (layout files)' : ctx.url) + '\nWhat the dashboard found: ' + clean(hint, 1200) + '\n\nFiles:\n\n' + sent;
  const ai = await askJson({ system: SYSTEM, user, maxTokens: 6000, effort: 'medium', temperature: 0.1, timeoutMs: 90000 });

  const summary = clean(ai && ai.summary, 400) || 'The AI did not describe its change.';
  const rawEdits = Array.isArray(ai && ai.edits) ? ai.edits.slice(0, MAX_EDITS + 1) : [];
  if (!rawEdits.length) return { ...base, status: 'none', summary: 'The AI did not propose a change: ' + summary, notes: (Array.isArray(ai && ai.notes) ? ai.notes : []).slice(0, 4).map((n) => clean(n, 200)).filter(Boolean) };
  if (rawEdits.length > MAX_EDITS) return { ...base, status: 'none', summary: 'The AI proposed too many separate changes (more than ' + MAX_EDITS + '). Nothing was prepared.' };

  const cur = new Map(files.map((f) => [f.path, { ...f }]));          // working copy per file, so several edits to one file stack up
  const touched = new Set();
  for (const e of rawEdits) {
    const f = cur.get(String(e && e.path));
    if (!f) return { ...base, status: 'none', summary: 'Rejected: the AI named a file that is not part of this page (' + clean(e && e.path, 80) + '). Nothing was prepared.' };
    const bad = checkEdit(f, e);
    if (bad) return { ...base, status: 'none', summary: 'Rejected: ' + bad + '. Nothing was prepared; try Draft again.' };
    const find = String(e.find).replace(/\r\n/g, '\n'), repl = String(e.replace ?? '').replace(/\r\n/g, '\n');
    if (find !== repl) { f.lf = f.lf.replace(find, () => repl); touched.add(f.path); }
  }
  if (!touched.size) return { ...base, status: 'none', summary: 'The AI proposed no real change.' };
  const edits = [];
  for (const p of touched) {
    const f = cur.get(p), orig = files.find((x) => x.path === p);
    if (net(orig.lf) !== net(f.lf)) return { ...base, status: 'none', summary: 'Rejected: the change would unbalance brackets in ' + p + ', so the file would not compile. Nothing was prepared.' };
    edits.push({ path: p, before: orig.text, after: f.crlf ? f.lf.replace(/\n/g, '\r\n') : f.lf });
  }
  const conf = ['high', 'medium', 'low'].includes(ai.confidence) ? ai.confidence : 'low';
  const warnings = ['Written by an AI model (Groq, ' + cfg.groq.model + '). It has not been compiled or tested. Read every changed line before approving.'];
  if (conf !== 'high') warnings.push('The AI says it is ' + conf + ' confident in this change.');
  return { ...base, status: 'ready', summary, edits, warnings, notes: (Array.isArray(ai.notes) ? ai.notes : []).slice(0, 4).map((n) => clean(n, 200)).filter(Boolean).concat(['After the pull request is opened, check the preview deployment before merging.']) };
}
