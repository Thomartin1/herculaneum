// The display switch (As made, Light, Dark) in a real browser: Chrome for Testing, and again in Firefox and WebKit (HERC_BROWSER=firefox or webkit).
// Intent (HERC-226, part doc-display-mode): any document shows light or dark for display only, in the viewer and on the read-only link page, without a reload and without
// touching what is stored. HERC_SHOTS=<folder> saves a screenshot of each state.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { startScratch } from '../scripts/try.js';
import { clickInFrame } from './frame-click.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const SHOTS = process.env.HERC_SHOTS;
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
const FLIP = 'invert(1) hue-rotate(180deg)';
const WAIT = { timeout: 10000 };
let scratch, browser, owner;
const ids = {};

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await LAUNCH[ENGINE]();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const [key, html] of Object.entries({
    note: read('bench', 'corpus', '01-plain-note', 'doc.html'), dashboard: read('bench', 'corpus', '09-data-dashboard', 'doc.html'),
    onepager: read('bench', 'corpus', '12-image-onepager', 'doc.html'), orbit: read('bench', 'corpus', '30-orbit-simulation', 'doc.html'),
    card: read('examples', 'test-card.html'), graph: read('examples', 'herculaneum-graph.html'),
  })) ids[key] = (await owner.post('/api/docs', { title: key, html })).body.id;
});
after(async () => { await browser?.close(); await scratch?.stop(); });

async function open(url, { cookies = [], signedIn = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (signedIn) {
    const me = await scratch.signIn('owner@bench.test');
    await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  }
  if (cookies.length) await context.addCookies(cookies.map((c) => ({ ...c, url: scratch.base })));
  const page = await context.newPage();
  await page.goto(`${scratch.base}${url}`);
  return { page, context, frame: page.frameLocator('#frame') };
}
/** What the frame's page shows: the filter on <html>, its computed page colour and the frame element's own settings. */
const shown = (ctx) => ctx.frame.locator('html').evaluate((el) => ({ filter: getComputedStyle(el).filter, bg: getComputedStyle(document.body).backgroundColor, htmlBg: getComputedStyle(el).backgroundColor }));
const until = async (fn, ok, what) => { const end = Date.now() + 10000; let v; while (Date.now() < end) { try { v = await fn(); } catch (e) { v = String(e.message).split('\n')[0]; /* the page is mid-navigation: look again */ } if (typeof v !== 'string' && ok(v)) return v; if (typeof v === 'string' && ok(v) && !/context|navigat|detached|closed/i.test(v)) return v; await new Promise((r) => setTimeout(r, 100)); } assert.fail(`${what}: ${JSON.stringify(v)}`); };
const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const cookie = (ctx) => ctx.context.cookies().then((l) => l.find((c) => c.name === 'herc_look')?.value ?? null);
// The surround's colour change is a short transition; a picture waits for it to end.
const shot = async (ctx, name) => SHOTS && (await ctx.page.waitForTimeout(900), ctx.page.screenshot({ path: path.join(SHOTS, `${ENGINE}-${name}.png`) }));
const waitFrame = async (ctx) => { await ctx.frame.locator('body').waitFor(WAIT); await until(() => ctx.frame.locator('html').evaluate(() => !!document.getElementById('herc-look')), Boolean, 'the bridge style'); };

test('a light document turns dark and back at once, with no reload, and the choice is kept in a cookie', async () => {
  const ctx = await open(`/d/${ids.note}`);
  await waitFrame(ctx);
  assert.equal((await shown(ctx)).filter, 'none');
  await ctx.page.evaluate(() => { window.__same = true; });
  await ctx.page.getByLabel('Show the document').selectOption('dark');
  const dark = await until(() => shown(ctx), (s) => s.filter === FLIP, 'dark filter');
  assert.ok(dark.filter === FLIP);
  await until(() => ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim()), (v) => v === 'rgb(0, 0, 0)', 'the surround takes the shown colour');
  assert.equal(await cookie(ctx), 'dark');
  assert.equal(await ctx.page.evaluate(() => window.__same), true, 'the page was not reloaded');
  assert.equal(await ctx.page.locator('#frame').evaluate((el) => el.style.colorScheme), '', 'the frame element keeps its colour scheme: a different one paints an opaque canvas outside the filter');
  await shot(ctx, 'viewer-note-dark');
  await ctx.page.getByLabel('Show the document').selectOption('light');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'light page stays as made');
  await ctx.page.getByLabel('Show the document').selectOption('dark');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'dark again');
  await ctx.page.reload();
  await waitFrame(ctx);
  assert.equal((await shown(ctx)).filter, FLIP, 'a reload shows the kept choice');
  assert.equal(await ctx.page.getByLabel('Show the document').inputValue(), 'dark');
  await ctx.page.getByLabel('Show the document').selectOption('');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'as made');
  assert.equal(await cookie(ctx), null);
  assert.equal((await owner.get(`/api/docs/${ids.note}`)).body.rev, 1, 'the revision is unchanged');
  await ctx.context.close();
});

test('a document with its own design takes it, with no filter, both ways', async () => {
  for (const key of ['card', 'graph']) {
    const ctx = await open(`/d/${ids[key]}`);
    await waitFrame(ctx);
    await ctx.page.getByLabel('Show the document').selectOption('dark');
    const dark = await until(() => shown(ctx), (s) => lum(s.bg) < 0.1 && s.filter === 'none', `${key} dark`);
    await until(() => ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim()), (v) => v === dark.bg, `${key}: the surround takes the colour its frame reports`);
    await shot(ctx, `viewer-${key}-dark`);
    await ctx.page.getByLabel('Show the document').selectOption('light');
    const light = await until(() => shown(ctx), (s) => lum(s.bg) > 0.5 && s.filter === 'none', `${key} light`);
    await shot(ctx, `viewer-${key}-light`);
    await ctx.page.getByLabel('Show the document').selectOption('');
    assert.ok(dark && light);
    await ctx.context.close();
  }
});

test('first paint: with the cookie set, a document arrives already shown that way, and its own design is not inverted', async () => {
  const jar = [{ name: 'herc_look', value: 'dark' }];
  for (const key of ['card', 'note']) {
    const ctx = await open(`/d/${ids[key]}`, { cookies: jar });
    await waitFrame(ctx);
    const s = await until(() => shown(ctx), (v) => (key === 'card' ? v.filter === 'none' && lum(v.bg) < 0.1 : v.filter === FLIP), `${key} first paint`);
    assert.ok(s);
    // A document with no background of its own sits on the frame element's colour, which then has to be the shown one.
    if (key === 'note') await until(() => ctx.page.locator('#frame').evaluate((el) => getComputedStyle(el).backgroundColor), (c) => lum(c) < 0.05, 'the frame element takes the shown colour');
    await ctx.context.close();
  }
});

test('smart invert keeps pictures, turns canvas with the page, and the highlight stays amber', async () => {
  const jar = [{ name: 'herc_look', value: 'dark' }];
  const one = await open(`/d/${ids.onepager}`, { cookies: jar });
  await waitFrame(one);
  const imgs = await until(() => one.frame.locator('img').evaluateAll((l) => l.map((i) => getComputedStyle(i).filter)), (l) => l.length > 0, 'images');
  assert.ok(imgs.every((f) => f === FLIP), `images are turned back: ${imgs}`);
  assert.equal((await shown(one)).filter, FLIP);
  await clickInFrame(one.page, one.frame.locator('p[data-b]').first());
  await until(() => one.frame.locator('.herc-hl').count(), (n) => n > 0, 'highlight');
  await until(() => one.frame.locator('.herc-hl').first().evaluate((e) => getComputedStyle(e).outlineColor), (c) => c === 'rgb(209, 111, 0)', 'the highlight is drawn in its counter colour');
  await shot(one, 'viewer-onepager-dark');
  await one.context.close();
  const orbit = await open(`/d/${ids.orbit}`, { cookies: [{ name: 'herc_look', value: 'light' }] });
  await waitFrame(orbit);
  const o = await until(() => shown(orbit), (s) => s.filter === FLIP, 'a dark page turned light');
  assert.ok(o);
  assert.equal(await orbit.frame.locator('canvas').first().evaluate((c) => getComputedStyle(c).filter), 'none', 'the canvas turns with the page');
  await shot(orbit, 'viewer-orbit-light');
  await orbit.context.close();
  const dash = await open(`/d/${ids.dashboard}`, { cookies: jar });
  await waitFrame(dash);
  await until(() => shown(dash), (s) => s.filter === FLIP, 'dashboard dark');
  await until(() => dash.page.locator('#frame').evaluate((el) => getComputedStyle(el).backgroundColor), (c) => lum(c) < 0.05, 'the frame element under a page with no background of its own is dark');
  await shot(dash, 'viewer-dashboard-dark');
  await dash.context.close();
});

test('the palette has the two commands, and a message the document sends itself changes nothing', async () => {
  const ctx = await open(`/d/${ids.note}`);
  await waitFrame(ctx);
  await ctx.page.locator('body').click({ position: { x: 5, y: 300 } });
  await ctx.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await ctx.page.keyboard.type('document dark');
  await ctx.page.keyboard.press('Enter');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'dark from the palette');
  await ctx.page.getByRole('dialog', { name: 'Command palette' }).waitFor({ state: 'detached', ...WAIT });
  await ctx.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await ctx.page.keyboard.type('as made');
  await ctx.page.getByRole('option', { name: /Show the document as made/ }).waitFor(WAIT);
  await ctx.page.keyboard.press('Enter');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'as made from the palette');
  // The frame posting to itself is not the viewer: its message has the frame as source.
  await ctx.frame.locator('html').evaluate(() => { window.postMessage({ herc: 1, look: 'dark' }, '*'); });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await shown(ctx)).filter, 'none');
  await ctx.context.close();
});

test('the read-only link page: the switch sits beside the theme menu and the sealed frame follows ?look=', async () => {
  const link = (await owner.post(`/api/docs/${ids.note}/access`, { link: true })).body.link;
  const ctx = await open(new URL(link).pathname, { signedIn: false });
  await ctx.frame.locator('body').waitFor(WAIT);
  const menu = ctx.page.getByLabel('Show the document');
  assert.ok(await menu.isVisible());
  const [a, b] = await Promise.all([menu.boundingBox(), ctx.page.getByLabel('Theme').boundingBox()]);
  assert.ok(a.x < b.x && Math.abs(a.y - b.y) < 12, 'beside the theme menu');
  await menu.selectOption('dark');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'the link frame is dark');
  assert.match(await ctx.page.locator('#frame').getAttribute('src'), /\/frame\?look=dark$/);
  assert.ok(lum(await ctx.page.locator('#frame').evaluate((el) => getComputedStyle(el).backgroundColor)) < 0.05, 'the frame element is dark too');
  await shot(ctx, 'link-note-dark');
  await ctx.page.reload();
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'the kept choice shows on the next visit');
  await menu.selectOption('');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'as made');
  await ctx.context.close();
});
