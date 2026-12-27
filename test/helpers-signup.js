// The alpha's world for tests: a server with mail, Turnstile and open sign-up, over real HTTP. Mail goes to a list, Cloudflare's
// verification and Have I Been Pwned to local stand-ins; everything else is the real server.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';
import { run } from '../src/admin.js';
import { browser } from './helpers.js';

export const GOOD = 'valid-token';
export const HTML = '<h1>Plan du trimestre</h1><p>Budget, calendrier, risques.</p>';
/** A password that is long enough and in no breach list. */
export const PASSWORD = 'une-phrase-peu-probable-93';

/** Cloudflare's verification endpoint, as a server that accepts one token. */
async function turnstile() {
  const asked = [];
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => { const b = JSON.parse(raw); asked.push(b); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: b.response === GOOD, 'error-codes': b.response === GOOD ? [] : ['invalid-input-response'] })); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/siteverify`, asked, close: () => server.close() };
}

/** Have I Been Pwned's range API: this one password is in a breach. The requests it receives are kept to see what was sent. */
export const BREACHED = 'password1234567';
function pwned() {
  const real = globalThis.fetch; const urls = [];
  const sha = createHash('sha1').update(BREACHED).digest('hex').toUpperCase();
  globalThis.fetch = async (u, o) => {
    if (!String(u).startsWith('https://api.pwnedpasswords.com/range/')) return real(u, o);
    urls.push(String(u));
    const prefix = String(u).split('/range/')[1];
    return new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${prefix === sha.slice(0, 5) ? `${sha.slice(5)}:3730471` : '00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2'}\r\n`);
  };
  return { urls, restore: () => { globalThis.fetch = real; } };
}

export async function world({ env = {}, rates = {}, docRates = {}, now } = {}) {
  const ts = await turnstile(); const hibp = pwned(); const mail = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-'));
  const full = {
    SMTP_URL: 'smtp://unused', MAIL_FROM: 'herculaneum@example.org', HERC_NOTIFY: 'operator@example.org',
    HERC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA', HERC_TURNSTILE_SECRET: 'secret', HERC_TURNSTILE_VERIFY_URL: ts.url, HERC_DATA: dir, ...env,
  };
  const config = authConfig(full); Object.assign(config.rates, rates);
  const settings = serverSettings({ HERC_WORKSPACES: 'multi', HERC_OPERATOR: 'Maison Lumière SAS', HERC_CONTACT: 'contact@example.org', ...env }); Object.assign(settings.rates, docRates);
  const app = await startServer({ port: 0, dataDir: dir, dbFile: path.join(dir, 'herculaneum.db'), config, settings, mailer: async (m) => mail.push(m), ...(now ? { now } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const said = [];
  const admin = (...args) => run(args, { env: { ...full, PORT: String(app.port) }, out: (x) => said.push(x) }).then(() => said.at(-1));
  /** Ask for a link as `b`, with a good Turnstile token; the token of the mail that came, or null when none did (or it holds no link). */
  const ask = async (b, email, token = GOOD) => {
    const before = mail.length;
    const r = await b.post('/api/auth/herc/link', { email }, token ? { 'x-captcha-response': token } : {});
    const m = mail.slice(before).find((x) => x.to === email.toLowerCase());
    const url = m?.text.match(/https?:\S+/)?.[0];
    return { r, mail: m ?? null, token: url ? new URL(url).searchParams.get('token') : null };
  };
  /** Use the link: choose the password on its page. The answer says whether the account was made, and the browser is signed in. */
  const choose = (b, token, password = PASSWORD) => b.post('/api/auth/herc/link/complete', { token, password });
  /** A person with an account and a signed-in browser. */
  const join = async (email, password = PASSWORD) => {
    const b = browser(base); const { token } = await ask(b, email);
    const v = await choose(b, token, password);
    return { b, verify: v, id: (await b.get('/api/me')).body.id, email, password };
  };
  /** The terminal's way in: a code, approved in the browser, exchanged for a bearer token. Resolves with the exchange's answer. */
  const device = async (b) => {
    const t = browser(base);
    const code = (await t.post('/api/auth/device/code', { client_id: 'herc-cli' })).body;
    await b.get(`/api/auth/device?user_code=${code.user_code}`);
    const approved = await b.post('/api/auth/device/approve', { userCode: code.user_code });
    const poll = () => t.post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' });
    return { approved, poll, code };
  };
  const authDb = () => new DatabaseSync(path.join(dir, 'auth.db'));
  const close = () => { app.server.close(); ts.close(); hibp.restore(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { ...app, config, base, mail, ask, choose, join, device, admin, authDb, ts, hibp, close, dir };
}

