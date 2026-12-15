// Dry-run GitHub for testing the fix review on your own PC. READS are forwarded to the real GitHub API (using GITHUB_TOKEN);
// WRITES (new branch, file commits, pull request) are NOT sent anywhere: they are accepted and printed here, so you can see exactly
// what an approval would do without touching the website repository.
//
//   1. node --env-file=.env backend/tools/dry-run-github.mjs            (leave it running)
//   2. in backend/.env set:  GITHUB_API=http://127.0.0.1:8791   GITHUB_WRITE_TOKEN=dry-run   FIX_ADMIN_KEY=<any key you choose>
//   3. start the backend as usual (npm start in backend/)
// Remove GITHUB_API (and use a real GITHUB_WRITE_TOKEN) when you want real pull requests.
import http from 'node:http';

const PORT = Number(process.env.DRYRUN_PORT) || 8791, TOKEN = process.env.GITHUB_TOKEN, REAL = 'https://api.github.com';
if (!TOKEN) { console.error('GITHUB_TOKEN is not set: reads cannot be forwarded to GitHub.'); process.exit(1); }
let seq = 0;
const note = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.method === 'GET') {
    const r = await fetch(REAL + req.url, { headers: { Authorization: 'Bearer ' + TOKEN, Accept: req.headers.accept || 'application/vnd.github+json', 'User-Agent': 'tritorc-seo-dryrun', 'X-GitHub-Api-Version': '2022-11-28' } });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  const body = raw ? JSON.parse(raw) : {}, m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(req.url.split('?')[0]) || [];
  if (req.method === 'POST' && m[2] === 'git/refs') { note('DRY RUN  would create branch', body.ref, 'from', String(body.sha).slice(0, 8)); return send(201, { ref: body.ref }); }
  if (req.method === 'PUT' && m[2]?.startsWith('contents/')) { note('DRY RUN  would commit', decodeURIComponent(m[2].slice(9)), `(${Buffer.from(body.content, 'base64').length} bytes) to branch`, body.branch, '-', body.message); return send(200, { content: { path: m[2].slice(9) } }); }
  if (req.method === 'POST' && m[2] === 'pulls') { ++seq; note('DRY RUN  would open PR:', body.title, `(${body.head} -> ${body.base})`); return send(201, { number: 0, html_url: `https://github.com/${m[1]}/pulls?dry-run=1` }); }   // number 0 + dry-run=1: not a real PR, the dashboard labels it as a dry run
  if (req.method === 'DELETE') { note('DRY RUN  would delete', req.url); return send(204, {}); }
  note('DRY RUN  unhandled', req.method, req.url); send(404, { message: 'dry-run: not handled' });
}).listen(PORT, '127.0.0.1', () => note(`Dry-run GitHub on http://127.0.0.1:${PORT}: reads go to the real GitHub, writes are only printed here.`));
