// One place that talks to Groq (OpenAI-compatible chat API) and enforces the daily call cap, so keyword suggestions and AI fix drafts share it.
// The key is read from cfg.groq (GROQ_API_KEY in backend/.env) and is only ever sent to the Groq endpoint.
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

let mem = { d: '', n: 0 };
const today = () => new Date().toISOString().slice(0, 10);

export function used(g = cfg.groq) {
  let n = mem.d === today() ? mem.n : 0;
  if (g.usageFile) { try { const j = JSON.parse(fs.readFileSync(g.usageFile, 'utf8')); if (j.day === today()) n = Math.max(n, j.n); } catch { /* no file yet */ } }
  return n;
}
export function bump(g = cfg.groq) {
  const n = used(g) + 1; mem = { d: today(), n };
  if (g.usageFile) { try { fs.mkdirSync(path.dirname(g.usageFile), { recursive: true }); fs.writeFileSync(g.usageFile, JSON.stringify({ day: today(), n })); } catch { /* counting still works in memory */ } }
  return n;
}
export const resetUsage = () => { mem = { d: '', n: 0 }; };

const fail = (message, status = 502) => Object.assign(new Error(message), { own: true, status });

// Sends one system + user prompt, expects one JSON object back. Counts as one call against the daily limit (also when it fails).
export async function askJson({ system, user, maxTokens = 4000, effort = 'medium', temperature = 0.2, timeoutMs = 60000 }) {
  const g = cfg.groq;
  if (!g.key) throw fail('Groq is not set up. Add GROQ_API_KEY to backend/.env.', 503);
  if (used(g) >= (g.limit ?? Infinity)) throw fail('Daily Groq limit reached (' + g.limit + ' calls; change GROQ_DAILY_LIMIT in backend/.env). Try again tomorrow.', 429);
  bump(g);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(g.api.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + g.key },
      body: JSON.stringify({
        model: g.model, temperature, max_tokens: maxTokens, response_format: { type: 'json_object' }, ...(/gpt-oss/.test(g.model) ? { reasoning_effort: effort } : {}),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
      })
    });
  } catch (e) { throw fail(e.name === 'AbortError' ? 'Groq did not answer in ' + Math.round(timeoutMs / 1000) + ' seconds.' : 'Could not reach Groq.'); }
  finally { clearTimeout(timer); }
  if (r.status === 401 || r.status === 403) throw fail('Groq rejected the API key. Check GROQ_API_KEY in backend/.env.');
  if (r.status === 429) throw fail('Groq rate limit reached. Wait a minute and try again.', 429);
  if (r.status === 413) throw fail('This request is too large for your Groq plan. Try a smaller page.', 413);
  if (!r.ok) {
    const body = await r.json().catch(() => null), why = body && body.error && String(body.error.message || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, 160);
    throw fail('Groq returned an error (' + r.status + ')' + (why ? ': ' + why : '') + '. If the model is unavailable, change GROQ_MODEL in backend/.env.');
  }
  const j = await r.json().catch(() => null);
  try { return JSON.parse(j.choices[0].message.content); } catch { throw fail('Groq did not return a usable answer. Try again.'); }
}
