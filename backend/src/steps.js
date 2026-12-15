// "How to do this" steps for SEO checklist parameters that are not website code (an account, a tool, content or hosting work).
// Written by Groq once per parameter and saved, so the whole team sees the same steps and each parameter costs at most one AI call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cfg } from './config.js';
import { askJson } from './llm.js';

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const bad = (m, status = 400) => Object.assign(new Error(m), { own: true, status });
const mem = new Map();
let loaded = false;

function load() {
  if (loaded) return; loaded = true;
  const f = cfg.groq.stepsFile; if (!f) return;
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) mem.set(k, v); } catch { /* no file yet */ }
}
function save() {
  const f = cfg.groq.stepsFile; if (!f) return;
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(Object.fromEntries(mem))); } catch { /* still cached in memory */ }
}
export const resetSteps = () => { mem.clear(); loaded = true; };

const SYSTEM = `You are a senior SEO consultant helping a small marketing team at TRITORC (an industrial bolting, torque, tensioning and hot-tapping tools manufacturer; website tritorc.com on Next.js; teams in India and the UAE) finish ONE item of their SEO checklist.
Reply with exactly one JSON object and nothing else:
{"why": "one sentence on why this matters for TRITORC", "steps": ["4 to 8 short, ordered, concrete steps, each starting with a verb"], "where": "the tools or places to do it, short", "done": "one sentence: how to know it is finished"}
Rules: be specific to this item and to an industrial B2B manufacturer. Name real tools and menu paths only when you are sure of them. Never invent account names, IDs, prices or facts about TRITORC. Plain English, no filler, no marketing talk.`;

const ISSUE = ` This item is a problem a crawler found on one page of the TRITORC website. The site is a Next.js (App Router) website with a Strapi CMS. Write the steps for a web developer or content editor: where to look (page metadata, a component, the CMS entry), what to change, and how to confirm it is fixed (view source, re-crawl). Do not invent file names, paths or code you have not been shown. The steps are general for this issue type.`;

// { id, title, section, site, evidence, url, kind: 'issue'|undefined, cacheOnly } -> { why, steps, where, done, cached } or { steps: null } when cacheOnly and nothing is saved yet
export async function getSteps(b) {
  const title = clean(b && b.title, 220);
  if (title.length < 4) throw bad('A parameter name is required.');
  const issue = b.kind === 'issue';
  const key = crypto.createHash('sha1').update((issue ? 'issue|' : '') + title.toLowerCase()).digest('hex').slice(0, 16);
  load();
  const hit = mem.get(key);
  if (hit) return { ...hit.v, cached: true };
  if (b.cacheOnly) return { steps: null };
  const user = (issue ? 'Crawler issue' : 'Checklist item') + (b.id ? ' ' + clean(b.id, 12) : '') + ': ' + title + '\nSection: ' + (clean(b.section, 60) || 'SEO') + '\nScope: ' + (b.site ? 'the whole website' : 'one page' + (clean(b.url, 200) ? ' (' + clean(b.url, 200) + ')' : '')) + '\nWhat the dashboard currently sees: ' + (clean(b.evidence, 300) || 'no data for this item');
  const ai = await askJson({ system: issue ? SYSTEM + ISSUE : SYSTEM, user, maxTokens: 3500, effort: 'low', temperature: 0.3, timeoutMs: 60000 });
  const steps = (Array.isArray(ai && ai.steps) ? ai.steps : []).map((s) => clean(s, 260)).filter((s) => s.length > 3).slice(0, 8);
  if (steps.length < 2) throw bad('The AI did not return usable steps. Try again.', 502);
  const v = { why: clean(ai.why, 260), steps, where: clean(ai.where, 180), done: clean(ai.done, 260) };
  mem.set(key, { at: new Date().toISOString(), title, v }); save();
  return { ...v, cached: false };
}
