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

test('email link: one use, proves the address, then a password can be set', async () => {
  const mail = [];
  const config = authConfig({ SMTP_URL: 'smtp://unused', MAIL_FROM: 'h@acme.com', HERC_PASSWORD: '1', ALLOWED_DOMAINS: 'acme.com' });
  const app = await startServer({ port: 0, config, mailer: async (m) => mail.push(m) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const a = browser(base);
    assert.equal((await a.post('/api/auth/sign-in/magic-link', { email: 'eve@evil.org' })).status, 403);
    assert.equal(mail.length, 0);
    assert.equal((await a.post('/api/auth/sign-up/email', { email: 'x@acme.com', password: 'a-long-password-1', name: 'x' })).status, 400, 'no sign-up with a password');
    assert.equal((await a.post('/api/auth/sign-in/magic-link', { email: 'Ann@acme.com', callbackURL: '/' })).status, 200);
    assert.equal(mail[0].to, 'ann@acme.com');
    const token = new URL(mail[0].text.match(/https?:\S+/)[0]).searchParams.get('token');
    assert.equal((await a.get('/api/me')).status, 401, 'asking for a link signs nobody in');
    assert.equal((await a.get(`/login/link?token=${token}`)).status, 200);
    const verify = `/api/auth/magic-link/verify?token=${token}&callbackURL=%2F&errorCallbackURL=%2Flogin`;
    assert.equal((await a.get(verify)).status, 302);
    assert.equal((await a.get('/api/me')).body.email, 'ann@acme.com');
    const b = browser(base); await b.get(verify);
    assert.equal((await b.get('/api/me')).status, 401, 'the link works once');

    assert.equal((await a.post('/api/account/password', { password: 'short' })).status, 400);
    assert.equal((await a.post('/api/account/password', { password: 'a-long-password-1' })).status, 200);
    assert.equal((await a.post('/api/account/password', { password: 'a-long-password-2' })).status, 403, 'changing it takes the current one');
    assert.equal((await b.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: 'wrong-password-123' })).status, 401);
    assert.equal((await b.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: 'a-long-password-1' })).status, 200);
    assert.equal((await b.get('/api/me')).body.email, 'ann@acme.com');
    for (let i = 0; i < 2; i++) await a.post('/api/auth/sign-in/magic-link', { email: 'ann@acme.com' });
    assert.equal((await a.post('/api/auth/sign-in/magic-link', { email: 'ann@acme.com' })).status, 429, 'nobody can flood an inbox');
  } finally { app.server.close(); }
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
    assert.match(app.engine.store.getUser(app.engine.doc('d1') && Object.keys(app.engine.doc('d1').members)[0]).display_name, /^erased-/);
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
