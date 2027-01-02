// Personal tokens for agents and the CLI (decision 0028): a person sees, limits and revokes them. The server is the real one over HTTP;
// the world (mail in a list, stand-ins for Turnstile and Have I Been Pwned) is in helpers-signup.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { startServer } from '../src/server.js';
import { serverSettings } from '../src/settings.js';
import { TOKEN_DAYS, MAX_TOKENS, bearerSecret, newSecret, wellFormed } from '../src/tokens.js';
import { browser } from './helpers.js';
import { world as bare, PASSWORD } from './helpers-signup.js';

const DAY = 86_400_000;
const world = (o = {}) => bare({ ...o, env: { HERC_PASSWORD: '1', HERC_TRUST_PROXY: '1', ...o.env } });
const as = (secret) => ({ authorization: `Bearer ${secret}` });
const call = (w, secret) => async (method, p, body) => {
  const r = await fetch(w.base + p, { method, headers: { 'content-type': 'application/json', origin: w.base, ...as(secret) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j, headers: r.headers };
};
/** The Account page's way to make a token: read or agent. */
const make = async (b, o = {}) => { const r = await b.post('/api/tokens', { name: 'notes', kind: 'read', ...o }); return { ...r, secret: r.body.secret, token: r.body.token }; };
/** pherc login's way: a code, approved in the browser, exchanged for a token. */
let caller = 0;
const login = async (w, b, scope) => {
  const t = browser(w.base);
  const ip = { 'x-forwarded-for': `10.9.${(caller >> 8) & 255}.${caller++ & 255}` }; // the server counts per caller address; each sign-in here comes from a new one
  const code = (await t.post('/api/auth/device/code', { client_id: 'herc-cli', ...(scope ? { scope } : {}) }, ip)).body;
  const seen = await b.get(`/api/auth/device?user_code=${code.user_code}`, ip); assert.equal(seen.status, 200, JSON.stringify(seen.body));
  const ok = await b.post('/api/auth/device/approve', { userCode: code.user_code }, ip); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  return (await t.post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' }, ip)).body;
};
const rows = (w) => { const db = w.authDb(); try { return db.prepare('SELECT * FROM herc_token ORDER BY created, id').all(); } finally { db.close(); } };

test('the secret is herc_, 32 random bytes and a checksum; a mistyped or cut-off one is turned away', () => {
  const s = newSecret();
  assert.match(s, /^herc_[A-Za-z0-9_-]{43}[0-9a-f]{8}$/, '32 bytes are 43 base64url characters, then an 8-digit checksum');
  assert.equal(wellFormed(s), true);
  assert.equal(wellFormed(s.slice(0, -1)), false, 'cut off');
  assert.equal(wellFormed(`${s.slice(0, 10)}${s[10] === 'a' ? 'b' : 'a'}${s.slice(11)}`), false, 'one character changed');
  assert.notEqual(newSecret(), s);
  assert.equal(bearerSecret(`Bearer ${s}`), s); assert.equal(bearerSecret(`bearer ${s}`), s); assert.equal(bearerSecret(`Basic ${s}`), null); assert.equal(bearerSecret(s), null);
});

test('a token is made on the Account page, shown once, kept only as a hash, accepted only as a Bearer header, and Revoke stops it at once', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const made = await make(ann.b, { name: 'notes', days: 30 });
    assert.equal(made.status, 201);
    assert.match(made.secret, /^herc_/);
    assert.deepEqual([made.token.name, made.token.kind, made.token.last4, made.token.madeBy], ['notes', 'read', made.secret.slice(-4), 'Account page']);
    const list = (await ann.b.get('/api/tokens')).body.tokens;
    assert.equal(list.length, 1); assert.ok(!JSON.stringify(list).includes(made.secret), 'the list never shows the secret again');
    const stored = rows(w);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].hash, createHash('sha256').update(made.secret).digest('hex'), 'only the SHA-256 is kept');
    assert.ok(!JSON.stringify(stored).includes(made.secret));

    const me = await call(w, made.secret)('GET', '/api/me');
    assert.equal(me.status, 200); assert.equal(me.body.email, 'ann@example.org');
    assert.deepEqual([me.body.token.kind, me.body.token.name], ['read', 'notes']);
    assert.ok(me.headers.get('herc-token-ends'), 'every answer says when the token ends');
    const used = (await ann.b.get('/api/tokens')).body.tokens[0];
    assert.ok(used.lastUsed > 0); assert.ok(used.lastAddress, 'the last caller address is kept');

    for (const [name, headers, url] of [['cookie', { cookie: `better-auth.session_token=${made.secret}` }, '/api/me'], ['query', {}, `/api/me?token=${made.secret}&access_token=${made.secret}`], ['basic', { authorization: `Basic ${made.secret}` }, '/api/me'], ['bare header', { authorization: made.secret }, '/api/me']]) {
      assert.equal((await fetch(w.base + url, { headers })).status, 401, name);
    }
    const flipped = `${made.secret.slice(0, 20)}${made.secret[20] === 'a' ? 'b' : 'a'}${made.secret.slice(21)}`;
    assert.equal((await call(w, flipped)('GET', '/api/me')).status, 401, 'a secret with a wrong checksum');

    assert.equal((await ann.b.post(`/api/tokens/${made.token.id}/revoke`, {})).status, 200);
    assert.equal((await call(w, made.secret)('GET', '/api/me')).status, 401, 'the very next request after Revoke is refused');
    assert.equal(rows(w).length, 0);
    assert.equal((await ann.b.post(`/api/tokens/${made.token.id}/revoke`, {})).status, 404);
  } finally { w.close(); }
});

test('what each kind may do: read gets GET only (not a page\'s access settings), agent keeps decision 0018\'s list, full is a person\'s terminal; none makes tokens or approves anything', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org'); const bob = await w.join('bob@example.org');
    const doc = (await ann.b.post('/api/docs', { title: 'Plan', html: '<p>un</p><p>deux</p>' })).body.id;
    await ann.b.post(`/api/docs/${doc}/members`, { user: 'bob@example.org', role: 'editor' });
    const read = call(w, (await make(ann.b, { kind: 'read', name: 'lecteur' })).secret);
    const agent = call(w, (await make(ann.b, { kind: 'agent', name: 'Atlas' })).secret);
    const full = call(w, (await login(w, ann.b)).access_token);

    assert.equal((await read('GET', `/api/docs/${doc}`)).status, 200);
    assert.equal((await read('GET', '/api/docs')).status, 200);
    assert.equal((await read('GET', `/api/docs/${doc}/access`)).status, 403, 'the access settings hold the read-only link');
    await ann.b.post(`/api/docs/${doc}/access`, { link: true });
    assert.match((await ann.b.get(`/api/docs/${doc}/members`)).body.access.link, /^http/);
    assert.equal((await read('GET', `/api/docs/${doc}/members`)).body.access.link, null, 'the member list holds the link too, and a read token never gets it');
    assert.equal((await read('POST', `/api/docs/${doc}/comments`, { body: 'x' })).status, 403);
    assert.equal((await read('POST', '/api/docs', { title: 'T', html: '<p>x</p>' })).status, 403);
    assert.equal((await read('POST', '/api/notifications/read', {})).status, 403);

    assert.equal((await agent('GET', `/api/docs/${doc}/access`)).status, 403);
    assert.equal((await agent('POST', `/api/docs/${doc}/comments`, { body: 'from Atlas' })).body.comment.channel, 'Atlas');
    assert.equal((await agent('POST', `/api/docs/${doc}/members`, { user: 'bob@example.org', role: 'owner' })).status, 403);
    assert.equal((await agent('POST', `/api/docs/${doc}/delete`, { title: 'Plan' })).status, 403);
    const refused = await full('POST', `/api/docs/${doc}/delete`, { title: 'Plan' }); // the owner's own full token: deleting a page is browser-only (owner-delete plan, 'Browser only')
    assert.equal(refused.status, 403, 'a full token cannot delete a page');
    assert.equal(refused.body.reason, 'browser');
    assert.match(refused.body.open, new RegExp(`/d/${doc}$`));
    assert.equal((await read('POST', `/api/docs/${doc}/delete`, { title: 'Plan' })).status, 403);
    assert.equal((await ann.b.get(`/api/docs/${doc}`)).status, 200, 'the page is still there');
    assert.equal((await agent('POST', '/api/docs', { title: 'Atlas page', html: '<p>x</p>' })).status, 201);

    assert.equal((await full('POST', `/api/docs/${doc}/comments`, { body: 'from the terminal' })).body.comment.channel, 'pherc');
    assert.equal((await full('GET', `/api/docs/${doc}/access`)).status, 200, 'a full token has a person\'s pherc rights');
    const prop = (await bob.b.post(`/api/docs/${doc}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>y</p>' }] })).body.proposal;
    assert.equal((await full('POST', `/api/proposals/${prop.id}/accept`, {})).status, 403, 'every token counts as a terminal for browser-only acts');
    assert.equal((await agent('POST', `/api/proposals/${prop.id}/accept`, {})).status, 403);

    const code = (await browser(w.base).post('/api/auth/device/code', { client_id: 'herc-cli' })).body;
    for (const [name, c] of [['read', read], ['agent', agent], ['full', full]]) {
      for (const [method, p, body] of [['GET', '/api/tokens'], ['POST', '/api/tokens', { name: 'x', kind: 'read' }], ['POST', '/api/tokens/revoke-all', {}], ['POST', '/api/auth/device/approve', { userCode: code.user_code }],
        ['POST', '/api/account/password', { password: 'une-longue-phrase-rare-55', current: PASSWORD }], ['POST', '/api/account/password-link', {}], ['POST', '/api/account/delete', { confirm: 'ann@example.org' }]]) {
        assert.equal((await c(method, p, body)).status, 403, `${name}: ${method} ${p}`);
      }
    }
    assert.equal((await ann.b.get('/api/auth/device?user_code=' + code.user_code)).body.status, 'pending', 'nothing was approved');
    assert.equal((await ann.b.get('/api/tokens')).body.tokens.length, 3, 'no token made another');
    assert.equal((await ann.b.get('/api/me')).status, 200, 'the account is still there');
  } finally { w.close(); }
});

test('the Account page makes read or agent tokens only, with a name and 1 to 90 days (30 by default)', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    assert.deepEqual([TOKEN_DAYS.default, TOKEN_DAYS.max], [30, 90]);
    const day = (t) => Math.round((t.ends - t.created) / DAY);
    assert.equal(day((await make(ann.b)).token), 30, '30 days when no number is given');
    assert.equal(day((await make(ann.b, { days: 90 })).token), 90);
    assert.equal(day((await make(ann.b, { days: 1 })).token), 1);
    for (const days of [91, 0, -1, 1.5, 'x', 365]) assert.equal((await make(ann.b, { days })).status, 400, `${days} days`);
    assert.equal((await make(ann.b, { kind: 'full' })).status, 400, 'a full token comes only from pherc login');
    assert.match((await make(ann.b, { kind: 'full' })).body.message, /pherc login/);
    for (const kind of ['admin', undefined, 'FULL']) assert.equal((await ann.b.post('/api/tokens', { name: 'x', kind })).status, 400, String(kind));
    for (const name of ['', '   ', 'x'.repeat(41)]) assert.equal((await make(ann.b, { name })).status, 400, `name ${name.length}`);
    for (const name of ['browser', 'PHERC', '<b>']) assert.equal((await make(ann.b, { kind: 'agent', name })).status, 400, `agent ${name}`);
    assert.equal((await make(ann.b, { kind: 'agent', name: 'Atlas' })).token.kind, 'agent');
    assert.equal((await ann.b.get('/api/tokens')).body.tokens.length, 4);
    for (let i = 4; i < MAX_TOKENS; i++) assert.equal((await make(ann.b, { name: `t${i}` })).status, 201);
    assert.equal((await make(ann.b, { name: 'one too many' })).status, 409, 'a person holds a bounded number');
  } finally { w.close(); }
});

test('the end date is fixed: using a token never renews it, an expired one is refused and its row purged', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  try {
    const ann = await w.join('ann@example.org');
    const made = await make(ann.b, { days: 30 }); const c = call(w, made.secret);
    const ends = made.token.ends;
    for (let d = 0; d < 29; d++) { clock += DAY; assert.equal((await c('GET', '/api/me')).status, 200, `day ${d + 1}`); }
    assert.equal((await ann.b.get('/api/tokens')).body.tokens[0].ends, ends, 'used every day, the end date did not move');
    clock = ends - 1; assert.equal((await c('GET', '/api/me')).status, 200, 'the last millisecond');
    clock = ends; assert.equal((await c('GET', '/api/me')).status, 401, 'at its end');
    assert.equal((await ann.b.get('/api/tokens')).body.tokens.length, 0, 'an expired token is not listed');

    const stale = await make(ann.b, { days: 1, password: PASSWORD }); const legacy = await login(w, ann.b);
    clock += 2 * DAY; w.server.close();
    const again = await startServer({ port: 0, dataDir: w.dir, dbFile: path.join(w.dir, 'herculaneum.db'), config: w.config, settings: serverSettings({ HERC_WORKSPACES: 'multi', HERC_TRUST_PROXY: '1' }), mailer: async () => {}, now: () => clock });
    try {
      assert.ok(stale.secret && legacy.access_token);
      assert.equal(rows(w).filter((r) => r.ends <= clock).length, 0, 'expired rows were purged when the server started');
    } finally { again.server.close(); }
  } finally { w.close(); }
});

test('a token from a session older than an hour needs the password; a wrong one is refused and counted like a sign-in; each token is mailed', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  try {
    const ann = await w.join('ann@example.org');
    const before = w.mail.length;
    assert.equal((await make(ann.b)).status, 201, 'signed in minutes ago: no password asked');
    const note = w.mail.slice(before).find((m) => m.to === 'ann@example.org');
    assert.match(note.subject, /token was made/i); assert.match(note.text, /read token named "notes"/);
    assert.ok(!note.text.includes('herc_'), 'the mail never carries the secret');
    assert.equal((await ann.b.get('/api/tokens')).body.fresh, true);

    clock += 61 * 60_000;
    assert.equal((await ann.b.get('/api/tokens')).body.fresh, false);
    const bare = await make(ann.b); assert.equal(bare.status, 403); assert.equal(bare.body.needPassword, true);
    const wrong = await make(ann.b, { password: 'une-autre-phrase-rare-71' }); assert.equal(wrong.status, 403);
    const made = await make(ann.b, { password: PASSWORD }); assert.equal(made.status, 201);
    assert.equal((await ann.b.get('/api/tokens')).body.tokens.length, 2, 'only the two good ones were made');

    // Ten wrong passwords pause the address, as at sign-in; the right one is then refused too.
    for (let i = 0; i < 10; i++) await make(ann.b, { password: `faux-${i}-mot-de-passe-xx` });
    assert.equal((await make(ann.b, { password: PASSWORD })).status, 429, 'the pause applies to making tokens');
  } finally { w.close(); }
});

test('pherc login hands the terminal a full token, pherc login --agent an agent token; no session is made, and the sign-in names the end date', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const sessions = () => { const db = w.authDb(); try { return db.prepare('SELECT COUNT(*) AS n FROM session').get().n; } finally { db.close(); } };
    const n = sessions();
    const mailed = w.mail.length;
    const full = await login(w, ann.b); const agent = await login(w, ann.b, 'agent:Atlas');
    const notes = w.mail.slice(mailed).filter((m) => m.to === 'ann@example.org' && /token was made/i.test(m.subject));
    assert.equal(notes.length, 2, 'each pherc login mails the person');
    assert.match(notes[0].text, /^A full token named "pherc \d{4}-\d\d-\d\d" was made .* by pherc login/);
    assert.match(notes[1].text, /^An agent token for Atlas named "Atlas"/);
    assert.ok(!notes.some((m) => m.text.includes(full.access_token) || m.text.includes(agent.access_token)), 'the mail never carries the secret');
    assert.equal(sessions(), n, 'approving a terminal makes no session');
    assert.match(full.access_token, /^herc_/);
    assert.deepEqual([full.herc_kind, agent.herc_kind], ['full', 'agent']);
    const rowsNow = rows(w);
    assert.deepEqual(rowsNow.map((r) => [r.kind, r.made_by]), [['full', 'pherc login'], ['agent', 'pherc login']]);
    assert.equal(full.herc_ends, rowsNow[0].ends); assert.equal(Math.round((full.herc_ends - rowsNow[0].created) / DAY), 30);
    assert.equal(rowsNow[1].name, 'Atlas');
    assert.equal((await call(w, agent.access_token)('GET', '/api/me')).body.agent, 'Atlas');
    assert.equal((await call(w, full.access_token)('GET', '/api/me')).body.token.kind, 'full');
    const listed = (await ann.b.get('/api/tokens')).body.tokens;
    assert.deepEqual(listed.map((t) => t.kind).sort(), ['agent', 'full']);

    // pherc logout: the token ends on the server, only that one.
    assert.equal((await call(w, full.access_token)('POST', '/api/tokens/self/revoke', {})).status, 200);
    assert.equal((await call(w, full.access_token)('GET', '/api/me')).status, 401);
    assert.equal((await call(w, agent.access_token)('GET', '/api/me')).status, 200);
    assert.equal((await ann.b.post('/api/tokens/self/revoke', {})).status, 403, 'a browser has no token to revoke');
  } finally { w.close(); }
});

test('the approval page names when the sign-in ends', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const page = (await ann.b.get('/device')).body;
    const ends = new Date(Date.now() + 30 * DAY);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    assert.ok(page.includes(`${ends.getUTCDate()} ${months[ends.getUTCMonth()]} ${ends.getUTCFullYear()}`), 'the date 30 days on, in the page the person approves from');
  } finally { w.close(); }
});

test('a token ends with a password reset, an admin reset, suspension, denial, erasure and account deletion; a password change keeps it; other people\'s tokens stay', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock, rates: { accountsPerIp: 50 } });
  try {
    const bob = await w.join('bob@example.org'); const bobToken = (await make(bob.b)).secret;
    const fresh = async (email) => { const p = await w.join(email); return { ...p, secrets: [(await make(p.b)).secret, (await login(w, p.b)).access_token] }; };
    const alive = async (p, expected, why) => { for (const s of p.secrets) assert.equal((await call(w, s)('GET', '/api/me')).status, expected, why); };

    const a = await fresh('ann@example.org'); await alive(a, 200, 'made');
    assert.equal((await a.b.post('/api/account/password', { current: PASSWORD, password: 'une-nouvelle-phrase-rare-66' })).status, 200);
    await alive(a, 200, 'a password change keeps tokens');
    const forgot = browser(w.base); const { token } = await w.ask(forgot, 'ann@example.org');
    assert.equal((await w.choose(forgot, token, PASSWORD)).status, 200);
    await alive(a, 401, 'a reset through the link ends them'); assert.equal(rows(w).filter((r) => r.user_id === a.id).length, 0, 'and deletes the rows');

    clock += 11 * 60_000;
    const c = await fresh('cleo@example.org');
    await w.admin('reset-password', 'cleo@example.org'); await alive(c, 401, 'admin reset-password');
    const d = await fresh('dora@example.org'); await w.admin('suspend', 'dora@example.org'); await alive(d, 401, 'suspend');
    assert.equal(rows(w).filter((r) => r.user_id === d.id).length, 0, 'suspending deletes the rows, so unsuspending brings nothing back');
    await w.admin('unsuspend', 'dora@example.org'); await alive(d, 401, 'unsuspend');
    const e = await fresh('emma@example.org'); await w.admin('deny', 'emma@example.org'); await alive(e, 401, 'deny');
    const f = await fresh('fred@example.org'); await w.admin('erase-user', 'fred@example.org'); await alive(f, 401, 'erase-user');
    const g = await fresh('gina@example.org');
    assert.equal((await g.b.post('/api/account/delete', { confirm: 'gina@example.org' })).status, 200); await alive(g, 401, 'account deletion');
    const h = await fresh('hugo@example.org');
    assert.equal((await h.b.post('/api/tokens/revoke-all', {})).body.revoked, 2); await alive(h, 401, 'Revoke all');

    assert.equal((await call(w, bobToken)('GET', '/api/me')).status, 200, 'another person\'s token was never touched');
    assert.equal(rows(w).length, 1);
  } finally { w.close(); }
});

test('tokens made before this change do not exist: sessions that came from the device flow end when the server starts', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const db = w.authDb();
    const user = db.prepare('SELECT id FROM "user" WHERE email = ?').get('ann@example.org').id;
    const exp = new Date(Date.now() + 20 * DAY).toISOString(), now = new Date().toISOString();
    for (const t of ['old-device-session-aaaaaaaaaaaaaaaaaaaaaaaa', 'old-device-agent-bbbbbbbbbbbbbbbbbbbbbbbbbbbb']) db.prepare('INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)').run(`s-${t}`, exp, t, now, now, user);
    db.exec('CREATE TABLE herc_device_session (token TEXT PRIMARY KEY, agent TEXT, created_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO herc_device_session VALUES (?, ?, ?)').run('old-device-session-aaaaaaaaaaaaaaaaaaaaaaaa', null, Date.now());
    db.prepare('INSERT INTO herc_device_session VALUES (?, ?, ?)').run('old-device-agent-bbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Atlas', Date.now());
    db.close();
    const old = () => browser(w.base).get('/api/me', as('old-device-session-aaaaaaaaaaaaaaaaaaaaaaaa'));
    assert.equal((await old()).status, 200, 'before the deploy, the session was a working bearer');
    w.server.close();
    const again = await startServer({ port: 0, dataDir: w.dir, dbFile: path.join(w.dir, 'herculaneum.db'), config: w.config, settings: serverSettings({ HERC_WORKSPACES: 'multi' }), mailer: async () => {} });
    try {
      const after = w.authDb();
      try {
        assert.equal(after.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'herc_device_session'").get().n, 0, 'the old table is gone');
        assert.equal(after.prepare("SELECT COUNT(*) AS n FROM session WHERE token LIKE 'old-device-%'").get().n, 0, 'the device-flow sessions ended');
        assert.ok(after.prepare('SELECT COUNT(*) AS n FROM session').get().n >= 1, 'the browser session stayed');
      } finally { after.close(); }
      assert.equal((await browser(`http://127.0.0.1:${again.port}`).get('/api/me', as('old-device-session-aaaaaaaaaaaaaaaaaaaaaaaa'))).status, 401, 'the terminal has to sign in again');
    } finally { again.server.close(); }
  } finally { w.close(); }
});

test('the Account page offers the token list to a browser and not to a terminal', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const full = (await login(w, ann.b)).access_token;
    assert.match((await ann.b.get('/account')).body, /"tokens":true/);
    const viaToken = await (await fetch(`${w.base}/account`, { headers: as(full) })).text();
    assert.match(viaToken, /"tokens":false/);
  } finally { w.close(); }
});

// The real pherc process against the real server: login mints a token, whoami shows kind and end, a token about to end warns, logout revokes.
test('pherc login, whoami, the warning under 7 days, and logout, with the real command', async () => {
  const w = await world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-tok-'));
  const herc = (args, env = {}) => { const c = spawn(process.execPath, ['bin/pherc.js', ...args], { env: { ...process.env, HERC_CONFIG: dir, HERC_DATA: dir, HERC_URL: w.base, HERC_TOKEN: '', ...env } }); let o = '', e = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { e += x; }); return { out: () => o, done: new Promise((r) => c.on('close', (code) => r({ code, out: o, err: e }))) }; };
  try {
    const ann = await w.join('ann@example.org');
    const l = herc(['login']);
    for (let i = 0; i < 200 && !/code (\w+)/.test(l.out()); i++) await new Promise((r) => setTimeout(r, 30));
    const code = /code (\w+)/.exec(l.out())[1];
    await ann.b.get(`/api/auth/device?user_code=${code}`);
    assert.equal((await ann.b.post('/api/auth/device/approve', { userCode: code })).status, 200);
    const done = await l.done; assert.equal(done.code, 0, done.err);
    assert.match(done.out, /full token\)\. The token ends on \d{4}-\d\d-\d\d/);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'credentials.json'))).servers[w.base];
    assert.match(saved, /^herc_/);
    const who = await herc(['whoami']).done;
    assert.equal(who.code, 0, who.err);
    assert.equal(JSON.parse(who.out).token.kind, 'full'); assert.ok(JSON.parse(who.out).token.ends > new Date().toISOString());
    assert.equal(who.err, '', 'a token with 30 days left warns of nothing');

    const soon = (await make(ann.b, { days: 5, name: 'short' })).secret;
    const warned = await herc(['whoami'], { HERC_TOKEN: soon }).done;
    assert.equal(warned.code, 0, warned.err);
    assert.match(warned.err, /this sign-in ends on \d{4}-\d\d-\d\d \(5 days left\)\. Run: pherc login/);
    assert.equal((warned.err.match(/warning/g) ?? []).length, 1, 'once per run');

    const old = (await login(w, ann.b)).access_token;
    const out = await fetch(`${w.base}/api/auth/sign-out`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...as(old) }, body: '{}' });
    assert.equal(out.status, 200, 'pherc 0.1.x logs out through sign-out');
    assert.equal((await call(w, old)('GET', '/api/me')).status, 401, 'which ends the token it carries');
    assert.equal((await call(w, saved)('GET', '/api/me')).status, 200, 'and no other');

    assert.equal((await herc(['logout']).done).code, 0);
    assert.equal((await call(w, saved)('GET', '/api/me')).status, 401, 'logout revoked the token on the server');
    assert.equal((await ann.b.get('/api/tokens')).body.tokens.length, 1, 'only the logged-out terminals\' tokens went');
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
