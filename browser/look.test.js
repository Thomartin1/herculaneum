// The display switch (As made, Light, Dark) in a real browser: Chrome for Testing, and again in Firefox and WebKit (HERC_BROWSER=firefox or webkit).
// Intent: any document shows light or dark for display only, in the viewer and on the read-only link page, without a reload and without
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
/** One pixel of what is painted over the middle of an element, read back through a canvas on the page itself. */
const pixel = async (ctx, loc, dx = 0.5, dy = 0.5) => {
  const box = await loc.boundingBox();
  const png = await ctx.page.screenshot({ clip: { x: box.x + box.width * dx, y: box.y + box.height * dy, width: 6, height: 6 } });
  return ctx.page.evaluate(async (b64) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement('canvas'); c.width = c.height = 6; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return [...g.getImageData(3, 3, 1, 1).data].slice(0, 3); }, png.toString('base64'));
};
const NAMES = { '': 'As made', light: 'Light', dark: 'Dark' };
const switchOf = (ctx) => ctx.page.getByRole('group', { name: 'Show the document' });
const pick = (ctx, v) => switchOf(ctx).getByRole('button', { name: NAMES[v], exact: true }).click();
const waitFrame = async (ctx) => { await ctx.frame.locator('body').waitFor(WAIT); await until(() => ctx.frame.locator('html').evaluate(() => !!document.getElementById('herc-look')), Boolean, 'the bridge style'); };

test('a light document turns dark and back at once, with no reload, and the choice is kept in a cookie', async () => {
  const ctx = await open(`/d/${ids.note}`);
  await waitFrame(ctx);
  assert.equal((await shown(ctx)).filter, 'none');
  await ctx.page.evaluate(() => { window.__same = true; });
  await pick(ctx, 'dark');
  const dark = await until(() => shown(ctx), (s) => s.filter === FLIP, 'dark filter');
  assert.ok(dark.filter === FLIP);
  await until(() => ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim()), (v) => v === 'rgb(0, 0, 0)', 'the surround takes the shown colour');
  assert.equal(await cookie(ctx), 'dark');
  // The picked part has to show on screen: where only symbols are drawn, its tint is the only mark.
  const tints = await switchOf(ctx).locator('button').evaluateAll((l) => l.map((b) => getComputedStyle(b).backgroundColor));
  assert.ok(tints[2] !== tints[0] && tints[2] !== tints[1] && tints[0] === tints[1], `only the picked part is tinted: ${tints}`);
  assert.equal(await ctx.page.evaluate(() => window.__same), true, 'the page was not reloaded');
  assert.equal(await ctx.page.locator('#frame').evaluate((el) => el.style.colorScheme), '', 'the frame element keeps its colour scheme: a different one paints an opaque canvas outside the filter');
  await shot(ctx, 'viewer-note-dark');
  await pick(ctx, 'light');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'light page stays as made');
  await pick(ctx, 'dark');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'dark again');
  await ctx.page.reload();
  await waitFrame(ctx);
  assert.equal((await shown(ctx)).filter, FLIP, 'a reload shows the kept choice');
  assert.equal(await switchOf(ctx).locator('[aria-pressed=true]').getAttribute('aria-label'), 'Dark');
  await pick(ctx, '');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'as made');
  assert.equal(await cookie(ctx), null);
  assert.equal((await owner.get(`/api/docs/${ids.note}`)).body.rev, 1, 'the revision is unchanged');
  await ctx.context.close();
});

test('a document with its own design takes it, with no filter, both ways', async () => {
  for (const key of ['card', 'graph']) {
    const ctx = await open(`/d/${ids[key]}`);
    await waitFrame(ctx);
    await pick(ctx, 'dark');
    const dark = await until(() => shown(ctx), (s) => lum(s.bg) < 0.1 && s.filter === 'none', `${key} dark`);
    await until(() => ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim()), (v) => v === dark.bg, `${key}: the surround takes the colour its frame reports`);
    await shot(ctx, `viewer-${key}-dark`);
    await pick(ctx, 'light');
    const light = await until(() => shown(ctx), (s) => lum(s.bg) > 0.5 && s.filter === 'none', `${key} light`);
    await shot(ctx, `viewer-${key}-light`);
    await pick(ctx, '');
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
  // The picture is drawn in the middle half of its box, and turned back, so its pixels come out as made, a little paler where a colour is very saturated.
  const hero = one.frame.locator('img').first();
  await hero.scrollIntoViewIfNeeded();
  const asMade = await open(`/d/${ids.onepager}`);
  await waitFrame(asMade);
  const heroMade = asMade.frame.locator('img').first();
  await heroMade.scrollIntoViewIfNeeded();
  for (const [dx, dy] of [[0.28, 0.1], [0.5, 0.55], [0.45, 0.8]]) {
    const [p, q] = [await pixel(one, hero, dx, dy), await pixel(asMade, heroMade, dx, dy)];
    assert.ok(p.every((v, i) => Math.abs(v - q[i]) <= 40), `the hero picture keeps its colours under Dark: ${p} against ${q} as made`);
  }
  await asMade.context.close();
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
  const menu = switchOf(ctx);
  assert.ok(await menu.isVisible());
  const [a, b] = await Promise.all([menu.boundingBox(), ctx.page.getByLabel('Theme').boundingBox()]);
  assert.ok(a.x < b.x && Math.abs(a.y - b.y) < 12, 'beside the theme menu');
  await pick(ctx, 'dark');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'the link frame is dark');
  assert.match(await ctx.page.locator('#frame').getAttribute('src'), /\/frame\?look=dark$/);
  assert.ok(lum(await ctx.page.locator('#frame').evaluate((el) => getComputedStyle(el).backgroundColor)) < 0.05, 'the frame element is dark too');
  await shot(ctx, 'link-note-dark');
  await ctx.page.reload();
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'the kept choice shows on the next visit');
  await pick(ctx, '');
  await until(() => shown(ctx), (s) => s.filter === 'none', 'as made');
  await ctx.context.close();
});

test('a page whose own design fades in slowly ends with no filter and a dark body', async () => {
  const html = '<style>body{margin:0;background:#fff;color:#111;transition:background .3s}@media (prefers-color-scheme:dark){body{background:#101418;color:#eee}}</style><p>Slow to turn</p>';
  const id = (await owner.post('/api/docs', { title: 'fading', html })).body.id;
  const ctx = await open(`/d/${id}`);
  await waitFrame(ctx);
  await pick(ctx, 'dark');
  const s = await until(() => shown(ctx), (v) => v.filter === 'none' && lum(v.bg) < 0.05, 'the transition ends dark with no filter');
  assert.ok(s);
  await new Promise((r) => setTimeout(r, 800));
  const later = await shown(ctx);
  assert.equal(later.filter, 'none');
  assert.ok(lum(later.bg) < 0.05);
  await ctx.context.close();
});

test('an older revision and a proposal preview follow the switch at once, in every frame', async () => {
  const id = (await owner.post('/api/docs', { title: 'revisions', html: read('bench', 'corpus', '01-plain-note', 'doc.html') })).body.id;
  const block = (await owner.get(`/api/docs/${id}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
  const accepted = await owner.post(`/api/docs/${id}/proposals`, { intent: 'Rewrite', ops: [{ op: 'replace', block, html: 'A rewritten opening paragraph.' }] });
  assert.equal((await owner.post(`/api/proposals/${accepted.body.proposal.id}/accept`, { seenVersion: accepted.body.proposal.version })).status, 200);
  const pending = await owner.post(`/api/docs/${id}/proposals`, { intent: 'Again', ops: [{ op: 'replace', block, html: 'Another opening paragraph.' }] });
  assert.equal(pending.status, 201);
  const ctx = await open(`/d/${id}`);
  await waitFrame(ctx);
  const everyFrame = () => Promise.all(ctx.page.frames().slice(1).map((f) => f.locator('html').evaluate((el) => getComputedStyle(el).filter).catch(() => 'gone')));
  const picks = (name) => pick(ctx, name);
  // The newest frame is the one in front. `shown` reads the frame that holds the id, which the older frame keeps until the new one has loaded, so a read of it can pass on the older frame.
  const newest = () => ctx.page.frames().at(-1).locator('html').evaluate((el) => getComputedStyle(el).filter);
  await picks('dark');
  await until(() => shown(ctx), (s) => s.filter === FLIP, 'the current revision is dark');
  await ctx.page.getByRole('button', { name: 'history' }).click();
  await ctx.page.locator('.card', { hasText: 'rev 1' }).getByRole('button', { name: 'View' }).click();
  await ctx.page.getByText('Viewing').waitFor(WAIT);
  await until(newest, (f) => f === FLIP, 'an older revision opens dark');
  await picks('');
  await until(everyFrame, (l) => l.length > 0 && l.every((f) => f === 'none'), 'as made in every frame of the older revision');
  await picks('dark');
  await until(everyFrame, (l) => l.length > 0 && l.every((f) => f === FLIP), 'dark again in every frame of the older revision');
  await ctx.page.getByRole('button', { name: 'Back to current' }).click();
  await until(newest, (f) => f === FLIP, 'back at the current revision, still dark');
  if (await ctx.page.locator('.grab').isVisible()) await ctx.page.locator('.grab').click();
  await ctx.page.getByRole('button', { name: /^proposals/ }).click();
  await ctx.page.getByRole('button', { name: 'Preview' }).click();
  await ctx.page.getByText('not applied').waitFor(WAIT);
  await until(newest, (f) => f === FLIP, 'a preview opens dark');
  await picks('');
  await until(everyFrame, (l) => l.length > 0 && l.every((f) => f === 'none'), 'as made in every frame of the preview');
  // A pick made after a frame was asked for and before it arrives: the server answered with the look of that moment, and the frame still has to show the pick.
  let asked; const answered = new Promise((r) => { asked = r; });
  const held = /\/frame\//;
  // The server answers a frame request only when it says it is for a frame.
  await ctx.page.route(held, async (route) => { const answer = await route.fetch({ headers: { ...route.request().headers(), 'sec-fetch-dest': 'iframe' } }); asked(); await new Promise((r) => setTimeout(r, 700)); await route.fulfill({ response: answer }); });
  await ctx.page.getByRole('button', { name: 'Back to current' }).click();
  await answered;
  await picks('dark');
  await until(everyFrame, (l) => l.length === 1 && l[0] === FLIP, 'the frame that arrives after the pick shows it, and the older one is gone');
  await ctx.page.unroute(held);
  assert.equal((await owner.get(`/api/docs/${id}`)).body.rev, 2, 'no revision was made by looking');
  await ctx.context.close();
});

test('an older revision opens in the kept look, with no pick made in this page', async () => {
  const id = (await owner.post('/api/docs', { title: 'kept look', html: read('bench', 'corpus', '01-plain-note', 'doc.html') })).body.id;
  const block = (await owner.get(`/api/docs/${id}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
  const made = await owner.post(`/api/docs/${id}/proposals`, { intent: 'Rewrite', ops: [{ op: 'replace', block, html: 'A rewritten opening paragraph.' }] });
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);
  const ctx = await open(`/d/${id}`, { cookies: [{ name: 'herc_look', value: 'dark' }] });
  await waitFrame(ctx);
  await ctx.page.getByRole('button', { name: 'history' }).click();
  await ctx.page.locator('.card', { hasText: 'rev 1' }).getByRole('button', { name: 'View' }).click();
  await ctx.page.getByText('Viewing').waitFor(WAIT);
  await until(() => ctx.page.frames().at(-1).locator('html').evaluate((el) => getComputedStyle(el).filter), (f) => f === FLIP, 'the older revision comes in the kept look');
  await ctx.context.close();
});

// Intent: the display switch must not push the viewer header onto a second line. A long document title is cut with an ellipsis and keeps
// its full text as a tooltip; browser/themes.test.js owns the one-line header at its own window size.
test('a long document title is cut in the viewer header and stays whole on the link page', async () => {
  const title = 'Quarterly revision of the nightly rebalancing schedule across every region and every shift pattern we run';
  const id = (await owner.post('/api/docs', { title, html: '<p>x</p>' })).body.id;
  const ctx = await open(`/d/${id}`);
  const t = ctx.page.locator('header .doctitle');
  await t.waitFor(WAIT);
  const m = await t.evaluate((el) => ({ w: el.getBoundingClientRect().width, em: parseFloat(getComputedStyle(el).fontSize), clipped: el.scrollWidth > el.clientWidth, tip: el.title }));
  assert.ok(m.w <= m.em * 20 + 1, `the title is at most 20em wide, not ${m.w}px`);
  assert.ok(m.clipped, 'the long title is clipped');
  assert.equal(m.tip, title);
  await ctx.context.close();

  // The read-only link page has no tooltip, so its title stays whole there, as it was before the switch.
  const link = (await owner.post(`/api/docs/${id}/access`, { link: true })).body.link;
  const shared = await open(new URL(link).pathname, { signedIn: false });
  const s = await shared.page.locator('header .doctitle').evaluate((el) => ({ clipped: el.scrollWidth > el.clientWidth, w: el.getBoundingClientRect().width, em: parseFloat(getComputedStyle(el).fontSize) }));
  assert.ok(!s.clipped && s.w > s.em * 20, `the link page shows the title whole, not cut at ${s.w}px`);
  await shared.context.close();
});
