// Turns an approved fix into a pull request on the website repository. It NEVER commits to the base branch:
// it creates a new branch, commits the stored file changes there, and opens a PR for the team to merge.
// Needs GITHUB_WRITE_TOKEN (Contents: write + Pull requests: write on the website repo). The read-only GITHUB_TOKEN is never used to write.
import { cfg, log } from '../config.js';

const API = process.env.GITHUB_API || 'https://api.github.com';
export const canApply = () => !!cfg.github.writeToken;
export class StaleError extends Error {}

async function gw(method, path, body) {
  const r = await fetch(API + path, {
    method, signal: AbortSignal.timeout(25_000),
    headers: { Authorization: 'Bearer ' + cfg.github.writeToken, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tritorc-seo-dashboard', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(r.status === 401 || r.status === 403 ? 'GitHub refused the write token (it needs Contents and Pull requests write access to ' + cfg.github.repo + ')' : `GitHub ${method} ${path.split('?')[0]} failed: ${j.message || r.status}`), { status: r.status });
  return j;
}
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

export async function applyFix(rec) {
  const { repo, branch: base } = cfg.github, id = rec.id.toLowerCase(), head = `seo-fix/${id}`;
  if (head === base || !/^seo-fix\/fx-[0-9a-f]{6}$/.test(head)) throw new Error('Refusing to use branch name ' + head);
  const baseSha = (await gw('GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`)).object.sha;

  // 1. nothing may have changed since the person reviewed the diff
  const current = [];
  for (const e of rec.edits) {
    const f = await gw('GET', `/repos/${repo}/contents/${enc(e.path)}?ref=${baseSha}`);
    const text = Buffer.from(f.content, 'base64').toString('utf8');
    if (text !== e.before) throw new StaleError(`${e.path} changed on ${base} after this fix was reviewed. Prepare the fix again so the diff is current.`);
    current.push({ path: e.path, sha: f.sha });
  }

  // 2. new branch, one commit per file, then the PR
  await gw('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${head}`, sha: baseSha });
  try {
    for (const [k, e] of rec.edits.entries()) {
      await gw('PUT', `/repos/${repo}/contents/${enc(e.path)}`, { message: `SEO fix ${rec.id}: ${rec.recipe.label} (${rec.ctx.site ? 'site-wide' : rec.ctx.url})`, content: Buffer.from(e.after, 'utf8').toString('base64'), branch: head, sha: current[k].sha });
    }
    const body = [
      `Prepared in the SEO dashboard and approved by an admin. **Review the diff before merging; nothing is deployed until you merge.**`, '',
      `- Request: ${rec.id}`, `- Issue: ${rec.ctx.type}`, `- Page: ${rec.ctx.site ? 'site-wide' : rec.ctx.url}`, `- Prepared by: ${rec.by}`, `- Fix: ${rec.summary}`,
      ...(rec.warnings?.length ? ['', 'Warnings shown at review:', ...rec.warnings.map((w) => '- ' + w)] : [])
    ].join('\n');
    const pr = await gw('POST', `/repos/${repo}/pulls`, { title: `SEO fix: ${rec.recipe.label} on ${rec.ctx.site ? 'site-wide' : rec.ctx.url}`.slice(0, 200), head, base, body });
    return { branch: head, number: pr.number, url: pr.html_url, baseSha };
  } catch (e) {
    try { await gw('DELETE', `/repos/${repo}/git/refs/heads/${head}`); } catch (d) { log('fix cleanup failed:', d.message); }
    throw e;
  }
}
