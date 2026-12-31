// Document frames from a second registrable domain (HERC_FRAME_DOMAIN, decision 0036). Intent: the captain's brief for HERC-249 part frame-domain,
// "frame-token tests (expired, other document, other reader, use on the app domain refused)", and "the frame domain answers only frame
// paths and sends everything else to the app". The app is reached as 127.0.0.1 and the frame domain as localhost: two names, two sites, one scratch server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { boot } from './helpers.js';
import { FRAME_TOKEN_SECONDS, frameKey, frameSite, frameTokens, viewOf } from '../src/framedomain.js';

const FRAMED = { 'sec-fetch-dest': 'iframe' };
const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));

/** A request to the scratch server under another Host name, which fetch cannot do. */
const asHost = (s, host, p, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: s.port, path: p, method, headers: { host, ...headers } }, (res) => {
    let body = ''; res.setEncoding('utf8'); res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject); req.end();
});

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const KEY = Buffer.alloc(32, 7);

test('a frame token names its document, view and reader, and ends after a few minutes', () => {
  let t = NOW;
  const tokens = frameTokens({ key: KEY, now: () => t });
  const token = tokens.mint({ doc: 'abc123', view: viewOf({}), reader: 'user-1' });
  assert.equal(tokens.check(token, { doc: 'abc123', view: 'head' }), 'user-1');
  assert.equal(tokens.check(token, { doc: 'other', view: 'head' }), null, 'another document');
  assert.equal(tokens.check(token, { doc: 'abc123', view: viewOf({ rev: '3' }) }), null, 'another view of the same document');
  t = NOW + (FRAME_TOKEN_SECONDS - 1) * 1000;
  assert.equal(tokens.check(token, { doc: 'abc123', view: 'head' }), 'user-1', 'still good one second before its end');
  t = NOW + FRAME_TOKEN_SECONDS * 1000;
  assert.equal(tokens.check(token, { doc: 'abc123', view: 'head' }), null, 'ended');
  assert.equal(FRAME_TOKEN_SECONDS, 300, 'a few minutes');
});

test('a frame token with its reader changed, another key or a broken shape is refused', () => {
  const tokens = frameTokens({ key: KEY, now: () => NOW });
  const token = tokens.mint({ doc: 'abc123', view: 'head', reader: 'user-1' });
  const [body, mac] = token.split('.');
  const asMallory = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), r: 'user-2' })).toString('base64url');
  assert.equal(tokens.check(`${asMallory}.${mac}`, { doc: 'abc123', view: 'head' }), null, 'the reader is under the signature');
  assert.equal(frameTokens({ key: Buffer.alloc(32, 8), now: () => NOW }).check(token, { doc: 'abc123', view: 'head' }), null, 'another server\'s key');
  for (const bad of [null, undefined, '', 'x', `${body}.`, `.${mac}`, `${token}.x`, `${body}.${mac.slice(1)}`, 'x'.repeat(700)]) assert.equal(tokens.check(bad, { doc: 'abc123', view: 'head' }), null, String(bad).slice(0, 20));
});

test('the signing key is made once, kept in the data folder for its owner alone, and read back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-framekey-'));
  try {
    const first = frameKey(dir);
    assert.equal(first.length, 32);
    assert.equal(fs.statSync(path.join(dir, 'frame-key')).mode & 0o777, 0o600);
    assert.deepEqual(frameKey(dir), first);
    fs.writeFileSync(path.join(dir, 'frame-key'), 'not a key');
    assert.throws(() => frameKey(dir), /32-byte hex key/);
    assert.notDeepEqual(frameKey(null), frameKey(null), 'with no data folder every process has its own key');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the frame domain must be another site than the app', () => {
  assert.deepEqual(frameSite('', 'https://herculaneum.app'), null);
  assert.deepEqual(frameSite('Herculaneum-Frames.Example', 'https://herculaneum.app'), { host: 'herculaneum-frames.example', origin: 'https://herculaneum-frames.example' });
  assert.deepEqual(frameSite('localhost', 'http://127.0.0.1:4180'), { host: 'localhost:4180', origin: 'http://localhost:4180' });
  for (const [frame, app] of [['herculaneum.app', 'https://herculaneum.app'], ['frames.herculaneum.app', 'https://herculaneum.app'], ['frames.example.co.uk', 'https://app.example.co.uk'], ['127.0.0.1', 'http://127.0.0.1:4180']]) {
    assert.throws(() => frameSite(frame, app), /same site/, `${frame} against ${app}`);
  }
  assert.doesNotThrow(() => frameSite('other.co.uk', 'https://app.example.co.uk'));
  for (const bad of ['https://frames.example', 'frames.example/x', 'frames.example:8443', '-x.example', 'a b']) assert.throws(() => frameSite(bad, 'https://herculaneum.app'), /HERC_FRAME_DOMAIN must be a host name/, bad);
});

/** A server with frames from `localhost` (the app is `127.0.0.1`), a document with a script, one more document, and an owner and a stranger. */
async function framed(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-framed-'));
  const s = await boot({ HERC_FRAME_DOMAIN: 'localhost' }, { dataDir: dir, ...extra });
  const ana = await s.signIn('ana@example.com'), bob = await s.signIn('bob@example.com');
  const made = await ana.post('/api/docs', { title: 'Scripted', html: '<link rel="dns-prefetch" href="//hint.example"><p id="p">hi</p><script>document.getElementById("p").textContent = "ran"</script>' });
  const other = await ana.post('/api/docs', { title: 'Other', html: '<p>other</p>' });
  const cookie = async (email) => (await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email }) })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const host = `localhost:${s.port}`;
  const tokens = (now) => frameTokens({ key: frameKey(dir), now });
  return { s, cookie, ana, bob, doc: made.body.id, other: other.body.id, host, dir, tokens, ask: (p, headers = FRAMED) => asHost(s, host, p, { headers }), close: () => { s.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the viewer asks for a frame address and gets one on the frame domain, with a token for this document and view', async () => {
  const f = await framed();
  try {
    const head = await f.ana.post(`/api/docs/${f.doc}/frame`, { head: 4 });
    assert.equal(head.status, 200);
    const u = new URL(head.body.url);
    assert.equal(u.origin, `http://${f.host}`);
    assert.equal(u.pathname, `/frame/${f.doc}`);
    assert.equal(u.searchParams.get('head'), '4');
    const asked = await f.ask(u.pathname + u.search);
    assert.equal(asked.status, 200);
    assert.match(asked.body, /ran"/, 'the document and its script are in the frame');
    assert.equal(asked.headers['set-cookie'], undefined, 'the frame domain starts no session');
    const d = directives(asked.headers['content-security-policy']);
    assert.equal(d['frame-ancestors'], `http://127.0.0.1:${f.s.port}`, 'framed by the app only');
    assert.equal(d.sandbox, 'allow-scripts');
    assert.equal(asked.headers['x-frame-options'], undefined, 'X-Frame-Options could only say same origin, which the app is not');
    const rev = await f.ana.post(`/api/docs/${f.doc}/frame`, { rev: 1 });
    assert.equal((await f.ask(new URL(rev.body.url).pathname + new URL(rev.body.url).search)).status, 200);
    assert.equal((await f.ana.post(`/api/docs/${f.doc}/frame`, { rev: '1; drop' })).status, 400);
    assert.equal((await f.bob.post(`/api/docs/${f.doc}/frame`, {})).status, 404, 'someone who cannot read the document gets no token');
  } finally { f.close(); }
});

test('a frame token is refused when it is old, for another document or view, forged, or its reader lost access, and on the app domain', async () => {
  const f = await framed();
  try {
    const q = (reader, doc = f.doc, now = Date.now, view = 'head', extra = '') => `/frame/${doc}?${extra}ft=${f.tokens(now).mint({ doc, view, reader })}`;
    const ana = f.ana.id;
    assert.equal((await f.ask(q(ana))).status, 200, 'the same minting works, so each refusal below is its own');
    assert.equal((await f.ask(q(ana, f.doc, () => Date.now() - (FRAME_TOKEN_SECONDS + 1) * 1000))).status, 404, 'expired');
    const forDoc = q(ana, f.other).split('?')[1];
    assert.equal((await f.ask(`/frame/${f.doc}?${forDoc}`)).status, 404, 'a token for another document');
    assert.equal((await f.ask(`${q(ana)}&rev=1`)).status, 404, 'a token for the head does not open a revision');
    assert.equal((await f.ask(`/frame/${f.doc}`)).status, 404, 'no token');
    assert.equal((await f.ask(`/frame/${f.doc}?ft=abc.def`)).status, 404, 'forged');
    assert.equal((await f.ask(q(f.bob.id))).status, 404, 'a reader who cannot read this document');
    await f.ana.post(`/api/docs/${f.doc}/members`, { user: 'bob@example.com', role: 'viewer' });
    const bobs = q(f.bob.id);
    assert.equal((await f.ask(bobs)).status, 200, 'once shared, the reader\'s token works');
    await f.ana.post(`/api/docs/${f.doc}/members/remove`, { user: f.bob.id });
    assert.equal((await f.ask(bobs)).status, 404, 'access taken away ends the token before its time');
    const gone = q(f.bob.id);
    await f.ana.post(`/api/docs/${f.doc}/members`, { user: 'bob@example.com', role: 'viewer' });
    assert.equal((await f.ask(gone)).status, 200);
    f.s.engine.store.suspend(f.bob.id, Date.now());
    assert.equal((await f.ask(gone)).status, 404, 'a suspended reader\'s token is refused while it is still good');
    f.s.engine.store.unsuspend(f.bob.id);
    assert.equal((await f.ask(gone)).status, 200, 'and works again once they are back, so the refusal above is the suspension\'s');
    // On the app's own address the token is worth nothing, and the frame is not served there at all.
    const onApp = await asHost(f.s, `127.0.0.1:${f.s.port}`, q(ana), { headers: FRAMED });
    assert.equal(onApp.status, 403);
    assert.equal((await asHost(f.s, `127.0.0.1:${f.s.port}`, `/frame/${f.doc}`, { headers: { ...FRAMED, cookie: await f.cookie('ana@example.com') } })).status, 403);
  } finally { f.close(); }
});

test('the frame domain answers frames and the runner, and sends every other path to the app, with no query and no cookie', async () => {
  const f = await framed();
  try {
    const app = `http://127.0.0.1:${f.s.port}`;
    for (const p of ['/', '/login', '/api/docs', '/api/me', '/d/abc', '/account', '/assets/herculaneum.css', '/health']) {
      const r = await f.ask(`${p}?ft=secret`);
      assert.equal(r.status, 302, p);
      assert.equal(r.headers.location, `${app}${p}`, `${p} goes to the app without the query`);
      assert.equal(r.headers['set-cookie'], undefined);
    }
    assert.equal((await asHost(f.s, f.host, '/api/docs', { method: 'POST' })).status, 405);
    const open = await f.ask(`/frame/${f.doc}`, {});
    assert.equal(open.status, 302, 'opened as a page, a frame address goes to the viewer');
    assert.equal(open.headers.location, `${app}/d/${f.doc}`);
  } finally { f.close(); }
});

test('a read-only link\'s frame comes from the frame domain with its link token, and the pages that show frames name the frame origin', async () => {
  const f = await framed();
  try {
    const { link } = (await f.ana.post(`/api/docs/${f.doc}/access`, { link: true })).body;
    const token = new URL(link).pathname.split('/')[2];
    const page = await (await fetch(link)).text();
    assert.match(page, new RegExp(`<iframe[^>]* src="http://${f.host}/s/${token}/frame"`));
    const policy = directives((await fetch(link)).headers.get('content-security-policy'));
    assert.equal(policy['frame-src'], `http://${f.host}`);
    assert.equal(policy['child-src'], `http://${f.host}`);
    const framedLink = await f.ask(`/s/${token}/frame`);
    assert.equal(framedLink.status, 200);
    assert.equal(directives(framedLink.headers['content-security-policy'])['frame-ancestors'], `http://127.0.0.1:${f.s.port}`);
    assert.equal(framedLink.headers['x-frame-options'], undefined);
    assert.equal((await fetch(`${link}/frame`, { headers: FRAMED })).status, 403, 'not on the app\'s address');
    assert.equal((await f.ask(`/s/${token}/frame`, {})).status, 302, 'opened as a page');
    assert.equal((await f.ask(`/s/${'x'.repeat(24)}/frame`)).status, 404);
    const viewer = await fetch(`${f.s.base}/d/${f.doc}`, { headers: { cookie: await f.cookie('ana@example.com') } });
    assert.equal(directives(viewer.headers.get('content-security-policy'))['frame-src'], `http://${f.host}`);
    assert.match(await viewer.text(), new RegExp(`<html[^>]* data-frame-origin="http://${f.host}"`));
  } finally { f.close(); }
});

// Intent: the captain's ruling for HERC-256, "carry the look in the frame address and the frame token's view, so a frame on the second domain shows the chosen look".
const DARK = /<style id="herc-look"(?: nonce="[^"]+")? data-look="dark">/;

test('a frame on the frame domain shows the look the viewer chose, and the token only opens the look it was made for', async () => {
  const f = await framed();
  try {
    const session = await f.cookie('ana@example.com');
    const mint = async (body, look) => new URL((await (await fetch(`${f.s.base}/api/docs/${f.doc}/frame`, { method: 'POST', headers: { 'content-type': 'application/json', origin: f.s.base, cookie: look ? `${session}; herc_look=${look}` : session }, body: JSON.stringify(body) })).json()).url);
    const at = (u) => f.ask(u.pathname + u.search);

    const plain = await mint({});
    assert.equal(plain.searchParams.get('look'), null, 'no look chosen, none in the address');
    assert.doesNotMatch((await at(plain)).body, /data-look=/);

    const dark = await mint({}, 'dark');
    assert.equal(dark.searchParams.get('look'), 'dark', 'the look is in the frame address');
    assert.match((await at(dark)).body, DARK, 'and the frame on the second domain is shown dark');
    assert.match((await at(await mint({ rev: 1 }, 'dark'))).body, DARK, 'an older revision too');

    const sepia = await mint({}, 'sepia');
    assert.equal(sepia.searchParams.get('look'), null, 'a look the app does not know is the document as made');

    // The look is under the token's signature: the address cannot be edited to show another look, or to drop it.
    const withLook = new URL(`${plain.origin}${plain.pathname}?${plain.searchParams}`); withLook.searchParams.set('look', 'dark');
    assert.equal((await at(withLook)).status, 404, 'a token made for the document as made does not open it dark');
    const without = new URL(dark); without.searchParams.delete('look');
    assert.equal((await at(without)).status, 404, 'a token made for dark does not open it as made');
    const light = new URL(dark); light.searchParams.set('look', 'light');
    assert.equal((await at(light)).status, 404, 'nor in the other look');
    assert.equal(f.tokens().check(dark.searchParams.get('ft'), { doc: f.doc, view: viewOf({ look: 'dark' }) }), f.ana.id);
    assert.notEqual(viewOf({ look: 'dark' }), viewOf({}));
    assert.equal(viewOf({ look: 'sepia' }), viewOf({}));
  } finally { f.close(); }
});

test('a read-only link\'s frame on the frame domain shows the look in its address', async () => {
  const f = await framed();
  try {
    const { link } = (await f.ana.post(`/api/docs/${f.doc}/access`, { link: true })).body;
    const token = new URL(link).pathname.split('/')[2];
    const page = await (await fetch(link, { headers: { cookie: 'herc_look=dark' } })).text();
    assert.match(page, new RegExp(`<iframe[^>]* src="http://${f.host}/s/${token}/frame\\?look=dark"`));
    assert.match((await f.ask(`/s/${token}/frame?look=dark`)).body, DARK);
    assert.doesNotMatch((await f.ask(`/s/${token}/frame`)).body, /data-look=/);
    assert.doesNotMatch((await f.ask(`/s/${token}/frame?look=sepia`)).body, /data-look=/);
  } finally { f.close(); }
});

test('on the frame domain a document is sealed in every browser but Chrome 152 and later, as on the app\'s own address', async () => {
  const f = await framed();
  try {
    const tokenPath = new URL((await f.ana.post(`/api/docs/${f.doc}/frame`, {})).body.url);
    const ask = (ua) => f.ask(tokenPath.pathname + tokenPath.search, { ...FRAMED, ...(ua ? { 'sec-ch-ua': ua } : {}) });
    const sealed = await ask(null);
    const sd = directives(sealed.headers['content-security-policy']);
    assert.match(sd['script-src'], /^'nonce-[\w+/=]+' 'wasm-unsafe-eval'$/, 'the viewer\'s and the runner\'s scripts, by nonce, and WebAssembly for the runner');
    assert.equal(sealed.headers['x-dns-prefetch-control'], 'off');
    assert.equal(sealed.headers['connection-allowlist'], '()');
    for (const k of ['connect-src', 'form-action', 'frame-src', 'base-uri']) assert.equal(sd[k], "'none'", k);
    const chrome = await ask('"Chromium";v="152", "Google Chrome";v="152", "Not?A_Brand";v="99"');
    assert.equal(directives(chrome.headers['content-security-policy'])['script-src'], "'unsafe-inline'");
    assert.equal(chrome.headers['connection-allowlist'], '()');
    assert.equal(chrome.headers.vary, 'Sec-CH-UA, User-Agent, Sec-Fetch-Dest');
  } finally { f.close(); }
});

// Intent: HERC-249 part firefox-native. Firefox gets the document's scripts as written only from the frame domain, with the gate set and met.
const FIREFOX_134 = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:134.0) Gecko/20100101 Firefox/134.0' };
const FXIOS = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/134.0 Mobile/15E148 Safari/605.1.15' };

test('Firefox gets the native route from the frame domain when the gate is met, and the sealed route in every other case', async () => {
  const route = async (geckoFrom, headers) => {
    const f = await framed(geckoFrom === undefined ? {} : { geckoFrom });
    try {
      const u = new URL((await f.ana.post(`/api/docs/${f.doc}/frame`, {})).body.url);
      const res = await f.ask(u.pathname + u.search, { ...FRAMED, ...headers });
      const d = directives(res.headers['content-security-policy']);
      return { body: res.body, script: d['script-src'], allowlist: res.headers['connection-allowlist'], prefetch: res.headers['x-dns-prefetch-control'], ancestors: d['frame-ancestors'], xfo: res.headers['x-frame-options'], vary: res.headers.vary };
    } finally { f.close(); }
  };
  const native = await route(134, FIREFOX_134);
  assert.match(native.body, /ran"/, 'the native route keeps the document\'s script');
  assert.doesNotMatch(native.body, /runner\.js/, 'and runs it in the browser, so no runner is loaded');
  assert.doesNotMatch(native.body, /dns-prefetch/, 'the native route still removes the hint links');
  delete native.body;
  assert.deepEqual(native, { script: "'unsafe-inline'", allowlist: '()', prefetch: 'off', ancestors: native.ancestors, xfo: undefined, vary: 'Sec-CH-UA, User-Agent, Sec-Fetch-Dest' });
  assert.match(native.ancestors, /^http:\/\/127\.0\.0\.1:\d+$/, 'still framed only by the app');
  for (const [why, geckoFrom, headers] of [['gate unset (the shipped default)', undefined, FIREFOX_134], ['version below the gate', 135, FIREFOX_134], ['Firefox on iOS', 1, FXIOS]]) {
    const r = await route(geckoFrom, headers);
    assert.match(r.script, /^'nonce-[\w+/=]+' 'wasm-unsafe-eval'$/, `${why}: sealed`);
    assert.equal(r.prefetch, 'off', why);
  }
});

test('a frame on the app\'s own address stays sealed for Firefox even with the gate met', async () => {
  const s = await boot({}, { geckoFrom: 1 });
  try {
    const ana = await s.signIn('ana@example.com');
    const made = await ana.post('/api/docs', { title: 'T', html: '<p>hi</p>' });
    const res = await fetch(`${s.base}/frame/${made.body.id}`, { headers: { cookie: (await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'ana@example.com' }) })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), ...FRAMED, ...FIREFOX_134 } });
    assert.equal(res.status, 200);
    assert.match(directives(res.headers.get('content-security-policy'))['script-src'], /^'nonce-/);
  } finally { s.close(); }
});

// Intent: the runner must come from the frame domain itself; the frame domain's redirect to the app would drop the ?v= query and land on an address cached for a year.
test('a sealed frame on the frame domain loads the runner from the frame domain itself, public and with its version, while other assets still go to the app', async () => {
  const f = await framed();
  try {
    const at = new URL((await f.ana.post(`/api/docs/${f.doc}/frame`, {})).body.url);
    const page = await f.ask(at.pathname + at.search);
    const src = /<script nonce="[^"]+" src="([^"]+)"><\/script>/.exec(page.body)?.[1];
    assert.match(src, /^\/assets\/runner\.js\?v=[\w-]+$/, 'a path on the frame domain, not the app\'s address');
    const runner = await f.ask(src, {});
    assert.equal(runner.status, 200);
    assert.equal(runner.headers['content-type'].split(';')[0], 'text/javascript');
    assert.equal(runner.headers['cross-origin-resource-policy'], undefined, 'the frame\'s opaque origin is cross-origin to every site');
    assert.match(runner.headers['cache-control'], /immutable/);
    assert.equal(runner.headers['set-cookie'], undefined);
    assert.ok(runner.body.length > 100_000);
    const css = await f.ask('/assets/herculaneum.css?v=x', {});
    assert.equal(css.status, 302, 'another asset is not served on the frame domain');
    const chromePage = await f.ask(at.pathname + at.search, { ...FRAMED, 'sec-ch-ua': '"Chromium";v="152"' });
    assert.doesNotMatch(chromePage.body, /runner\.js/, 'Chrome 152 and later keep the native route');
  } finally { f.close(); }
});

test('with no frame domain the viewer keeps its own address: no frame address is minted and the frame is served there', async () => {
  const s = await boot({});
  try {
    const ana = await s.signIn('ana@example.com');
    const made = await ana.post('/api/docs', { title: 'T', html: '<p>hi</p>' });
    assert.equal((await ana.post(`/api/docs/${made.body.id}/frame`, {})).status, 404);
    assert.equal((await ana.get(`/frame/${made.body.id}`, FRAMED)).status, 200);
  } finally { s.close(); }
});

test('a frame domain on the app\'s own site stops the server from starting', async () => {
  await assert.rejects(boot({ HERC_FRAME_DOMAIN: '127.0.0.1' }), /same site/);
});
