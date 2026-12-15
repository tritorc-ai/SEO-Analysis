// Small, dependency-free helpers the fix recipes use: a JS/TSX-aware scanner (so braces inside strings and comments are ignored)
// and a line diff for the review panel.

// ---- scanner ----------------------------------------------------------------------------------------------------------
// Returns the structural characters ( ) [ ] { } , that are real code (not inside a string, template text or comment), each with its
// nesting depth. For an opening bracket d is the depth before it, for a closing bracket the depth after it, so a pair has equal d.
export function codeChars(text, from = 0, to = text.length) {
  const out = [], stack = [];
  let i = from, depth = 0;
  while (i < to) {
    const c = text[i], top = stack[stack.length - 1];
    if (top === 't') {                                   // inside template-literal text
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { stack.pop(); i++; continue; }
      if (c === '$' && text[i + 1] === '{') { stack.push('$'); out.push({ i: i + 1, c: '{', d: depth++ }); i += 2; continue; }
      i++; continue;
    }
    if (c === '/' && text[i + 1] === '/') { while (i < to && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? to : e + 2; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < to && text[j] !== c && text[j] !== '\n') { if (text[j] === '\\') j++; j++; } i = j + 1; continue; }
    if (c === '`') { stack.push('t'); i++; continue; }
    if (c === '{') { stack.push('{'); out.push({ i, c, d: depth++ }); i++; continue; }
    if (c === '(' || c === '[') { out.push({ i, c, d: depth++ }); i++; continue; }
    if (c === '}') { const p = stack.pop(); out.push({ i, c, d: --depth }); i++; void p; continue; }
    if (c === ')' || c === ']') { out.push({ i, c, d: --depth }); i++; continue; }
    if (c === ',') { out.push({ i, c, d: depth }); i++; continue; }
    i++;
  }
  return out;
}

// Index of the bracket that closes the one at `open`, or -1.
export function matchClose(text, open) {
  const items = codeChars(text, open);
  if (!items.length || items[0].i !== open) return -1;
  const d0 = items[0].d;
  for (let k = 1; k < items.length; k++) if (/[)}\]]/.test(items[k].c) && items[k].d === d0) return items[k].i;
  return -1;
}

// Top-level properties of the object literal between `open` ({) and `close` (}).
export function topProps(text, open, close) {
  const items = codeChars(text, open + 1, close);
  const cuts = [open + 1];
  for (const it of items) if (it.c === ',' && it.d === 0) cuts.push(it.i + 1);
  cuts.push(close);
  const props = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    let s = cuts[k], e = cuts[k + 1] - (k < cuts.length - 2 ? 1 : 0);
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (s >= e) continue;
    const seg = text.slice(s, e);
    if (seg.startsWith('...')) { props.push({ spread: true, s, e }); continue; }
    const m = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*:\s*/.exec(seg);
    if (m) props.push({ key: m[1] || m[2] || m[3], s, e, vs: s + m[0].length, ve: e });
    else props.push({ key: /^[A-Za-z_$][\w$]*$/.test(seg) ? seg : null, shorthand: true, s, e });
  }
  return props;
}

const STRING_RE = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`$\\]*`)$/;
export const isStringLiteral = (v) => STRING_RE.test(v.trim());
export function stringValue(v) {
  const t = v.trim(), q = t[0], body = t.slice(1, -1);
  return q === '`' ? body : body.replace(/\\(["'\\nrt])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c));
}
export const lit = (s) => JSON.stringify(String(s));   // a safe double-quoted JS string literal, whatever the user typed

// The tag that starts at text[lt] === '<': returns { name, end (index after '>'), selfClosing, src }.
export function tagAt(text, lt) {
  const m = /^<([A-Za-z][\w.]*)/.exec(text.slice(lt, lt + 80));
  if (!m) return null;
  let i = lt + m[0].length;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") { let j = i + 1; while (j < text.length && text[j] !== c) j++; i = j + 1; continue; }
    if (c === '{') { const e = matchClose(text, i); if (e < 0) return null; i = e + 1; continue; }
    if (c === '>') return { name: m[1], start: lt, end: i + 1, selfClosing: text[i - 1] === '/' };
    i++;
  }
  return null;
}

export const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
export const indentAt = (text, idx) => { const ls = text.lastIndexOf('\n', idx - 1) + 1; return /^[ \t]*/.exec(text.slice(ls))[0]; };

// ---- line endings: patch on "\n" text, write back with the file's own style ----------------------------------------------
export function withEol(text, fn) {
  const bom = text.charCodeAt(0) === 0xFEFF ? '\uFEFF' : '', t = bom ? text.slice(1) : text, eol = t.includes('\r\n') ? '\r\n' : '\n';
  const out = fn(eol === '\r\n' ? t.replace(/\r\n/g, '\n') : t);
  return out == null ? null : bom + (eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out);
}

// ---- diff -------------------------------------------------------------------------------------------------------------
// Line diff (common head/tail trimmed, then LCS on the middle). Returns unified-style hunks with 3 lines of context.
export function lineDiff(before, after, ctx = 3) {
  const a = before.split(/\r?\n/), b = after.split(/\r?\n/);
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const am = a.slice(p, a.length - s), bm = b.slice(p, b.length - s);
  const ops = [];
  for (let k = 0; k < p; k++) ops.push({ t: ' ', s: a[k] });
  if (am.length * bm.length > 4_000_000) { am.forEach((x) => ops.push({ t: '-', s: x })); bm.forEach((x) => ops.push({ t: '+', s: x })); }
  else {
    const n = am.length, m = bm.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = am[i] === bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) { if (am[i] === bm[j]) { ops.push({ t: ' ', s: am[i] }); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) ops.push({ t: '-', s: am[i++] }); else ops.push({ t: '+', s: bm[j++] }); }
    while (i < n) ops.push({ t: '-', s: am[i++] });
    while (j < m) ops.push({ t: '+', s: bm[j++] });
  }
  for (let k = a.length - s; k < a.length; k++) ops.push({ t: ' ', s: a[k] });
  let o = 0, nn = 0;
  for (const op of ops) { op.o = op.t === '+' ? null : ++o; op.n = op.t === '-' ? null : ++nn; }
  const changed = ops.map((x, k) => (x.t !== ' ' ? k : -1)).filter((k) => k >= 0);
  const hunks = [];
  let cur = null;
  for (const k of changed) {
    const from = Math.max(0, k - ctx), to = Math.min(ops.length - 1, k + ctx);
    if (cur && from <= cur.to + 1) cur.to = to; else { cur = { from, to }; hunks.push(cur); }
  }
  const stats = { add: ops.filter((x) => x.t === '+').length, del: ops.filter((x) => x.t === '-').length };
  return { hunks: hunks.map((h) => ({ oldStart: ops[h.from].o ?? ops[h.from].n, newStart: ops[h.from].n ?? ops[h.from].o, lines: ops.slice(h.from, h.to + 1) })), stats };
}
