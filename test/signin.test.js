import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';
import { run } from '../src/admin.js';
import { browser } from './helpers.js';

test('on a server with mail, the emailed link only opens the page where the password is chosen; the password then signs in', async () => {
  const mail = [];
  // npm run check must not depend on an outside service, so the breach check is off here and a request to it fails this test.
  // test/signup.test.js owns the check with a stand-in; test/live/pwned.test.js (npm run test:live) asks the real service.
  const config = authConfig({ SMTP_URL: 'smtp://unused', MAIL_FROM: 'h@acme.com', ALLOWED_DOMAINS: 'acme.com', HERC_PWNED: '0' });
  const app = await startServer({ port: 0, config, mailer: async (m) => mail.push(m) });
  const base = `http://127.0.0.1:${app.port}`;
  const real = globalThis.fetch; const outside = [];
  globalThis.fetch = async (u, o) => {
    if (String(u).startsWith('https://api.pwnedpasswords.com/')) { outside.push(String(u)); throw new TypeError('fetch failed'); }
    return real(u, o);
  };
  const tokenOf = (m) => new URL(m.text.match(/https?:\S+/)[0]).searchParams.get('token');
  try {
    const a = browser(base);
    assert.equal((await a.post('/api/auth/herc/link', { email: 'eve@evil.org' })).status, 403);
    assert.equal(mail.length, 0);
    assert.equal((await a.post('/api/auth/sign-up/email', { email: 'x@acme.com', password: 'a-long-password-1', name: 'x' })).status, 400, 'no sign-up with a password');
    assert.equal((await a.post('/api/auth/sign-in/magic-link', { email: 'ann@acme.com' })).status, 404, 'the link alone is no way to sign in');
    assert.equal((await a.post('/api/auth/herc/link', { email: 'Ann@acme.com' })).status, 200);
    assert.equal(mail[0].to, 'ann@acme.com');
    const token = tokenOf(mail[0]);
    assert.equal((await a.get('/api/me')).status, 401, 'asking for a link signs nobody in');
    assert.equal((await a.get(`/login/link?token=${token}`)).status, 200);
    assert.equal((await a.get('/api/me')).status, 401, 'opening the page signs nobody in');
    assert.equal((await a.post('/api/auth/herc/link/complete', { token, password: 'short' })).status, 400);
    const chosen = await a.post('/api/auth/herc/link/complete', { token, password: 'a-long-password-1' });
    assert.equal(chosen.status, 200);
    assert.equal((await a.get('/api/me')).body.email, 'ann@acme.com');
    assert.deepEqual(outside, [], 'with the check off, choosing a password reaches no outside service');
    const b = browser(base);
    assert.equal((await b.post('/api/auth/herc/link/complete', { token, password: 'a-long-password-2' })).status, 400, 'the link works once');
    assert.equal((await b.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: 'wrong-password-123' })).status, 401);
    assert.equal((await b.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: 'a-long-password-1' })).status, 200);
    assert.equal((await b.get('/api/me')).body.email, 'ann@acme.com');

    assert.equal((await a.post('/api/account/password', { password: 'a-long-password-22', current: 'wrong-password-123' })).status, 403);
    assert.equal((await a.post('/api/account/password', { password: 'short', current: 'a-long-password-1' })).status, 400);
    assert.equal((await a.post('/api/account/password', { password: 'a-long-password-22', current: 'a-long-password-1' })).status, 200);
    for (let i = 0; i < 2; i++) await a.post('/api/auth/herc/link', { email: 'ann@acme.com' });
    assert.equal((await a.post('/api/auth/herc/link', { email: 'ann@acme.com' })).status, 429, 'nobody can flood an inbox');
  } finally { globalThis.fetch = real; app.server.close(); }
});

test('passwords without a mail server: the admin creates, resets, suspends and erases accounts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-'));
  const env = { HERC_PASSWORD: '1', HERC_DATA: dir };
  const app = await startServer({ port: 0, dataDir: dir, dbFile: path.join(dir, 'herculaneum.db'), config: authConfig(env) });
  const base = `http://127.0.0.1:${app.port}`;
  const said = []; const admin = (...args) => run(args, { env: { ...env, PORT: String(app.port) }, out: (x) => said.push(x) }).then(() => said.at(-1));
  try {
    const page = (await browser(base).get('/login')).body;
    assert.match(page, /type="password"/); assert.doesNotMatch(page, /Email me|Local mode/);
    assert.equal((await browser(base).post('/api/auth/sign-in/local', { email: 'a@b.co' })).status, 404);
    const { password } = await admin('add-user', 'Ann@acme.com', 'Ann', 'Lee');
    const a = browser(base);
    assert.equal((await a.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password })).status, 200);
    assert.equal((await a.get('/api/me')).body.name, 'Ann Lee');
    await a.post('/api/docs', { title: 'Plan', html: '<p>a</p>' });
    const { link } = (await a.post('/api/docs/d1/access', { link: true })).body;
    assert.equal((await fetch(link.replace(/^https?:\/\/[^/]+/, base))).status, 200);

    const fresh = (await admin('reset-password', 'ann@acme.com')).password;
    assert.equal((await a.get('/api/me')).status, 401, 'a reset signs them out');
    assert.equal((await a.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: fresh })).status, 200);

    await admin('suspend', 'ann@acme.com');
    assert.equal((await a.get('/api/me')).status, 401);
    await a.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: fresh });
    assert.equal((await a.get('/api/me')).status, 401, 'signing in again does not help');
    assert.equal((await fetch(link.replace(/^https?:\/\/[^/]+/, base))).status, 404);
    await admin('unsuspend', 'ann@acme.com');
    await admin('erase-user', 'ann@acme.com');
    assert.equal((await a.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: fresh })).status, 401);
    const owner = Object.keys(app.engine.store.loadDoc('d1').members)[0];
    assert.match(app.engine.store.getUser(owner).display_name, /^erased-/);
    assert.equal(app.engine.doc('d1'), null, 'the document only they owned is hidden, not left without a manager');
  } finally { app.server.close(); }
});

test('which settings open the server to strangers', async () => {
  const open = async (env) => { const app = await startServer({ port: 0, config: authConfig(env), mailer: async () => {} }); app.server.close(); return app.auth.open; };
  const smtp = { SMTP_URL: 'smtp://unused', MAIL_FROM: 'h@acme.com' };
  assert.equal(await open(smtp), true);
  assert.equal(await open({ ...smtp, ALLOWED_DOMAINS: 'acme.com' }), false);
  assert.equal(await open({ HERC_PASSWORD: '1' }), false);
  assert.throws(() => authConfig({ SMTP_URL: 'smtp://x' }), /set together/);
  assert.throws(() => authConfig({ CLAUDE_CLIENT_ID: 'x' }), /set together/);
  assert.equal(serverSettings({}).limits.docs, 0);
  assert.ok(serverSettings({ HERC_WORKSPACES: 'multi' }).limits.docs > 0);
});

// Alpha review F77: a link verified by GET let another site sign a visitor into the attacker's account (login CSRF). Now the emailed link's page only opens on GET, and the password is set by a same-site POST.
test('F77: opening the emailed link signs no one in, and a cross-site POST to the completion is refused without using the link up', async () => {
  const mail = [];
  const config = authConfig({ SMTP_URL: 'smtp://unused', MAIL_FROM: 'h@acme.com', ALLOWED_DOMAINS: 'acme.com', HERC_PWNED: '0' });
  const app = await startServer({ port: 0, config, mailer: async (m) => mail.push(m) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const a = browser(base);
    assert.equal((await a.post('/api/auth/herc/link', { email: 'ann@acme.com' })).status, 200);
    const token = new URL(mail[0].text.match(/https?:\S+/)[0]).searchParams.get('token');
    const opened = await a.get(`/login/link?token=${token}`);
    assert.equal(opened.status, 200);
    assert.equal(a.cookies().length, 0, 'the GET sets no cookie');
    assert.equal((await a.get('/api/me')).status, 401, 'the GET creates no session');
    const body = { token, password: 'a-long-password-1' };
    assert.equal((await a.post('/api/auth/herc/link/complete', body, { origin: 'https://evil.example' })).status, 403, 'another origin');
    assert.equal((await a.post('/api/auth/herc/link/complete', body, { 'sec-fetch-site': 'cross-site' })).status, 403, 'the browser says cross-site');
    assert.equal(a.cookies().length, 0);
    assert.equal((await a.get('/api/me')).status, 401, 'the refused POSTs created no session');
    assert.equal((await a.post('/api/auth/herc/link/complete', body)).status, 200, 'the same-site POST still works: the refusals did not use the link up');
    assert.equal((await a.get('/api/me')).body.email, 'ann@acme.com');
  } finally { app.server.close(); }
});
