// Every HTML page carries the page policy, with a fresh nonce that its own scripts use and no inline handler attributes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import { boot } from './helpers.js';

const all = (n, out = []) => { if (n.tagName) out.push(n); for (const c of n.childNodes ?? []) all(c, out); return out; };
const attr = (n, k) => n.attrs.find((a) => a.name === k)?.value;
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
      const frames = name === 'viewer' || name === 'share' ? "'self'" : "'none'"; // only a page that shows a document may frame our own address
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
    const res = await fetch(`${s.base}/frame/${made.body.id}`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const d = directives(res.headers.get('content-security-policy'));
    assert.equal(d['script-src'], "'unsafe-inline'");
    for (const k of ['default-src']) assert.equal(d[k], "'none'");
    for (const k of ['connect-src', 'form-action', 'frame-src', 'base-uri']) assert.equal(d[k], "'none'", k);
    assert.equal(d['frame-ancestors'], "'self'");
    assert.equal(d.sandbox, 'allow-scripts', 'opened as a page, the document still has an opaque origin');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    const body = await res.text();
    assert.match(body, /<p onclick="go\(\)"/, 'the document keeps its own handlers');
    assert.equal((await fetch(`${s.base}/frame/${made.body.id}`, { redirect: 'manual' })).status, 302, 'signed out: sent to sign in');
    const other = await s.signIn('bob@example.com');
    assert.equal((await other.get(`/frame/${made.body.id}`)).status, 404);
  } finally { s.close(); }
});
