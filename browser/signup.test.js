// The public front page and the sign-up flow, in Google Chrome under the real page policy (npm run test:browser).
// Turnstile's script is answered by a stand-in that fills the widget with a token, and its verification by a local server.
// HERC_LIVE_TURNSTILE=1 uses Cloudflare's real widget and real siteverify instead, with Cloudflare's published test keys (always-pass
// site key and secret; an always-fail secret for the refusal): no account, no cost, but the network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright-core';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';

const WAIT = { timeout: 15000 };
const LIVE = process.env.HERC_LIVE_TURNSTILE === '1';
const PASS_SECRET = '1x0000000000000000000000000000000AA', FAIL_SECRET = '2x0000000000000000000000000000000AA';
let app, browser, verifier, base;
const mail = [];
const SETTINGS = serverSettings({ HERC_WORKSPACES: 'multi', HERC_OPERATOR: 'Maison Lumière SAS', HERC_CONTACT: 'contact@example.org' });
const env = (secret, verifyUrl) => ({ SMTP_URL: 'smtp://unused', HERC_PASSWORD: '1', MAIL_FROM: 'herculaneum@example.org', HERC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA', HERC_TURNSTILE_SECRET: secret, ...(verifyUrl ? { HERC_TURNSTILE_VERIFY_URL: verifyUrl } : {}) });

const STAND_IN = `window.turnstile={render(sel,o){const el=document.querySelector(sel);el.innerHTML='<label>Check <input type="checkbox" checked disabled> passed</label><input type="hidden" name="cf-turnstile-response" value="valid-token">';setTimeout(()=>o.callback('valid-token'),50);return 'w1'},reset(){}};window.onTS&&window.onTS();`;

before(async () => {
  let verifyUrl;
  if (!LIVE) {
    verifier = http.createServer((req, res) => {
      let raw = ''; req.on('data', (c) => { raw += c; });
      req.on('end', () => { const b = JSON.parse(raw); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: b.response === 'valid-token' })); });
    });
    await new Promise((r) => verifier.listen(0, '127.0.0.1', r));
    verifyUrl = `http://127.0.0.1:${verifier.address().port}/siteverify`;
  }
  app = await startServer({ port: 0, config: authConfig(env(LIVE ? PASS_SECRET : 'secret', verifyUrl)), settings: SETTINGS, mailer: async (m) => mail.push(m) });
  base = `http://127.0.0.1:${app.port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
after(async () => { await browser?.close(); app?.server.close(); verifier?.close(); });

test('a stranger finds the front page, signs up with an emailed link, lands on their documents and signs out, with no policy violation', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  if (!LIVE) await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: STAND_IN }));
  const violations = async () => page.evaluate(() => window.__violations);

  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: /Share an HTML page/ }).waitFor(WAIT);
  for (const name of ['Terms', 'Privacy', 'Legal notice']) await page.getByRole('link', { name }).first().waitFor(WAIT);
  await page.locator('#ts input[name="cf-turnstile-response"]').waitFor({ state: 'attached', ...WAIT });
  await page.waitForFunction(() => document.querySelector('#ts input[name="cf-turnstile-response"]')?.value, null, WAIT);
  await page.getByLabel('Email').fill('ann.lefevre@example.org');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await page.getByText('Check your mail', { exact: false }).waitFor(WAIT);
  assert.equal(mail.length, 1);
  assert.equal(await page.getByRole('alert').textContent(), '', 'no error shown');

  await page.goto(mail[0].text.match(/https?:\S+/)[0]);
  await page.getByRole('heading', { name: 'Herculaneum' }).waitFor(WAIT);
  assert.equal(await page.getByLabel('Password').count(), 1, 'the link opens a page that asks for a password');
  await page.getByLabel('Password').fill('une-phrase-peu-probable-93');
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await page.getByRole('link', { name: 'Account' }).waitFor(WAIT);
  assert.equal(new URL(page.url()).pathname, '/', 'signed in, the home page shows their documents, not the front page');
  assert.equal(await page.getByText('Get an account').count(), 0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/login/, WAIT);
  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: /Share an HTML page/ }).waitFor(WAIT);

  // Back later: email, password and the captcha at /login.
  await page.goto(`${base}/login`);
  await page.getByRole('button', { name: 'No password yet, or forgot it?' }).waitFor(WAIT);
  await page.waitForFunction(() => document.querySelector('#ts input[name="cf-turnstile-response"]')?.value, null, WAIT);
  await page.getByLabel('Email').fill('ann.lefevre@example.org');
  await page.getByLabel('Password').fill('une-phrase-peu-probable-93');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Account' }).waitFor(WAIT);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/login/, WAIT);
  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: /Share an HTML page/ }).waitFor(WAIT);

  await page.getByRole('link', { name: 'Terms' }).first().click();
  await page.getByRole('heading', { name: 'Terms of use' }).waitFor(WAIT);
  assert.deepEqual(await violations(), [], 'the page policy blocked nothing the pages need');
  await context.close();
});

test('the password form says the check is missing, not that the password is wrong', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto(`${base}/login`);
  await page.getByLabel('Email').fill('ann.lefevre@example.org');
  await page.getByLabel('Password').fill('une-phrase-peu-probable-93');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /captcha/i }).waitFor(WAIT);
  assert.doesNotMatch(await page.getByRole('alert').textContent(), /Wrong email or password/);
  await context.close();
});

test('real siteverify refuses a link when Cloudflare says the check failed (live only)', { skip: !LIVE && 'needs HERC_LIVE_TURNSTILE=1' }, async () => {
  const refusing = await startServer({ port: 0, config: authConfig(env(FAIL_SECRET)), settings: SETTINGS, mailer: async (m) => mail.push(m) });
  const before = mail.length;
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`http://127.0.0.1:${refusing.port}/`);
    await page.waitForFunction(() => document.querySelector('#ts input[name="cf-turnstile-response"]')?.value, null, { timeout: 30000 });
    await page.getByLabel('Email').fill('ann.lefevre@example.org');
    await page.getByRole('button', { name: 'Email me a link' }).click();
    await page.getByRole('alert').filter({ hasText: /.+/ }).waitFor(WAIT);
    assert.equal(mail.length, before, 'no mail is sent when siteverify says no');
  } finally { await context.close(); refusing.server.close(); }
});
