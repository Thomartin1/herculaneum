// Frames from a second domain (HERC_FRAME_DOMAIN, decision 0036), checked in real browsers against a scratch server that answers to two names
// that are different sites: the app as 127.0.0.1 and the frames as localhost (one server, one port). npm run test:browser runs it in Chrome for Testing,
// Firefox and WebKit. The phoning-home promise with a second domain is in journeys.test.js, which shares that journey's document and listeners.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { startScratch } from '../scripts/try.js';

const WAIT = { timeout: 15000 };
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
let scratch, owner, browser;

before(async () => {
  scratch = await startScratch({ frameDomain: 'localhost', seed: false });
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await LAUNCH[ENGINE]();
});
after(async () => { await browser?.close(); await scratch?.stop(); });

/** A page in a new context, signed in as the owner of the scratch server (or of another one). */
async function openAs(sc, who, url, options = {}) {
  const context = await browser.newContext(options);
  await context.addCookies(who.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: sc.base })));
  const page = await context.newPage();
  await page.goto(url);
  return { context, page };
}

const SCRIPTED = '<!doctype html><meta charset="utf-8"><p id="m">before the script</p><script>document.getElementById("m").textContent = "the script ran"</script>';
// Chrome 152 and later runs the document's script itself; every other browser runs it in the contained engine, whose runner this frame loads from its own site.
const EXPECTED_TEXT = 'the script ran';

test('the viewer and the read-only link page load their frame from the second domain, with no cookie, and the document shows in it', async () => {
  const made = await owner.post('/api/docs', { title: 'journey: frame domain', html: SCRIPTED });
  assert.equal(made.status, 201);
  const { link } = (await owner.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
  const frameHost = `localhost:${scratch.port}`;
  for (const [place, url] of [['viewer', `${scratch.base}/d/${made.body.id}`], ['link page', link]]) {
    const context = await browser.newContext();
    if (place === 'viewer') await context.addCookies(owner.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
    const page = await context.newPage();
    const asked = [], runner = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'document' && new URL(r.url()).host === frameHost) asked.push(r);
      if (new URL(r.url()).pathname === '/assets/runner.js') runner.push(new URL(r.url()).host);
    });
    await page.goto(url);
    const frame = page.frameLocator('iframe').first();
    await frame.locator('#m').filter({ hasText: EXPECTED_TEXT }).waitFor(WAIT);
    const sub = page.frames().find((f) => f !== page.mainFrame() && new URL(f.url()).host === frameHost);
    assert.ok(sub, `the ${place}'s frame is on ${frameHost}, not on the app's own address`);
    assert.notEqual(new URL(sub.url()).hostname, new URL(page.url()).hostname, 'two names that are different sites');
    assert.ok(asked.length > 0);
    // Intent: the runner comes from the frame domain itself (a redirect to the app would lose its ?v= query), and only where the browser needs it.
    assert.deepEqual(runner, ENGINE === 'chrome' ? [] : [frameHost], `${place}: where the runner was fetched from`);
    for (const r of asked) assert.equal((await r.allHeaders()).cookie, undefined, `${place}: the frame request carries no cookie`);
    if (place === 'viewer') assert.match(sub.url(), /[?&]ft=/, 'the viewer\'s frame carries a frame token');
    else assert.doesNotMatch(sub.url(), /[?&]ft=/, 'a read-only link keeps its link token alone');
    await context.close();
  }
});

// Intent: the captain's ruling for HERC-256, a frame on the second domain shows the look chosen in the viewer.
test('a frame on the second domain shows the look chosen in the viewer when it loads', async () => {
  const made = await owner.post('/api/docs', { title: 'journey: frame domain look', html: '<!doctype html><meta charset="utf-8"><body style="background:#fff;color:#111"><p id="m">plain page</p>' });
  const context = await browser.newContext();
  await context.addCookies([...owner.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })), { name: 'herc_look', value: 'dark', url: scratch.base }]);
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${made.body.id}`);
  const frame = page.frameLocator('iframe').first();
  await frame.locator('#m').waitFor(WAIT);
  const sub = page.frames().find((f) => f !== page.mainFrame() && new URL(f.url()).host === `localhost:${scratch.port}`);
  assert.ok(sub, 'the frame is on the second domain');
  assert.equal(new URL(sub.url()).searchParams.get('look'), 'dark', 'the chosen look is in the frame address');
  const FLIP = 'invert(1) hue-rotate(180deg)';
  const filter = () => frame.locator('html').evaluate((el) => getComputedStyle(el).filter);
  const deadline = Date.now() + 15000;
  let got = await filter();
  while (got !== FLIP && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 100)); got = await filter(); }
  assert.equal(got, FLIP, 'the second domain\'s frame is shown dark');
  await context.close();
});

test('when the server cannot give the frame address, the viewer says the document could not be loaded, not that it tried to leave', async () => {
  const made = await owner.post('/api/docs', { title: 'journey: no frame address', html: SCRIPTED });
  const context = await browser.newContext();
  await context.addCookies(owner.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  await context.route('**/api/docs/*/frame', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' }));
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${made.body.id}`);
  await page.frameLocator('iframe').first().getByText('This document could not be loaded.').waitFor(WAIT);
  assert.equal(await page.frameLocator('iframe').first().getByText('stopped this document').count(), 0);
  await context.close();
});

// What Firefox gains: a frame on another site runs in a process of its own (release Firefox 162 in the lab: 15 ms against 2,000 ms). Release Firefox isolates by site;
// Playwright's build ships with that off, so this journey turns it on (fission.webContentIsolationStrategy 1), which is Firefox's own default setting.
// The runner would stop a busy loop at its 1 s budget and cannot post to the parent, so the journey takes the policy header off the frame's response: the document's
// own script then runs in the browser as written, and the journey measures the process boundary, not the runner. The frame tells the page when its loop is over, since Playwright cannot see a frame in another process.
const BUSY = '<!doctype html><meta charset="utf-8"><p>a busy document</p><script>setTimeout(function () { var end = Date.now() + 2000; while (Date.now() < end) {} parent.postMessage("looped", "*") }, 600)</script>';

async function longestFreeze(sc, who) {
  const made = await who.post('/api/docs', { title: 'journey: busy frame', html: BUSY });
  const isolating = await firefox.launch({ headless: true, firefoxUserPrefs: { 'fission.webContentIsolationStrategy': 1 } });
  try {
    const context = await isolating.newContext();
    await context.route('**/frame/**', async (route) => { const r = await route.fetch(); const h = { ...r.headers() }; delete h['content-security-policy']; await route.fulfill({ response: r, headers: h }); });
    await context.addCookies(who.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: sc.base })));
    const page = await context.newPage();
    await page.goto(`${sc.base}/d/${made.body.id}`);
    await page.evaluate(() => {
      addEventListener('message', (e) => { if (e.data === 'looped') window.looped = true; });
      window.longestGap = 0; let last = performance.now();
      const tick = (t) => { window.longestGap = Math.max(window.longestGap, t - last); last = t; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.waitForFunction(() => window.looped === true, null, { timeout: 20000 });
    await page.waitForTimeout(300);
    return await page.evaluate(() => window.longestGap);
  } finally { await isolating.close(); }
}

test('in Firefox the app page keeps moving while a document in a second-domain frame busy-loops for 2 s, and not when the frame shares its site', { skip: ENGINE !== 'firefox' && 'only Firefox gives a frame on another site a process of its own' }, async () => {
  const same = await startScratch({ seed: false });
  try {
    const control = await longestFreeze(same, await same.signIn('owner@bench.test', 'Owner'));
    assert.ok(control > 1000, `control: a frame on the app's own site freezes the app page (${Math.round(control)} ms), or this journey proves nothing`);
  } finally { await same.stop(); }
  const apart = await longestFreeze(scratch, owner);
  assert.ok(apart < 100, `the app page's longest freeze with the frame on a second domain is ${Math.round(apart)} ms`);
});
