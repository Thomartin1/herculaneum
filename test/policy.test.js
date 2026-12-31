// Every HTML page carries the page policy, with a fresh nonce that its own scripts use and no inline handler attributes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { parse } from 'parse5';
import { boot } from './helpers.js';
import { stripHintLinks } from '../src/ui.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const all = (n, out = []) => { if (n.tagName) out.push(n); for (const c of [...(n.childNodes ?? []), ...(n.content ? [n.content] : [])]) all(c, out); return out; };
const attr = (n, k) => n.attrs.find((a) => a.name === k)?.value;
// What Chrome 152, Chrome 151, Edge 152 and Firefox/Safari (no hint at all) send. Brands copied from real Sec-CH-UA values.
const CHROME_152 = '"Chromium";v="152", "Google Chrome";v="152", "Not?A_Brand";v="99"';
const FRAMED = { 'sec-fetch-dest': 'iframe' };
const CHROME_151 = '"Chromium";v="151", "Google Chrome";v="151", "Not?A_Brand";v="99"';
const EDGE_153 = '"Not;A=Brand";v="8", "Chromium";v="153", "Microsoft Edge";v="153"';
const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));

test('every HTML page carries the page policy and a nonce its scripts use, with no inline handlers', async () => {
  const s = await boot({ HERC_OPERATOR: 'Acme', HERC_CONTACT: 'x@acme.com' });
  try {
    const r0 = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'ana@example.com' }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<p>hi</p>' });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const pages = { home: ['/', cookie], viewer: [`/d/${made.body.id}`, cookie], account: ['/account', cookie], workspaces: ['/workspaces', cookie], device: ['/device', cookie],
      'sign-in': ['/login', ''], 'link confirm': ['/login/link', ''], share: [new URL(link).pathname, ''], terms: ['/terms', ''], privacy: ['/privacy', ''] };
    const nonces = new Set();
    for (const [name, [p, ck]] of Object.entries(pages)) {
      const res = await fetch(s.base + p, { headers: ck ? { cookie: ck } : {} });
      assert.equal(res.status, 200, name);
      const d = directives(res.headers.get('content-security-policy'));
      const frames = name === 'viewer' || name === 'share' || name === 'home' ? "'self'" : "'none'"; // a page that shows a document may frame our own address, and Home opens a document in place
      for (const k of ['frame-src', 'child-src']) assert.equal(d[k], frames, `${name} ${k}`);
      for (const k of ['object-src', 'base-uri']) assert.equal(d[k], "'none'", `${name} ${k}`);
      assert.equal(d['default-src'], "'self'", name); assert.equal(d['form-action'], "'self'", name); assert.equal(d['frame-ancestors'], "'none'", name);
      const nonce = /^'nonce-([A-Za-z0-9+/=]{22,})'$/.exec(d['script-src'])?.[1];
      assert.ok(nonce, `${name} script-src is only a nonce: ${d['script-src']}`);
      nonces.add(nonce);
      const els = all(parse(await res.text()));
      for (const el of els) assert.deepEqual(el.attrs.filter((a) => /^on/i.test(a.name)), [], `${name}: <${el.tagName}> has an inline handler`);
      for (const sc of els.filter((n) => n.tagName === 'script' && attr(n, 'type') !== 'application/json')) assert.equal(attr(sc, 'nonce'), nonce, `${name}: a script without the response's nonce`);
    }
    assert.equal(nonces.size, Object.keys(pages).length, 'every response gets its own nonce');
  } finally { s.close(); }
});

test('a document is served from its own address, sealed by its own policy, only to people who may read it', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<p onclick="go()">hi</p><script>var a = 1;</script>' });
    const r0 = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'ana@example.com' }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const res = await fetch(`${s.base}/frame/${made.body.id}`, { headers: { cookie, 'sec-ch-ua': CHROME_152, 'sec-fetch-dest': 'iframe' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('vary'), 'Sec-CH-UA, User-Agent, Sec-Fetch-Dest');
    assert.equal(res.headers.get('x-dns-prefetch-control'), null, 'Chrome 152 keeps today\'s policy');
    const d = directives(res.headers.get('content-security-policy'));
    assert.equal(d['script-src'], "'unsafe-inline'");
    for (const k of ['default-src']) assert.equal(d[k], "'none'");
    for (const k of ['connect-src', 'form-action', 'frame-src', 'base-uri']) assert.equal(d[k], "'none'", k);
    assert.equal(d['frame-ancestors'], "'self'");
    assert.equal(d.sandbox, 'allow-scripts', 'opened as a page, the document still has an opaque origin');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    const body = await res.text();
    assert.match(body, /<p onclick="go\(\)"/, 'the document keeps its own handlers');
    assert.equal((await fetch(`${s.base}/frame/${made.body.id}`, { redirect: 'manual', headers: { 'sec-fetch-dest': 'iframe' } })).status, 302, 'signed out: sent to sign in');
    const other = await s.signIn('bob@example.com');
    assert.equal((await other.get(`/frame/${made.body.id}`, FRAMED)).status, 404);
  } finally { s.close(); }
});

// Source: two bugs. In Chrome, benchmark page 23 read document.compatMode BackCompat in the viewer and CSS1Compat opened as a file, because
// the viewer's style was put before the page's doctype. Then a doctype that asks for quirks or limited-quirks mode was stored with its
// name only, so it rendered in standards mode, and a page starting with a byte-order mark lost its doctype. parse5 sets the document mode
// by the HTML standard's rules, the mode a browser renders in (Chrome reports no-quirks and limited-quirks as CSS1Compat, quirks as BackCompat).
// A browser decodes a file with the Encoding standard's UTF-8 decode, which TextDecoder implements: it drops a leading byte-order mark.
test('a document renders in the same mode at its own address and on its read-only link as opened directly, whichever policy the browser gets: the mode its doctype asks for, quirks without one', async () => {
  const file = (p) => fs.readFileSync(path.join(ROOT, p));
  const email = file('bench/corpus/14-legacy-email/doc.html');
  const dtd = ' "http://www.w3.org/TR/html4/loose.dtd"';
  assert.ok(email.includes(dtd), 'the legacy email gives its DTD address');
  const pages = [
    ['the example page', file('examples/review.html'), 'no-quirks'],
    ['the plain note, without a doctype', file('bench/corpus/01-plain-note/doc.html'), 'quirks'],
    ['the legacy email, HTML 4.01 Transitional with its DTD address', email, 'limited-quirks'],
    ['the legacy email without its DTD address', Buffer.from(email.toString('utf8').replace(dtd, '')), 'quirks'],
    ['the pricing table saved with a byte-order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), file('bench/corpus/03-pricing-table/doc.html')]), 'no-quirks'],
  ];
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    for (const [name, bytes, mode] of pages) {
      assert.equal(parse(new TextDecoder().decode(bytes)).mode, mode, `opened directly, ${name}`);
      // As pherc reads a file: Node's utf8 decoding keeps the byte-order mark.
      const html = bytes.toString('utf8');
      const made = await me.post('/api/docs', { title: 'T', html });
      const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
      const own = await me.get(`/frame/${made.body.id}`, FRAMED);
      assert.equal(own.status, 200);
      assert.equal(parse(own.body).mode, mode, `${name}, at its own address, which the viewer frames`);
      assert.ok(!own.body.includes('\uFEFF'), `${name}: no byte-order mark left in the text`);
      const linked = await fetch(`${link}/frame`, { headers: FRAMED });
      assert.equal(linked.status, 200);
      assert.equal(parse(await linked.text()).mode, mode, `${name}, on its read-only link`);
      // pherc push <file> --doc <id>: the page as a new version of a document made from another one.
      const older = await me.post('/api/docs', { title: 'T', html: '<!doctype html><title>Notes</title><p>First version.</p>' });
      assert.equal((await me.post(`/api/docs/${older.body.id}/rewrite`, { html })).body.ok, true);
      assert.equal(parse((await me.get(`/frame/${older.body.id}`, FRAMED)).body).mode, mode, `${name}, pushed as a new version`);
      const chrome = await fetch(`${link}/frame`, { headers: { 'sec-ch-ua': CHROME_152, ...FRAMED } });
      assert.equal(parse(await chrome.text()).mode, mode, `${name}, on its read-only link in Chrome 152, which keeps the markup as written`);
    }
  } finally { s.close(); }
});

// Firefox, Safari and every iOS browser do not enforce Connection-Allowlist, so the browser must not run a document's own scripts there: the runner does (decision 0036).
test('outside Chrome 152 and later a document is served sealed: the browser runs only the bridge and the runner, no DNS prefetch, no hint links', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const r0 = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'ana@example.com' }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    // A CSP hash source also admits an external script whose integrity attribute carries that hash, and the bridge's text is public.
    const probe = await me.post('/api/docs', { title: 'P', html: '<p>probe</p>' });
    const probeBody = await (await fetch(`${s.base}/frame/${probe.body.id}`, { headers: { cookie, ...FRAMED } })).text();
    const bridgeHash = `sha256-${crypto.createHash('sha256').update(all(parse(probeBody)).filter((n) => n.tagName === 'script' && n.childNodes.length).at(-1).childNodes[0].value).digest('base64')}`;
    const html = '<!doctype html><title>T</title><link rel="DNS-Prefetch" href="//a.example"><link rel="stylesheet preload" href="/x.css"><link rel="icon" href="/i.png"><link rel="modulepreload" href="/m.js"><p onclick="go()">hi</p><a href="javascript:go()">x</a><script>var a = 1;</script><script src="https://author.example/x.js" integrity="' + bridgeHash + '"></script>';
    const made = await me.post('/api/docs', { title: 'T', html });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const places = { viewer: [`${s.base}/frame/${made.body.id}`, { cookie, ...FRAMED }], link: [`${link}/frame`, FRAMED] };
    for (const [place, [url, h]] of Object.entries(places)) {
      for (const [who, ua] of [['Firefox or Safari', {}], ['Chrome 151', { 'sec-ch-ua': CHROME_151 }]]) {
        const res = await fetch(url, { headers: { ...h, ...ua } });
        const d = directives(res.headers.get('content-security-policy'));
        assert.match(d['script-src'], /^'nonce-[A-Za-z0-9+\/=]+' 'wasm-unsafe-eval'$/, `${place}, ${who}: only the response's nonce and 'wasm-unsafe-eval', never 'unsafe-inline' or a hash`);
        assert.equal(res.headers.get('cross-origin-embedder-policy'), null);
        assert.equal(d.sandbox, 'allow-scripts');
        assert.equal(res.headers.get('x-dns-prefetch-control'), 'off', `${place}, ${who}`);
        assert.equal(res.headers.get('vary'), 'Sec-CH-UA, User-Agent, Sec-Fetch-Dest');
        const body = await res.text();
        const links = all(parse(body)).filter((n) => n.tagName === 'link').map((n) => attr(n, 'rel'));
        assert.deepEqual(links, ['icon'], `${place}, ${who}: only the icon link is left`);
        const scripts = all(parse(body)).filter((n) => n.tagName === 'script');
        const mine = place === 'viewer' ? 2 : 1;
        assert.equal(scripts.length, 2 + mine, 'the document\'s two scripts, the runner and on the viewer the bridge are in the markup; the policy refuses the first two');
        assert.deepEqual(scripts.map((n) => attr(n, 'nonce')).slice(0, 2), [undefined, undefined]);
        assert.deepEqual(scripts.slice(2).map((n) => `'nonce-${attr(n, 'nonce')}' 'wasm-unsafe-eval'`), Array(mine).fill(d['script-src']), 'the policy admits exactly the bridge and the runner, by their nonce');
        assert.match(attr(scripts.at(-1), 'src'), /^\/assets\/runner\.js\?v=[0-9a-f]{10}$/, 'the runner is the last script, a versioned asset');
        assert.ok(!d['script-src'].includes(bridgeHash), 'the bridge\'s hash, which a document can quote in an integrity attribute, admits nothing');
      }
    }
  } finally { s.close(); }
});

test('Chrome-family browsers keep the document\'s scripts only from Chromium 152, and a missing hint counts as not Chrome', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<link rel="preconnect" href="//a.example"><p>hi</p><script>var a = 1;</script>' });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const get = async (ua) => { const r = await fetch(`${link}/frame`, { headers: { ...FRAMED, ...(ua ? { 'sec-ch-ua': ua } : {}) } }); return { csp: directives(r.headers.get('content-security-policy'))['script-src'], body: await r.text() }; };
    for (const ua of [CHROME_152, EDGE_153]) { const r = await get(ua); assert.equal(r.csp, "'unsafe-inline'", ua); assert.match(r.body, /rel="preconnect"/, 'Chrome keeps the markup as written'); assert.doesNotMatch(r.body, /runner\.js/, 'Chrome has its native route, no runner'); }
    for (const ua of [CHROME_151, '"Google Chrome";v="160"', '"Chromium";v="15"', '']) { const r = await get(ua); assert.match(r.csp, /^'nonce-[^']+' 'wasm-unsafe-eval'$/, `"${ua}" is sealed, and gets the runner`); assert.match(r.body, /runner\.js/); }
  } finally { s.close(); }
});

test('the viewer and the read-only link page say once that scripts run in a contained engine outside Chrome, and only for a document with scripts', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const withScript = await me.post('/api/docs', { title: 'A', html: '<p>hi</p><script>var a = 1;</script>' });
    const handler = await me.post('/api/docs', { title: 'B', html: '<button onclick="go()">x</button>' });
    const plain = await me.post('/api/docs', { title: 'C', html: '<p>The text &lt;script&gt; and javascript: stay plain text.</p>' });
    const note = /In Chrome they run as written; in other browsers they run in a contained engine, where a script that runs too long is stopped\./g;
    for (const [id, count] of [[withScript.body.id, 1], [handler.body.id, 1], [plain.body.id, 0]]) {
      const { link } = (await me.post(`/api/docs/${id}/access`, { link: true })).body;
      assert.equal(((await me.get(`/d/${id}`)).body.match(note) || []).length, count, `viewer ${id}`);
      assert.equal(((await (await fetch(link)).text()).match(note) || []).length, count, `link ${id}`);
    }
  } finally { s.close(); }
});

// A share link needs no sign-in, so anyone can send a page of this size: the strip must stay linear.
test('stripping hint links stays linear: 100,000 links in a row take well under the time the quadratic loop needed', () => {
  const html = `<!doctype html><title>T</title><p>keep</p>${'<link rel="preconnect" href="//a.example">'.repeat(100_000)}<link rel="icon" href="/i.png">`;
  const t0 = performance.now();
  const out = stripHintLinks(html);
  assert.ok(performance.now() - t0 < 2000, `took ${Math.round(performance.now() - t0)} ms`);
  assert.deepEqual(all(parse(out)).filter((n) => n.tagName === 'link').map((n) => attr(n, 'rel')), ['icon']);
});

// A reader with JavaScript on reads <noscript> content as text up to the first </noscript>, one with it off as elements: whatever the strip leaves must hold no hint link in either reading.
test('no hint link survives in either reading of the output, noscript, comment and style tricks and templates included', () => {
  const inputs = [
    '<noscript><link rel="preconnect" href="//a.example"></noscript><p>x</p>',
    '<noscript><!--</noscript><link rel="preconnect" href="//x.example">--></noscript>',
    '<noscript><style></noscript><link rel="preconnect" href="//x.example"></style></noscript>',
    '<template><link rel="dns-prefetch" href="//b.example"></template><p>x</p>',
    '<div><template shadowrootmode="open"><link rel="preconnect" href="//d.example"><p>shadow</p></template></div>',
    '<svg><style><link rel="preconnect" href="//c.example"></style></svg>',
    // Serialized once, parse5 reads this back as a live link: the strip must repeat until its output is stable.
    '<form><math><mtext></form><form><mglyph><style></math><link rel=preconnect href=//x.example>',
  ];
  for (const html of inputs) {
    const out = stripHintLinks(html);
    for (const scriptingEnabled of [true, false]) {
      const links = all(parse(out, { scriptingEnabled })).filter((n) => n.tagName === 'link' && /preconnect|dns-prefetch/.test(attr(n, 'rel')));
      assert.deepEqual(links, [], `${html} read with scripting ${scriptingEnabled ? 'on' : 'off'}`);
    }
  }
});

// HERC-21 finding 3: Firefox and WebKit let a link, target=_top or meta refresh in a document leave when its own address is opened as a page.
test('a document\'s own address is served only to an iframe; any other visit is sent to the framing page', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<p>quarterly secret</p><meta http-equiv="refresh" content="0;url=https://exfil.invalid/">' });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const token = link.split('/').pop();
    for (const dest of [undefined, 'document', 'embed', 'object', 'frame', 'script']) {
      const headers = dest ? { 'sec-fetch-dest': dest } : {};
      const own = await me.get(`/frame/${made.body.id}?rev=1`, headers);
      assert.equal(own.status, 302, `viewer address, Sec-Fetch-Dest ${dest}`);
      assert.equal(own.location, `/d/${made.body.id}`);
      assert.ok(!String(own.body).includes('quarterly'));
      const linked = await fetch(`${link}/frame`, { redirect: 'manual', headers });
      assert.equal(linked.status, 302, `link address, Sec-Fetch-Dest ${dest}`);
      assert.equal(linked.headers.get('location'), `/s/${token}`);
      assert.ok(!(await linked.text()).includes('quarterly'));
    }
    assert.equal((await me.get(`/frame/${made.body.id}`, FRAMED)).status, 200);
    assert.equal((await fetch(`${link}/frame`, { headers: FRAMED })).status, 200);
    assert.equal((await fetch(`${s.base}/s/${'x'.repeat(24)}/frame`, { redirect: 'manual' })).status, 404, 'a dead link still looks like one that never existed');
  } finally { s.close(); }
});

// Source: the brief of the script runner. The runner is public code that a sealed frame (an opaque origin, so no cookie) loads, before any sign-in check.
test('the runner is one public, versioned asset: served without a cookie, cached for a year, and without Cross-Origin-Resource-Policy same-origin', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<p>hi</p><script>var a = 1;</script>' });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const frame = await (await fetch(`${link}/frame`, { headers: FRAMED })).text();
    const src = /<script nonce="[^"]+" src="(\/assets\/runner\.js\?v=[0-9a-f]{10})"><\/script>/.exec(frame)?.[1];
    assert.ok(src, 'the frame names the runner');
    const res = await fetch(`${s.base}${src}`);
    assert.equal(res.status, 200, 'no cookie, no sign-in');
    assert.equal(res.headers.get('cross-origin-resource-policy'), null);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(res.headers.get('content-type'), /^text\/javascript/);
    const css = await fetch(`${s.base}/assets/herculaneum.css`);
    assert.equal(css.headers.get('cross-origin-resource-policy'), 'same-origin', 'the other files keep it');
  } finally { s.close(); }
});

test('a sealed frame carries the runner only when its document has something that runs', async () => {
  const s = await boot();
  try {
    const me = await s.signIn('ana@example.com');
    const frameOf = async (html) => { const made = await me.post('/api/docs', { title: 'T', html }); const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body; return (await fetch(`${link}/frame`, { headers: FRAMED })).text(); };
    assert.doesNotMatch(await frameOf('<p>A plain note with the text &lt;script&gt; in it.</p>'), /runner\.js/);
    for (const html of ['<p>x</p><script>var a = 1;</script>', '<button onclick="go()">x</button>', '<a href="javascript:go()">x</a>']) assert.match(await frameOf(html), /runner\.js/, html);
  } finally { s.close(); }
});
