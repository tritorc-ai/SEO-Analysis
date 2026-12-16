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
const pending = new Map();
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

// Standard steps for the crawler's issue types. Used when Groq is not available, so the Fix panel always has steps to show.
const B = (why, steps, where, done) => ({ why, steps, where, done });
const BUILTIN = [
  [/ai crawlers/i, B('If robots.txt blocks AI crawlers, tools like ChatGPT and Perplexity cannot read your pages to quote them.', ['Open the robots.txt of the site and find the bots it blocks (GPTBot, Google-Extended, PerplexityBot, ClaudeBot and similar).', 'Decide if you want AI tools to read and cite TRITORC pages. For most B2B sites the answer is yes.', 'Remove the "Disallow: /" line for the bots you want to allow, or add an Allow rule for them.', 'Publish and open yoursite/robots.txt to check the change is live.'], 'robots.txt (Next.js app/robots.ts or the public folder)', 'robots.txt no longer blocks the AI crawlers you chose to allow.')],
  [/llms\.txt/i, B('llms.txt is a short guide that tells AI tools which pages matter most.', ['Create a plain text file called llms.txt.', 'Start with the company name and one line about what TRITORC does.', 'List your most important pages (products, services, about, contact) with a one-line description each.', 'Put it at the root of the site so it opens at yoursite/llms.txt, then publish.'], 'Public folder of the website', 'yoursite/llms.txt opens and lists your key pages.')],
  [/not reachable/i, B('If the crawler cannot open the page, Google cannot either.', ['Open the page address in a browser and note the error (404, 500 or blank).', 'If the page was removed on purpose, add a 301 redirect to the closest live page, or remove it from the sitemap.', 'If it should exist, fix the route or the CMS entry so it returns a normal page.', 'Re-crawl and check the page now returns status 200.'], 'Browser, Next.js routes or redirects config, CMS', 'The page opens normally and the crawler reads it.')],
  [/noindex/i, B('A noindex tag keeps the page out of Google search.', ['Decide if this page should appear in Google.', 'If yes, remove the noindex robots setting from the page metadata (or the CMS SEO field).', 'Check the X-Robots-Tag header is not adding it either.', 'Re-crawl and confirm the page no longer says noindex.'], 'Page metadata or CMS SEO fields, view source', 'View source shows no noindex.')],
  [/missing title/i, B('The title is the headline shown in Google results.', ['Open the page metadata (or the CMS SEO title field).', 'Write a unique title of 30 to 65 characters with the main keyword near the start.', 'Save and publish.', 'View source and check the title tag is there.'], 'Page metadata in code or CMS SEO fields', 'View source shows one title tag with your text.')],
  [/title length/i, B('Titles that are too short or too long get rewritten or cut off in Google.', ['Open the page title in the metadata or CMS.', 'Rewrite it to 30 to 65 characters and keep the main keyword near the start.', 'Save and publish, then check it in view source.'], 'Page metadata in code or CMS SEO fields', 'The title is between 30 and 65 characters.')],
  [/duplicate title/i, B('Pages with the same title compete with each other in Google.', ['Find the other pages that share this title.', 'Give each page its own title that says what is special about that page.', 'If the title comes from a shared layout, set a page-level title instead.', 'Re-crawl and check the duplicate is gone.'], 'Page metadata, layout file, CMS', 'No other page uses the same title.')],
  [/missing meta description/i, B('A good description makes people more likely to click your result.', ['Open the page metadata (or the CMS SEO description field).', 'Write a unique summary of 70 to 160 characters that says what the visitor gets.', 'Save and publish, then check view source for the meta description tag.'], 'Page metadata in code or CMS SEO fields', 'View source shows a meta description with your text.')],
  [/meta description length/i, B('Descriptions that are too short or too long are cut or replaced by Google.', ['Open the page meta description.', 'Rewrite it to 70 to 160 characters.', 'Save and publish, then check view source.'], 'Page metadata in code or CMS SEO fields', 'The description is between 70 and 160 characters.')],
  [/missing h1/i, B('The H1 tells Google and visitors what the page is about.', ['Open the page template or CMS entry.', 'Add one clear main heading that describes the page.', 'Make sure it is marked as an H1, not just big text.', 'View source and check there is exactly one h1.'], 'Page component or CMS content', 'View source shows exactly one h1.')],
  [/multiple h1/i, B('A page should have only one main heading.', ['View source and list every h1 on the page.', 'Keep the one that describes the page.', 'Change the others to h2 or h3.', 'Re-crawl and check there is one h1.'], 'Page component or CMS content', 'View source shows exactly one h1.')],
  [/thin content/i, B('Very short pages are less likely to rank.', ['Check what a visitor would want to know on this page.', 'Add useful text: what it is, who it is for, key specs, questions and answers.', 'Aim for 300 words or more of real content, not filler.', 'Publish and re-crawl to check the word count.'], 'CMS content or page component', 'The page has more than 300 words of useful text.')],
  [/missing canonical/i, B('The canonical tag tells Google which address is the main one.', ['Open the page metadata.', 'Set the canonical to the full, final address of this page (https, correct host, no extra parameters).', 'Save and publish, then check view source for the canonical link.'], 'Page metadata (alternates.canonical in Next.js)', 'View source shows a canonical link to this page.')],
  [/canonical host/i, B('Using both www and non-www splits ranking between two versions.', ['Decide which version is main (www or non-www).', 'Set the canonical and the sitemap to that one host.', 'Redirect the other host to it with a 301.', 'Re-crawl and check the host matches.'], 'Page metadata, redirects config, hosting or DNS', 'The canonical host matches the address the site is served on.')],
  [/canonical points/i, B('If the canonical points to another address, Google may drop this page.', ['Open the canonical tag in view source and see where it points.', 'If this page should rank, change the canonical to its own address.', 'If it is a true duplicate, keep it and make sure the other page is the one you want to rank.', 'Re-crawl and check.'], 'Page metadata (alternates.canonical in Next.js)', 'The canonical points to the right page.')],
  [/redirect/i, B('Redirects slow the page and weaken links to the old address.', ['Find which links or the sitemap still use the old address.', 'Update them to the final address.', 'Keep the redirect for old links from other sites.', 'Re-crawl and check the page returns 200 directly.'], 'Menu, internal links, sitemap, redirects config', 'Links point straight to the final address.')],
  [/alt/i, B('Alt text lets Google and screen readers understand images.', ['Open the images listed on the page.', 'Add a short description of what the image shows to each one (not stuffed with keywords).', 'For purely decorative images, set an empty alt.', 'Publish and re-crawl.'], 'CMS media library or the image component', 'Every image has alt text.')],
  [/structured data|json-?ld/i, B('Structured data helps Google understand the page and can show extra details in results.', ['Pick the type that fits (Organization, Product, Article or FAQ).', 'Add a JSON-LD script with the real details from the page.', 'Test it with Google Rich Results Test.', 'Publish and re-crawl.'], 'Page component, Google Rich Results Test', 'The test passes with no errors.')],
  [/internal links/i, B('Links between your pages help Google and visitors find more of the site.', ['List 3 to 5 related pages (products, services, blog posts).', 'Add natural links to them in the page text or a related section.', 'Use clear link text, not "click here".', 'Publish and re-crawl.'], 'CMS content or page component', 'The page links to several related pages.')],
  [/slow/i, B('A slow server makes the page slower for visitors and for Google.', ['Check the page speed in PageSpeed Insights.', 'Turn on caching or static generation for this page.', 'Check heavy database or API calls on the page and trim them.', 'Re-crawl and check the response time.'], 'Hosting, Next.js caching, PageSpeed Insights', 'The server answers in under 1 second.')],
  [/lang/i, B('The language attribute helps Google show the page to the right people.', ['Open the root layout.', 'Set the lang attribute on the html tag (for example en, or en-IN).', 'Publish and check view source.'], 'Root layout (app/layout.tsx)', 'The html tag has a lang attribute.')]
];
const generic = (title) => B('Finishing this keeps the site healthy for Google and for visitors.', ['Open the item "' + title.slice(0, 120) + '" and read what it asks for.', 'Find where it is set up: the website code, the CMS, or an account or tool.', 'Make the change and save or publish it.', 'Check it worked (view the page, or open the tool and look), then tick it as done.'], 'Website code, CMS or the tool named in the item', 'You can see the change working.');
const builtin = (title) => { const m = BUILTIN.find((x) => x[0].test(title)); return m ? m[1] : generic(title); };

// { id, title, section, site, evidence, url, kind: 'issue'|undefined, cacheOnly } -> { why, steps, where, done, cached } or { steps: null } when cacheOnly and nothing is saved yet
export async function getSteps(b) {
  const title = clean(b && b.title, 220);
  if (title.length < 4) throw bad('A parameter name is required.');
  const issue = b.kind === 'issue';
  const key = crypto.createHash('sha1').update((issue ? 'issue|' : '') + title.toLowerCase()).digest('hex').slice(0, 16);
  load();
  const hit = mem.get(key);
  if (hit) return { ...hit.v, cached: true, source: 'groq' };
  if (b.cacheOnly) return { steps: null };
  // Two people asking for the same new item at the same moment share ONE Groq call.
  if (pending.has(key)) return pending.get(key);
  const run = fresh(b, title, issue, key).finally(() => pending.delete(key));
  pending.set(key, run);
  return run;
}

async function fresh(b, title, issue, key) {
  const user = (issue ? 'Crawler issue' : 'Checklist item') + (b.id ? ' ' + clean(b.id, 12) : '') + ': ' + title + '\nSection: ' + (clean(b.section, 60) || 'SEO') + '\nScope: ' + (b.site ? 'the whole website' : 'one page' + (clean(b.url, 200) ? ' (' + clean(b.url, 200) + ')' : '')) + '\nWhat the dashboard currently sees: ' + (clean(b.evidence, 300) || 'no data for this item');
  let ai;
  try { ai = await askJson({ system: issue ? SYSTEM + ISSUE : SYSTEM, user, maxTokens: 3500, effort: 'low', temperature: 0.3, timeoutMs: 60000 }); }
  catch (e) { const f = issue && builtin(title); if (f) return { ...f, cached: false, source: 'builtin', groqDown: true, note: e.message }; throw e; }
  const steps = (Array.isArray(ai && ai.steps) ? ai.steps : []).map((s) => clean(s, 260)).filter((s) => s.length > 3).slice(0, 8);
  if (steps.length < 2) { const f = issue && builtin(title); if (f) return { ...f, cached: false, source: 'builtin', groqDown: true, note: 'Groq did not return usable steps.' }; throw bad('The AI did not return usable steps. Try again.', 502); }
  const v = { why: clean(ai.why, 260), steps, where: clean(ai.where, 180), done: clean(ai.done, 260) };
  mem.set(key, { at: new Date().toISOString(), title, v }); save();
  return { ...v, cached: false, source: 'groq' };
}
