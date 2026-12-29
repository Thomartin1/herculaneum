import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';

/** A tiny browser: keeps cookies, does not follow redirects. */
function browser(base) {
  const jar = new Map();
  const go = async (method, p, body, headers = {}) => {
    const r = await fetch(p.startsWith('http') ? p : base + p, {
      method, redirect: 'manual',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { origin: base } : {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (/max-age=0/i.test(c)) jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, body: j, headers: r.headers, location: r.headers.get('location') };
  };
  return { go, jar, get: (p, h) => go('GET', p, undefined, h), post: (p, b = {}, h) => go('POST', p, b, h) };
}
const signIn = async (base, email, name) => { const b = browser(base); const r = await b.post('/api/auth/sign-in/local', { email, name }); assert.equal(r.status, 200, JSON.stringify(r.body)); return b; };
const HTML = '<h1>A</h1><p>secret one</p><p>two</p>';

test('nothing is readable without signing in, and the old identity header is worthless', async () => {
  const { server, port } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  try {
    const thomas = await signIn(base, 'thomas@example.com', 'Thomas');
    await thomas.post('/api/docs', { title: 'Plan', html: HTML });
    const anon = browser(base);
    for (const p of ['/api/docs', '/api/docs/d1', '/api/docs/d1/rev/1', '/api/docs/d1/audit', '/api/me']) assert.equal((await anon.get(p, { 'x-herc-user': 'me' })).status, 401, p);
    assert.equal((await anon.get('/api/docs', { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await anon.post('/api/docs', { title: 'x', html: HTML })).status, 401);
    const r = await anon.get('/d/d1'); assert.equal(r.status, 302); assert.equal(r.location, '/login?next=%2Fd%2Fd1');
    assert.equal((await anon.get('/login')).status, 200);
  } finally { server.close(); }
});

test('a document is private to its members; no access looks the same as no document', async () => {
  const { server, port } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  try {
    const thomas = await signIn(base, 'thomas@example.com', 'Thomas'); const eve = await signIn(base, 'eve@example.com', 'Eve');
    await thomas.post('/api/docs', { title: 'Plan', html: HTML });
    const c = (await thomas.post('/api/docs/d1/comments', { body: 'private', blockId: 'b2' })).body.comment;
    await thomas.post('/api/docs/d1/proposals', { intent: 'x', ops: [{ op: 'replace', block: 'b2', html: 'uno' }] });
    await eve.post('/api/docs', { title: 'Eve', html: HTML });
    assert.deepEqual((await eve.get('/api/docs')).body.map((d) => d.id), ['d2']);
    assert.doesNotMatch((await eve.get('/')).body, /Plan/);
    for (const p of ['', '/history', '/rev/1', '/revision/1', '/audit', '/verify', '/tombstones', '/comments', '/proposals', '/members', '/names']) {
      const no = await eve.get(`/api/docs/d1${p}`); const missing = await eve.get(`/api/docs/d99${p}`);
      assert.equal(no.status, 404, p); assert.deepEqual(no.body, missing.body, p);
    }
    for (const p of ['/proposals', '/edit', '/rewrite', '/restore', '/revert', '/comments', '/members', '/members/remove']) assert.equal((await eve.post(`/api/docs/d1${p}`, {})).status, 404, p);
    for (const p of ['/api/proposals/p1', '/api/proposals/p1/preview']) assert.equal((await eve.get(p)).status, 404, p);
    for (const p of ['accept', 'reject', 'refresh']) assert.equal((await eve.post(`/api/proposals/p1/${p}`)).status, 404, p);
    assert.equal((await eve.get('/d/d1')).status, 404);
    assert.equal((await eve.get('/api/docs/__proto__')).status, 404);
    // Reaching into d1 through a document Eve does own.
    for (const a of ['edit', 'delete', 'resolve']) assert.equal((await eve.post(`/api/docs/d2/comments/${c.id}/${a}`, { body: 'x' })).status, 404, a);
    assert.equal((await eve.post('/api/docs/d2/proposals', { threadId: c.id, intent: 'x', ops: [{ op: 'replace', block: 'b2', html: 'z' }] })).status, 400);
  } finally { server.close(); }
});

test('sharing: roles apply, invitations wait for the account, removal is immediate, an owner always remains', async () => {
  const { server, port, engine } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  try {
    const thomas = await signIn(base, 'thomas@example.com', 'Thomas'); const marie = await signIn(base, 'marie@example.com', 'Marie');
    await thomas.post('/api/docs', { title: 'Plan', html: HTML });
    const members = '/api/docs/d1/members';
    const known = await thomas.post(members, { user: 'Marie@Example.com', role: 'viewer' });
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, { ok: true });
    const unknown = await thomas.post(members, { user: 'nobody-yet@example.com', role: 'viewer' });
    assert.equal(unknown.status, known.status, 'F71: sharing does not reveal whether an address has an account');
    assert.deepEqual(unknown.body, known.body);
    await thomas.post(`${members}/remove`, { invite: (await thomas.get(members)).body.invites[0].id });
    const badKnown = await thomas.post(members, { user: 'marie@example.com', role: 'boss' });
    const badUnknown = await thomas.post(members, { user: 'nobody-yet@example.com', role: 'boss' });
    assert.equal(badKnown.status, 400); assert.deepEqual(badUnknown, badKnown, 'F71: a refused role reads the same for both');
    assert.equal((await marie.get('/api/docs/d1')).status, 200);
    assert.equal((await marie.post('/api/docs/d1/comments', { body: 'hi' })).status, 403, 'viewers do not comment');
    assert.equal((await marie.post('/api/docs/d1/edit', { ops: [{ op: 'replace', block: 'b2', html: 'x' }] })).status, 403);
    assert.equal((await marie.post(members, { user: 'marie@example.com', role: 'owner' })).status, 403, 'no self-promotion');
    assert.equal((await marie.get(members)).body.members[0].email, undefined, 'addresses are for the owner');
    assert.equal((await thomas.post(members, { user: 'claude', role: 'commenter' })).status, 400, 'people are added by address');
    assert.equal((await thomas.post(members, { user: 'claude', role: 'commenter', agent: true })).status, 200);

    const inv = await thomas.post(members, { user: 'paul@example.com', role: 'commenter' });
    assert.deepEqual(inv.body, { ok: true }, 'F71: the same answer as for an address with an account');
    assert.equal((await thomas.get(members)).body.invites[0].email, 'paul@example.com');
    const paul = await signIn(base, 'paul@example.com', 'Paul');
    assert.equal((await paul.post('/api/docs/d1/comments', { body: 'thanks' })).status, 201);
    const view = (await thomas.get(members)).body;
    assert.equal(view.invites.length, 0);
    assert.doesNotMatch(JSON.stringify((await thomas.get('/api/docs/d1/audit')).body), /@example/, 'no address in the permanent log');
    // A commenter cannot name someone else as requester to widen what gets approved.
    const p = (await paul.post('/api/docs/d1/proposals', { requester: view.you, intent: 'x', ops: [{ op: 'replace', block: 'b2', html: 'z' }] })).body.proposal;
    assert.equal(p.requester, view.members.find((m) => m.name === 'Paul').id);

    assert.equal((await thomas.post(`${members}/remove`, { user: view.members.find((m) => m.name === 'Marie').id })).status, 200);
    assert.equal((await marie.get('/api/docs/d1')).status, 404);
    assert.equal((await thomas.post(`${members}/remove`, { user: view.you })).status, 409);
    assert.equal((await thomas.post(members, { user: 'thomas@example.com', role: 'viewer' })).status, 409);
    await thomas.post(members, { user: 'zoe@example.com', role: 'viewer' });
    const i2 = (await thomas.get(members)).body.invites.find((i) => i.email === 'zoe@example.com').id;
    assert.equal((await thomas.post(`${members}/remove`, { invite: i2 })).status, 200);
    assert.equal((await (await signIn(base, 'zoe@example.com')).get('/api/docs/d1')).status, 404);
    assert.equal(engine.verify('d1').ok, true);
  } finally { server.close(); }
});

test('requests from other sites, foreign hosts and raw revisions cannot be used against a signed-in person', async () => {
  const { server, port } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  try {
    const t = await signIn(base, 'thomas@example.com');
    await t.post('/api/docs', { title: 'x', html: '<p>a</p><script>steal()</script>' });
    assert.equal((await t.post('/api/docs/d1/restore', { rev: 1 }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await t.post('/api/docs/d1/restore', { rev: 1 }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await browser(base).post('/api/auth/sign-in/local', { email: 'a@b.co' }, { origin: 'https://evil.example' })).status, 403);
    const raw = await t.get('/api/docs/d1/rev/1');
    assert.match(raw.headers.get('content-type'), /text\/plain/); assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await t.get('/')).headers.get('x-frame-options'), 'DENY');
    const status = await new Promise((ok) => http.get({ port, host: '127.0.0.1', path: '/api/docs', headers: { host: 'evil.example' } }, (r) => { r.resume(); ok(r.statusCode); }));
    assert.equal(status, 421);
    await t.post('/api/auth/sign-out'); assert.equal((await t.get('/api/docs')).status, 401);
  } finally { server.close(); }
});

test('local mode: the first person to sign in takes over what the terminal pushed as "me"', async () => {
  const { server, port, auth, engine } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  const cli = (m, p, b, as = 'me') => browser(base).go(m, p, b, { authorization: `Bearer ${auth.localKey}`, 'x-herc-user': as });
  try {
    await cli('POST', '/api/docs', { title: 'old', html: HTML });
    const t = await signIn(base, 'thomas@example.com', 'Thomas');
    assert.equal((await t.get('/api/docs/d1')).body.role, 'owner');
    assert.equal((await (await signIn(base, 'eve@example.com')).get('/api/docs/d1')).status, 404);
    await cli('POST', '/api/docs', { title: 'new', html: HTML });
    assert.equal((await t.get('/api/docs/d2')).body.role, 'owner', '"me" now means that person');
    assert.equal((await cli('GET', '/api/docs/d1', undefined, 'eve@example.com')).status, 404);
    assert.equal(engine.verify('d1').ok, true);
  } finally { server.close(); }
});

async function fakeProvider() {
  const { publicKey, privateKey } = await generateKeyPair('RS256'); const rogue = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', use: 'sig', alg: 'RS256' };
  const st = { claims: {}, rogue: false, codes: new Map() };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, st.issuer); const json = (x) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)); };
    if (u.pathname.endsWith('openid-configuration')) return json({ issuer: st.issuer, authorization_endpoint: `${st.issuer}/authorize`, token_endpoint: `${st.issuer}/token`, jwks_uri: `${st.issuer}/jwks`, id_token_signing_alg_values_supported: ['RS256'] });
    if (u.pathname === '/jwks') return json({ keys: [jwk] });
    if (u.pathname === '/authorize') { st.codes.set('code1', u.searchParams); res.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=code1&state=${u.searchParams.get('state')}` }); return res.end(); }
    let b = ''; for await (const c of req) b += c;
    st.tokenRequest = new URLSearchParams(b); const q = st.codes.get('code1');
    const nonce = q.get('nonce');
    const id_token = await new SignJWT({ ...st.claims, ...(nonce ? { nonce } : {}) }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(st.issuer).setAudience('app').setIssuedAt().setExpirationTime('5m').sign(st.rogue ? rogue.privateKey : privateKey);
    return json({ access_token: 'x', token_type: 'Bearer', id_token });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  st.issuer = `http://127.0.0.1:${server.address().port}`; st.server = server;
  return st;
}

test('company sign-in (OIDC): full round trip, and every way it must refuse', async () => {
  const idp = await fakeProvider();
  const env = { OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: 'app', OIDC_CLIENT_SECRET: 's', ALLOWED_DOMAINS: 'corp.example' };
  const { server, port, auth } = await startServer({ port: 0, config: authConfig(env) }); const base = `http://127.0.0.1:${port}`;
  const attempt = async (claims, { rogue = false } = {}) => {
    idp.claims = claims; idp.rogue = rogue; const b = browser(base);
    const s = await b.post('/api/auth/sign-in/social', { provider: 'oidc', callbackURL: '/d/d1', errorCallbackURL: '/login' });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const cb = (await fetch(s.body.url, { redirect: 'manual' })).headers.get('location');
    const done = await b.get(cb);
    return { b, to: done.location, me: await b.get('/api/me') };
  };
  try {
    assert.equal(auth.localKey, null);
    assert.equal((await browser(base).post('/api/auth/sign-in/local', { email: 'x@corp.example' })).status, 404, 'no password-free door once a provider is set');
    const ok = await attempt({ sub: '1', email: 'Ann@corp.example', email_verified: true, name: 'Ann' });
    assert.match(ok.to, /\/d\/d1$/); assert.equal(ok.me.body.email, 'ann@corp.example'); assert.ok(idp.tokenRequest.get('code_verifier'));
    for (const [why, claims, opt] of [
      ['unverified address', { sub: '2', email: 'bob@corp.example', email_verified: false }],
      ['verification not stated', { sub: '3', email: 'bob@corp.example' }],
      ['address only in preferred_username', { sub: '4', preferred_username: 'ann@corp.example', name: 'x' }],
      ['other domain', { sub: '5', email: 'bob@other.example', email_verified: true }],
      ['forged signature', { sub: '1', email: 'ann@corp.example', email_verified: true }, { rogue: true }],
      ['someone else claiming Ann without proof', { sub: '6', email: 'ann@corp.example', email_verified: false }],
    ]) { const r = await attempt(claims, opt); assert.equal(r.me.status, 401, why); assert.match(r.to ?? '', /\/login\?.*error=/, why); }
  } finally { server.close(); idp.server.close(); }
});

test('company sign-in stores first and last name from given_name and family_name, and leaves out a claim that breaks the name rules (HERC-217 part name-section)', async () => {
  const idp = await fakeProvider();
  const env = { OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: 'app', OIDC_CLIENT_SECRET: 's', ALLOWED_DOMAINS: 'corp.example' };
  const { server, port, auth } = await startServer({ port: 0, config: authConfig(env) }); const base = `http://127.0.0.1:${port}`;
  const signInWith = async (claims) => {
    idp.claims = claims; const b = browser(base);
    const s = await b.post('/api/auth/sign-in/social', { provider: 'oidc', callbackURL: '/', errorCallbackURL: '/login' });
    await b.get((await fetch(s.body.url, { redirect: 'manual' })).headers.get('location'));
    return (await b.get('/api/me')).body;
  };
  try {
    const ana = await signInWith({ sub: '1', email: 'ana@corp.example', email_verified: true, name: 'Ana Ferreira', given_name: 'Ana', family_name: 'Ferreira' });
    assert.deepEqual(auth.nameFields(ana.id), { first: 'Ana', last: 'Ferreira', username: null, show: null });
    assert.equal(ana.name, 'Ana Ferreira', 'the display name stays the provider\'s until the person chooses');
    const bad = await signInWith({ sub: '2', email: 'bo@corp.example', email_verified: true, name: 'Bo', given_name: 'B\u202Eo', family_name: 'x@y' });
    assert.deepEqual(auth.nameFields(bad.id), { first: null, last: null, username: null, show: null });
  } finally { server.close(); idp.server.close(); }
});

test('unsafe configurations do not start', async () => {
  await assert.rejects(startServer({ port: 0, host: '0.0.0.0' }), /without a sign-in method/);
  await assert.rejects(startServer({ port: 0, config: authConfig({ HERC_PUBLIC_URL: 'https://docs.example.com' }) }), /No sign-in method/);
  await assert.rejects(startServer({ port: 0, config: authConfig({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', HERC_PUBLIC_URL: 'http://docs.example.com' }) }), /https/);
  assert.throws(() => authConfig({ GOOGLE_CLIENT_ID: 'a' }), /set together/);
});

test('pherc login: approved in the browser, then the terminal acts as that person until logout', async () => {
  const { server, port } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-'));
  const herc = (...args) => { const c = spawn(process.execPath, ['bin/pherc.js', ...args], { env: { ...process.env, HERC_CONFIG: dir, HERC_DATA: dir, HERC_URL: '', HERC_TOKEN: undefined } }); let o = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; }); return { text: () => o, done: new Promise((r) => c.on('exit', (code) => r({ code, out: o }))) }; };
  try {
    const t = await signIn(base, 'thomas@example.com', 'Thomas');
    const l = herc('login', base);
    for (let i = 0; i < 200 && !/code (\w+)/.test(l.text()); i++) await new Promise((r) => setTimeout(r, 30));
    assert.match(l.text(), /code \w+/); const code = /code (\w+)/.exec(l.text())[1];
    assert.equal((await browser(base).post('/api/auth/device/approve', { userCode: code })).status, 401);
    assert.equal((await t.get(`/device?user_code=${code}`)).status, 200);
    assert.equal((await t.get(`/api/auth/device?user_code=${code}`)).status, 200);
    assert.equal((await t.post('/api/auth/device/approve', { userCode: code })).status, 200);
    const r = await l.done; assert.equal(r.code, 0, r.out);
    assert.equal(fs.statSync(path.join(dir, 'credentials.json')).mode & 0o777, 0o600);
    const push = await herc('push', 'examples/herculaneum-graph.html').done; assert.equal(push.code, 0, push.out);
    assert.equal((await t.get('/api/docs')).body.length, 1);
    assert.match((await herc('whoami').done).out, /thomas@example\.com/);
    const token = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'))).servers[base];
    assert.equal((await herc('logout').done).code, 0);
    assert.equal((await browser(base).get('/api/me', { authorization: `Bearer ${token}` })).status, 401, 'logout ends the session on the server');
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// A stolen terminal token must not list every session's token nor reach anything of the sign-in system.
test('a terminal token, named or not, reaches nothing of the sign-in system, and no answer lists a session token', async () => {
  const { server, port } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  try {
    const t = await signIn(base, 'thomas@example.com', 'Thomas');
    const terminal = async (scope) => {
      const c = (await browser(base).post('/api/auth/device/code', { client_id: 'herc-cli', ...(scope ? { scope } : {}) })).body;
      assert.equal((await t.get(`/api/auth/device?user_code=${c.user_code}`)).status, 200);
      assert.equal((await t.post('/api/auth/device/approve', { userCode: c.user_code })).status, 200);
      const tok = (await browser(base).post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: c.device_code, client_id: 'herc-cli' })).body.access_token;
      assert.match(tok, /^herc_/);
      return { tok, as: { authorization: `Bearer ${tok}` } };
    };
    const plain = await terminal(); const agent = await terminal('agent:Varro');

    const mine = await t.get('/api/auth/list-sessions');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.length, 1, 'approving a terminal makes a token, not a session');
    for (const s of mine.body) assert.equal('token' in s, false, 'list-sessions leaks no token');
    assert.equal(JSON.stringify(mine.body).includes(plain.tok), false);

    for (const x of [plain, agent]) {
      const b = browser(base);
      for (const [method, p] of [['get', '/api/auth/list-sessions'], ['post', '/api/auth/revoke-other-sessions'], ['get', '/api/auth/get-session']]) assert.equal((await b[method](p, ...(method === 'post' ? [{}, x.as] : [x.as]))).status, 403, p);
      assert.equal((await b.get('/api/me', x.as)).status, 200, 'its own token still works');
    }
    assert.equal((await browser(base).post('/api/auth/sign-out', {}, agent.as)).status, 200, 'sign-out, the call of pherc 0.1.x, ends the token it carries');
    assert.equal((await browser(base).get('/api/me', agent.as)).status, 401);
    assert.equal((await browser(base).post('/api/tokens/self/revoke', {}, plain.as)).status, 200);
    assert.equal((await browser(base).get('/api/me', plain.as)).status, 401);
  } finally { server.close(); }
});
