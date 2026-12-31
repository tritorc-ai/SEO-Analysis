// Content checker: page reading, the drafts and the route. No network: fetch is replaced with stand-ins for the website and the model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cfg } from '../src/config.js';
import { readPage, basicSuggestions, pageUrl, suggest, resetContentCache, passages, related, factFilter, liveLinks, save, memoryStore, confirmed, previewHtml, mdHtml } from '../src/content.js';
import { scorePage, withDraft } from '../src/score.js';

cfg.siteUrl = 'https://www.example.test';
const HTML = `<html><head><title>Torque Wrench</title></head><body><header><p>Menu text that must not count in the page content at all.</p></header>
<main><h1>Square drive torque wrench</h1><h2>Features</h2><p>A hydraulic torque wrench for flange bolting on pipelines &amp; pressure vessels.</p>
<img src="/_next/image?url=%2Fimg%2Fsquare-drive.png&w=640"><img src="/a.png" alt="">
<form><p>Interested in this? Get in touch with our team about your project today.</p></form></main><footer>Footer</footer></body></html>`;

test('reads only the page content', () => {
  const p = readPage(HTML, 'https://www.example.test/w');
  assert.equal(p.title, 'Torque Wrench');
  assert.equal(p.description, '');
  assert.deepEqual(p.h1, ['Square drive torque wrench']);
  assert.match(p.text, /pipelines & pressure/);
  assert.doesNotMatch(p.text, /Menu|Footer|Get in touch/);
  assert.deepEqual(p.noAlt, ['/img/square-drive.png']);
});

test('without AI only the basics are filled in', () => {
  const out = basicSuggestions(readPage(HTML, 'https://www.example.test/w'));
  assert.match(out.title, /TRITORC$/);
  assert.match(out.description, /^A hydraulic torque wrench/);
  assert.match(out.body, /^# Square drive torque wrench/);
  assert.equal(out.alts[0].src, '/img/square-drive.png');
});

test('only pages of the website can be asked for', () => {
  for (const p of ['https://evil.test/', '//evil.test/x', 'products', '/a b', '/\\evil.test']) assert.throws(() => pageUrl(p), /page address/);
  assert.equal(pageUrl('/products').href, 'https://www.example.test/products');
});

test('a redirect to another website is refused', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
  try { await assert.rejects(suggest({ path: '/w' }), /another website/); }
  finally { globalThis.fetch = real; }
});

test('library sources exclude competitors and third-party books; passages follow the page words', () => {
  const f = factFilter();
  assert.ok(!JSON.stringify(f.$or[0]).includes('Competitors'));
  assert.ok(f.$or[1].name.test('02_On_Site_Machining.pdf') && !f.$or[1].name.test('This-Is-Marketing.pdf'));
  assert.deepEqual(passages('Nothing here\nTube facer for beveling tubes', ['beveling']), ['Nothing here Tube facer for beveling tubes']);
  const pages = { a: { url: '/tube-facer-2', title: 'Tube facer' }, b: { url: '/ae/en/tube-facer', title: 'Tube facer' }, c: { url: '/x', title: 'Other' } };
  assert.deepEqual(related(pages, '/tube-facer-1', ['tube', 'facer']).map((p) => p.url), ['/tube-facer-2']);
});

test('the Claude draft is cleaned and keeps only real links', async () => {
  const real = globalThis.fetch;
  resetContentCache();
  delete process.env.LIBRARY_MONGODB_URI;
  let sent;
  const reply = { keyword: 'torque wrench', title: 'T', description: 'D', slug: 'Torque Wrench!', body: '# W\n\n<script>x</script>See [real](/wrenches) and [made up](/nope).', visuals: ['A photo'], alts: [{ src: '/other.png', alt: 'x' }] };
  globalThis.fetch = async (u, o) => {
    if (!String(u).includes('/v1/messages')) return new Response(HTML, { headers: { 'content-type': 'text/html' } });
    if (!JSON.parse(o.body).output_config.format.schema.properties.body) return new Response('{}', { status: 500 });
    sent = JSON.parse(o.body);
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(reply) }] }));
  };
  try {
    const out = await suggest({ path: '/w', needs: ['thin', 'nonsense'] }, { llm: () => ({ key: 'k', model: 'claude-sonnet-5-5' }), pages: async () => ({ a: { url: '/wrenches', title: 'Torque wrench range' } }) });
    assert.equal(out.source, 'ai');
    const s = out.versions[0].s;
    assert.match(sent.messages[0].content, /audit found: thin\n/);
    assert.equal(out.context, undefined);
    assert.equal(s.slug, 'torque-wrench');
    assert.equal(s.body, '# W\n\nxSee [real](/wrenches) and made up.');
    assert.deepEqual(s.alts, []);
    assert.equal(sent.output_config.format.type, 'json_schema');
    assert.match(sent.messages[0].content, /\/wrenches \| Torque wrench range/);
  } finally { globalThis.fetch = real; }
});

test('unconfirmed figures are not shown', () => {
  const body = '## Specs\n\n| Item | Value |\n|---|---|\n| Range | 102 mm |\n| Weight | [confirm: kg] |\n\nAngles of 15°. [confirm: tool numbers]\n\n## Power\n\n| Item | Value |\n|---|---|\n| Watts | 2000 [confirm: drive] |\n\n## Uses\n\n- Boilers';
  assert.equal(confirmed(body), '## Specs\n\n| Item | Value |\n|---|---|\n| Range | 102 mm |\n\nAngles of 15°.\n\n## Uses\n\n- Boilers');
});

test('a description of the wrong length is rewritten', async () => {
  const real = globalThis.fetch, good = 'd'.repeat(155), title = 't'.repeat(55);
  resetContentCache();
  globalThis.fetch = async (u, o) => {
    if (!String(u).includes('/v1/messages')) return new Response(HTML, { headers: { 'content-type': 'text/html' } });
    const draft = !!JSON.parse(o.body).output_config.format.schema.properties.body;
    const out = draft ? { reply: '', keyword: '', title, description: 'short', slug: '', body: '# W', visuals: [], alts: [] } : { title: '', description: good };
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }] }));
  };
  try {
    const { s } = (await suggest({ path: '/w' }, { llm: () => ({ key: 'k', model: 'm' }) })).versions[0];
    assert.deepEqual([s.title, s.description], [title, good]);
  } finally { globalThis.fetch = real; }
});

test('the page preview drops site scripts and cannot be broken out of', () => {
  const out = previewHtml('<html><head></head><body><main><h1>Old</h1></main><script src="/a.js"></script></body></html>', 'https://www.example.test/w', { title: '<b>', description: 'D', body: '# New\n\nText </script><img src=x>' });
  assert.doesNotMatch(out, /a\.js|<img src=x>/);
  assert.match(out, /<base href="https:\/\/www\.example\.test\/w"/);
  assert.doesNotMatch(out, /Preview only|dashed/);
});

test('links to pages that no longer load are removed', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => new Response('', { status: String(u).endsWith('/gone') ? 404 : 200 });
  try { assert.equal(await liveLinks('See our [old range](/gone) today.\n- [a](/here)\n- [b](/gone)'), 'See our old range today.\n- [a](/here)'); }
  finally { globalThis.fetch = real; }
});

test('drafts are saved and reused; a chat request adds an option, a question only answers; edits are kept', async () => {
  const real = globalThis.fetch, store = memoryStore(), deps = { store, llm: () => ({ key: 'k', model: 'm' }) };
  resetContentCache();
  let asked = 0, next = { reply: '', title: 'First', body: '# One' };
  globalThis.fetch = async (u, o) => {
    if (!String(u).includes('/v1/messages')) return new Response(HTML, { headers: { 'content-type': 'text/html' } });
    if (!JSON.parse(o.body).output_config.format.schema.properties.body) return new Response('{}', { status: 500 });
    asked++;
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ keyword: '', description: '', slug: '', visuals: [], alts: [], ...next }) }] }));
  };
  try {
    await suggest({ path: '/w' }, deps);
    assert.equal((await suggest({ path: '/w' }, deps)).versions.length, 1);
    assert.equal(asked, 1);
    next = { reply: 'Made it shorter.', title: 'Second', body: '# Two' };
    const two = await suggest({ path: '/w', instruction: 'shorter', version: 1 }, deps);
    assert.deepEqual(two.versions.map((v) => v.s.title), ['First', 'Second']);
    next = { reply: 'It names the drive.', title: '', body: '' };
    const three = await suggest({ path: '/w', instruction: 'why this title?', version: 2 }, deps);
    assert.equal(three.versions.length, 2);
    assert.equal(three.chat.at(-1).text, 'It names the drive.');
    assert.deepEqual(await save({ path: '/w', version: 2, fields: { title: 'Mine', other: 'x' } }, deps), { saved: true });
    assert.equal((await suggest({ path: '/w' }, deps)).versions[1].s.title, 'Mine');
    assert.deepEqual(await store.paths(), ['/w']);
    assert.equal(asked, 3);
  } finally { globalThis.fetch = real; }
});

test('the page score follows the crawler rules, repeats exactly, and credits only what the draft adds', () => {
  const nav = '<header><nav>' + [1, 2, 3, 4, 5, 6].map((i) => `<a href="/p${i}">Page ${i}</a>`).join('') + '</nav></header>';
  const html = '<html lang="en"><head><title>Facer</title></head><body>' + nav + '<main><h1>Facer</h1><p>Old short text.</p><img src="/a.jpg"></main></body></html>';
  const url = 'https://www.tritorc.com/facer', now = scorePage(html, url);
  assert.deepEqual(scorePage(html, url), now);
  assert.equal(now.chk.links, 0.72); // 6 of 10 links, all named
  assert.equal(now.chk.meta, 0.3);
  assert.equal(now.chk.crawl, 0.8); // no canonical
  const s = { title: 'Tube Facer TFM for Boiler and Exchanger Tubes | TRITORC', description: 'd'.repeat(155), alts: [{ src: '/a.jpg', alt: 'Tube facer' }] };
  const after = scorePage(withDraft(html, s, mdHtml('# Tube Facer\n\n## What it does\n\nSee the [beveller](/p7).', '')), url);
  assert.equal(after.chk.meta, 0.9); // the viewport tag is still missing
  assert.ok(after.chk.content > now.chk.content && after.chk.links > now.chk.links && after.chk.other > now.chk.other);
  assert.equal(after.chk.schema, 0); // the text brings no structured data
  assert.ok(!withDraft(html, s, '<p>new</p>').includes('Old short text'));
});
