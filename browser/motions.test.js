// The fourteen motions of HERC-72's plan card (options a to n, the theme circle included), one journey each, and one with reduced motion.
// They run in Google Chrome, and again in Firefox and WebKit (HERC_BROWSER), where what a motion does is checked and only the engine-specific parts
// (view transitions) are skipped; in WebKit on a Mac whose display is asleep, the journeys that click, hover or drag are skipped too (browser/webkit-clicks.js). A move is seen the way a person sees it: the element's position, size or opacity is read on every animation frame
// while the move runs, so a cut (one value) and a spring (many values in between) are told apart.
// HERC_RECORD=<folder> records each journey as a .webm named after it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { clickInFrame, pointInFrame } from './frame-click.js';
import { needsClicks } from './webkit-clicks.js';
import { startScratch } from '../scripts/try.js';
import { said, waitSaid } from './said.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW = fs.readFileSync(path.join(ROOT, 'examples', 'review.html'), 'utf8');
const WAIT = { timeout: 10000 };
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
const CHROME = ENGINE === 'chrome';
const RECORD = process.env.HERC_RECORD;
let scratch, browser, owner;
const PAGE_BG = '<!doctype html><title>Night sky</title><style>body{background:#102030;color:#eee}</style><h1>Night sky</h1><p>Stars over the bay.</p>';

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await LAUNCH[ENGINE]();
  if (RECORD) fs.mkdirSync(RECORD, { recursive: true });
});
after(async () => { await browser?.close(); await scratch?.stop(); });

async function newDoc(title, html = REVIEW) {
  const made = await owner.post('/api/docs', { title, html });
  assert.equal(made.status, 201);
  for (const p of scratch.people.filter((x) => x.role !== 'owner')) await owner.post(`/api/docs/${made.body.id}/members`, { user: p.email, role: p.role });
  return made.body.id;
}
const firstBlockId = async (doc) => (await owner.get(`/api/docs/${doc}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
/** One more revision: the first block says `text`. */
async function revise(doc, text) {
  const made = await owner.post(`/api/docs/${doc}/proposals`, { intent: `Say ${text}`, ops: [{ op: 'replace', block: await firstBlockId(doc), html: text }] });
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);
}
/** A document with three revisions, each telling its first paragraph apart. */
async function threeRevisions(title) {
  const doc = await newDoc(title); await revise(doc, 'Second revision text.'); await revise(doc, 'Third revision text.'); return doc;
}

const recorded = new Map();
async function openAs(email, url, { reducedMotion = 'no-preference', viewport = { width: 1280, height: 800 }, ...options } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion, ...(RECORD ? { recordVideo: { dir: RECORD, size: viewport } } : {}), ...options });
  const me = await scratch.signIn(email);
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__violations = []; window.__vt = 0;
    document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
    if (document.startViewTransition) { const f = document.startViewTransition.bind(document); document.startViewTransition = (...a) => { window.__vt++; return f(...a); }; }
  });
  page.on('dialog', async (d) => { await d.dismiss(); throw new Error(`a browser ${d.type()} dialog opened: ${d.message()}`); });
  await page.goto(`${scratch.base}${url}`);
  return { page, frame: page.frameLocator('#frame'), context };
}
async function finish(ctx, name) {
  const v = ctx.page.video();
  await ctx.context.close();
  if (RECORD && v) fs.renameSync(await v.path(), path.join(RECORD, `${name}.webm`));
}
const loaded = async (ctx) => { await ctx.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT); await ctx.page.getByRole('button', { name: /^proposals/ }).waitFor(WAIT); };

/** Playwright runs this in the page: it reads one thing on every animation frame for `span` ms and resolves the readings.
 * With `fromChange` the `span` ms start at the first reading that differs from the first one, and with no change it stops after `wait` ms; with
 * `still` it stops as soon as that many frames in a row read the same. */
const sampler = ({ name, arg, span, fromChange = false, wait = 0, still = 0 }) => new Promise((done) => {
  const q = (sel) => document.querySelector(sel);
  const R = {
    left: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().left * 10) / 10 : null; },
    width: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().width * 10) / 10 : null; },
    top: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().top * 10) / 10 : null; },
    opacity: (sel) => { const e = q(sel); return e ? Number(getComputedStyle(e).opacity) : null; },
    frames: () => [...document.querySelectorAll('iframe[data-frame]')].map((f) => ({ left: Math.round(f.getBoundingClientRect().left), sandbox: f.getAttribute('sandbox'), referrer: f.getAttribute('referrerpolicy'), id: f.id })),
    markAndClip: () => {
      const t = q('.tabs'), m = q('.tabs .mark'), l = q('.tabs .lit'); if (!t || !m || !l) return null;
      const tb = t.getBoundingClientRect(), mb = m.getBoundingClientRect();
      const inset = /inset\(([\d.]+)px ([\d.]+)px ([\d.]+)px ([\d.]+)px\)/.exec(getComputedStyle(l).clipPath);
      return inset ? { mark: mb.left - tb.left, clip: Number(inset[4]), markW: mb.width, clipW: tb.width - Number(inset[2]) - Number(inset[4]) } : null;
    },
    reveal: () => Number(getComputedStyle(document.documentElement).getPropertyValue('--reveal') || 'NaN'),
    text: (sel) => { const e = q(sel); return e ? e.textContent : null; },
    // Where the digits of a rolling number are on this frame: the parts of its shadow root that move.
    rolling: (sel) => { const h = q(sel)?.querySelector('number-flow-react'); return h && h.shadowRoot ? [...h.shadowRoot.querySelectorAll('.digit, .digit__num, .number')].map((d) => { const r = d.getBoundingClientRect(); return `${Math.round(r.top * 10)}:${Math.round(r.left * 10)}:${getComputedStyle(d).opacity}`; }).join('|') : null; },
    filters: (sel) => [...document.querySelectorAll(sel)].map((e) => getComputedStyle(e).filter),
    boxShadow: (sel) => { const e = q(sel); return e ? getComputedStyle(e).boxShadow : null; },
    cardTop: (text) => [...document.querySelectorAll('.card')].filter((c) => c.textContent.includes(text)).map((c) => Math.round(c.getBoundingClientRect().top)),
    transformX: (sel) => { const e = q(sel); return e ? Math.round(new DOMMatrix(getComputedStyle(e).transform).m41) : null; },
  };
  const out = [], t0 = performance.now(); let from = fromChange ? null : t0, same = 0;
  (function tick() {
    const now = performance.now(); out.push(R[name](arg));
    const k = JSON.stringify(out.at(-1));
    if (from === null && k !== JSON.stringify(out[0])) from = now;
    same = out.length > 1 && k === JSON.stringify(out.at(-2)) ? same + 1 : 0;
    if (still && same >= still) done(out);
    else if (from === null ? now - t0 < wait : now - from < span) requestAnimationFrame(tick); else done(out);
  })();
});
async function watch(page, name, arg, act, span = 900, { fromChange = false } = {}) {
  const run = page.evaluate(sampler, { name, arg, span, fromChange, wait: WAIT.timeout });
  await act();
  return run;
}
/** The reading once it has been the same for 12 frames in a row: a spring comes to rest as late as the machine makes it. After 10 s, the last reading. */
const atRest = async (page, name, arg) => (await page.evaluate(sampler, { name, arg, span: WAIT.timeout, still: 12 })).at(-1);
/** A finger moves a little each frame; the browser delivers pointer moves with its frames, so each move waits for one. */
async function dragTo(page, x, fromY, toY) {
  const steps = Math.ceil(Math.abs(toY - fromY) / 8); // the handle is 30 px tall: a step longer than the sheet can follow would leave it and land on the document's frame
  for (let i = 1; i <= steps; i++) { await page.mouse.move(x, fromY + (toY - fromY) * i / steps); await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))); }
}
const distinct = (xs) => new Set(xs.map((x) => JSON.stringify(x))).size;
const noPolicyErrors = async (page) => assert.deepEqual(await page.evaluate(() => window.__violations), [], 'the page policy was not violated');

// ---- a. a Home tile grows into the viewer ----
test('a: hovering a Home tile prepares the viewer and its data, and pressing it opens the viewer in the same page', needsClicks, async () => {
  const doc = await newDoc('motion a: tile');
  const c = await openAs('owner@bench.test', '/');
  const tile = c.page.locator('a.tile', { hasText: 'motion a: tile' });
  await tile.waitFor(WAIT);
  await c.page.evaluate(() => { window.__marker = 'same page'; });
  await tile.hover();
  await c.page.waitForFunction((id) => ['look', 'history', 'comments', 'proposals', 'members'].every((p) => performance.getEntriesByType('resource').some((r) => r.name.endsWith(`/api/docs/${id}/${p}`))), doc, WAIT);
  await tile.click();
  await c.page.waitForURL(new RegExp(`/d/${doc}$`));
  await c.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT);
  assert.equal(await c.page.evaluate(() => window.__marker), 'same page', 'the page was not reloaded');
  assert.equal(await c.page.evaluate(() => document.title), 'motion a: tile');
  const f = await c.page.evaluate(() => { const e = document.querySelector('#frame'); return { sandbox: e.getAttribute('sandbox'), referrer: e.getAttribute('referrerpolicy') }; });
  assert.deepEqual(f, { sandbox: 'allow-scripts', referrer: 'no-referrer' });
  if (CHROME) assert.ok(await c.page.evaluate(() => window.__vt) >= 1, 'React ran the open as a view transition');
  await noPolicyErrors(c.page);
  await c.page.goBack(); await c.page.locator('a.tile', { hasText: 'motion a: tile' }).waitFor(WAIT);
  await finish(c, 'a-tile-to-viewer');
});

// ---- b. two sealed frames ----
// The readings start when the second frame is added (fromChange): it loads out of sight first, then moves, and the span leaves it 4 s for both.
const SWAP_SPAN = 4000;
// How far the frame coming in sits from where a frame rests, on each reading with two frames. It is told from the one leaving by its id, which
// passes to it as it starts to move. A fixed page position is no measure: in WebKit the newer frame was past 40 px only on its first three frames
// (48, 45, 41, then 36 px), which a slow machine can skip.
const comingIn = (readings) => { const rest = readings[0][0].left; return readings.filter((fs) => fs.length === 2).map((fs) => fs.find((f) => f.id === 'frame')).filter(Boolean).map((f) => f.left - rest); };
const oneFrameLeft = (page, why) => page.waitForFunction(() => document.querySelectorAll('iframe[data-frame]').length === 1, null, WAIT).catch((e) => { if (e.name !== 'TimeoutError') throw e; throw new assert.AssertionError({ message: `only one frame is left: ${why}` }); });
test('b: a revision loads in a second sealed frame that comes in from the older side or the newer side, and the old frame is removed', needsClicks, async () => {
  const doc = await threeRevisions('motion b: swap');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^history/ }).click();
  const card = (n) => c.page.locator(`#rv-${n}`);
  const older = await watch(c.page, 'frames', null, () => card(1).getByRole('button', { name: 'View' }).click(), SWAP_SPAN, { fromChange: true });
  const both = older.filter((fs) => fs.length === 2);
  assert.ok(both.length >= 2, 'for a while two frames are in the page');
  for (const fs of both) for (const f of fs) assert.deepEqual([f.sandbox, f.referrer], ['allow-scripts', 'no-referrer'], 'both frames are sealed alike');
  assert.ok(comingIn(older).some((d) => d < -2), `the older revision comes in from the left (${JSON.stringify(comingIn(older))})`);
  await oneFrameLeft(c.page, 'the old frame is removed once the revision has loaded and its move has ended');
  assert.equal(await c.frame.getByText('Third revision text.').count(), 0, 'the frame that is left shows the older revision');
  const newer = await watch(c.page, 'frames', null, () => c.page.getByRole('button', { name: 'Back to current' }).click(), SWAP_SPAN, { fromChange: true });
  assert.ok(comingIn(newer).some((d) => d > 2), `the newer revision comes in from the right (${JSON.stringify(comingIn(newer))})`);
  await oneFrameLeft(c.page, 'the old frame is removed once the revision has loaded and its move has ended');
  await c.frame.getByText('Third revision text.').waitFor(WAIT);
  await noPolicyErrors(c.page);
  await finish(c, 'b-revision-swap');
});

// ---- c. the history slider ----
test('c: the history slider shows one revision per step, from the keyboard and from a drag, and its end is the current version', needsClicks, async () => {
  const doc = await threeRevisions('motion c: slider');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^history/ }).click();
  const slider = c.page.getByRole('slider');
  await slider.focus();
  await slider.press('ArrowLeft');
  await c.page.getByText('Viewing').waitFor(WAIT);
  await c.frame.getByText('Second revision text.').waitFor(WAIT);
  await slider.press('Home');
  await c.frame.getByText('Second revision text.').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await c.page.locator('#banner').innerText().then((t) => /rev 1/.test(t)), true);
  const box = await slider.boundingBox();
  await c.page.mouse.move(box.x + 8, box.y + box.height / 2); await c.page.mouse.down();
  await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await c.frame.getByText('Second revision text.').waitFor(WAIT);
  await c.page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 6 }); await c.page.mouse.up();
  await c.frame.getByText('Third revision text.').waitFor(WAIT);
  await c.page.locator('#banner.on').waitFor({ state: 'detached', ...WAIT }).catch(() => {});
  assert.equal(await c.page.locator('#banner').getAttribute('class'), 'banner', 'at the end of the slider the document is the current one');
  await noPolicyErrors(c.page);
  await finish(c, 'c-history-slider');
});

// ---- d. sliding tabs ----
test('d: the marker slides to the picked tab and the label changes colour under it by the same clip, on every frame', needsClicks, async () => {
  const doc = await newDoc('motion d: tabs');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  const read = await watch(c.page, 'markAndClip', null, () => c.page.getByRole('button', { name: /^history/ }).click(), 900, { fromChange: true });
  const rows = read.filter(Boolean);
  assert.ok(distinct(rows.map((r) => r.mark)) >= 4, 'the marker passes through places between the two tabs');
  for (const r of rows) { assert.ok(Math.abs(r.mark - r.clip) < 1.2, `the clip starts at ${r.clip}, the marker at ${r.mark}`); assert.ok(Math.abs(r.markW - r.clipW) < 1.2, `the clip is ${r.clipW} wide, the marker ${r.markW}`); }
  const end = await c.page.evaluate(() => { const b = document.querySelector('.tabs button.on'), t = document.querySelector('.tabs').getBoundingClientRect(), m = document.querySelector('.tabs .mark').getBoundingClientRect(); return { tab: b.textContent, d: b.getBoundingClientRect().left - m.left, t: t.left }; });
  assert.match(end.tab, /history/); assert.ok(Math.abs(end.d) < 1.2, 'the marker rests under the picked tab');
  // The clipped copy of the labels must sit exactly on the real labels, or the picked label reads doubled (user request: the label changes colour under the marker).
  const off = await c.page.evaluate(() => { const bs = [...document.querySelectorAll('.tabs button')], cs = [...document.querySelectorAll('.tabs .tabcopy')]; return bs.map((b, i) => Math.abs(b.getBoundingClientRect().left - cs[i].getBoundingClientRect().left)); });
  assert.ok(off.every((d) => d < 0.5), `each copy of a label sits on its tab, off by ${off.map((d) => d.toFixed(1)).join(', ')} px`);
  await finish(c, 'd-sliding-tabs');
});

// ---- e. comments ----
test('e: a sent comment shows at once and settles in the thread, resolving moves it into the Resolved fold, and a card leaves faded and blurred by 2 px', needsClicks, async () => {
  const doc = await newDoc('motion e: comments');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^comments/ }).click();
  // Clicking a block anchors the New comment box to it and rings the box once, then it rests.
  const block = c.frame.locator('[data-b]:not(style):not(script)').first();
  await pointInFrame(c.page, block); // the readings start before the click, so the pointer reaches the document first
  // The box rings once the document has seen the click and the page has its message, which on a slow machine is later than a span counted from the start.
  const rung = await watch(c.page, 'boxShadow', '#ncbox', () => clickInFrame(c.page, block), 1100, { fromChange: true });
  const spread = (s) => { const px = (s || '').match(/(-?[\d.]+)px/g) || []; return px.length >= 4 ? Number(px[3].replace('px', '')) : 0; };
  assert.ok(rung.some((s) => spread(s) >= 2), `the New comment box rings when a block is clicked (${JSON.stringify([...new Set(rung)])})`);
  assert.ok(spread(rung.at(-1)) < 0.5, `and rests again afterwards (${rung.at(-1)})`);
  await c.page.getByRole('button', { name: 'Clear anchor' }).click();
  await c.page.route('**/api/docs/*/comments', async (r) => { if (r.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
  await c.page.getByLabel('New comment').fill('Where does this number come from?');
  const tops = await watch(c.page, 'cardTop', 'Where does this number come from?', () => c.page.getByRole('button', { name: 'Comment', exact: true }).click(), 1500, { fromChange: true });
  const early = tops.slice(0, 12).findIndex((t) => t.length > 0);
  assert.ok(early >= 0, 'the comment shows within a few frames, before the server has answered');
  const seen = tops.filter((t) => t.length).map((t) => t[0]), from = seen[0], to = tops.at(-1)[0];
  const between = seen.filter((t) => t > Math.min(from, to) + 2 && t < Math.max(from, to) - 2);
  assert.ok(Math.abs(from - to) > 12 && between.length >= 2, `the card travels: on two frames or more it is strictly between where it started (${from}) and its place in the thread (${to}), saw ${JSON.stringify(seen)}`);
  await c.page.locator('.card.pending').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await c.page.locator('.card', { hasText: 'Where does this number come from?' }).count(), 1, 'once the server has answered the comment is there once');
  await c.page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await waitSaid(c.page, '#resolved summary', 'Resolved · 1');
  await c.page.locator('#resolved summary').click();
  const leaving = await watch(c.page, 'filters', '.pane .card', () => c.page.getByRole('button', { name: 'Reopen' }).click(), 900, { fromChange: true });
  const blur = leaving.flat().filter((f) => /blur/.test(f)).map((f) => Number(/blur\(([\d.]+)px\)/.exec(f)[1]));
  // A card at rest reads blur(0px), so only a blur above nothing shows one leaving.
  assert.ok(blur.some((b) => b > 0.5) && blur.every((b) => b <= 2.05) /* the spring overshoots its 2 px target by a hair */, `a card on its way out is blurred, never by more than 2 px (${JSON.stringify(leaving.flat().filter((v,i,a)=>a.indexOf(v)===i))})`);
  await waitSaid(c.page, '#resolved summary', 'Resolved · 0');
  await noPolicyErrors(c.page);
  await finish(c, 'e-comments');
});

// ---- f. accept folds into History, reject slides out ----
async function proposal(doc, intent, text) {
  const editor = await scratch.signIn('editor@bench.test');
  return (await editor.post(`/api/docs/${doc}/proposals`, { intent, ops: [{ op: 'replace', block: await firstBlockId(doc), html: text }] })).body.proposal.id;
}
test('f: accepting a proposal folds its card away and rolls the revision number, and rejecting one slides it out', needsClicks, async () => {
  const doc = await newDoc('motion f: accept');
  const keep = await proposal(doc, 'Say it shorter', 'A shorter opening.');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByText('Say it shorter').waitFor(WAIT);
  assert.equal(await said(c.page, '#rev'), 'rev 1');
  // Both moves start once the server has answered and the panel has read the document again, which on a slow machine is later than a span counted from the click.
  const rev = await watch(c.page, 'rolling', '#rev', () => c.page.locator(`#acc-${keep}`).click(), 1200, { fromChange: true });
  assert.ok(distinct(rev) >= 3, `the number is seen rolling through places in between, not changed in one frame (${distinct(rev)} positions)`);
  await waitSaid(c.page, '#rev', 'rev 2');
  await c.page.getByText('Say it shorter').waitFor({ state: 'detached', ...WAIT });
  await c.frame.getByText('A shorter opening.').waitFor(WAIT);
  await c.page.getByRole('button', { name: /^history/ }).click();
  await c.page.locator('#rv-2').waitFor(WAIT);
  await proposal(doc, 'Say it longer', 'A rather longer opening paragraph.');
  await c.page.getByRole('button', { name: /^proposals/ }).click();
  await c.page.getByText('Say it longer').waitFor({ timeout: 15000 });
  const xs = await watch(c.page, 'transformX', '.pane .card', () => c.page.getByRole('button', { name: 'Reject' }).click(), 900, { fromChange: true });
  assert.ok(xs.some((x) => x > 0), `a rejected card slides to the side (${JSON.stringify([...new Set(xs)])})`);
  await c.page.getByText('Say it longer').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await said(c.page, '#rev'), 'rev 2', 'rejecting changes no revision');
  await noPolicyErrors(c.page);
  await finish(c, 'f-accept-folds');
});

// ---- g. in-page dialogs and notices ----
test('g: a confirm, a prompt and a refusal are shown in the page, Escape cancels, focus returns, and no browser dialog opens', needsClicks, async () => {
  const doc = await newDoc('motion g: dialogs');
  assert.equal((await owner.post(`/api/docs/${doc}/access`, { link: true })).status, 200);
  const c = await openAs('owner@bench.test', `/d/${doc}`); // any browser dialog makes openAs' handler throw
  await loaded(c);
  await c.page.getByRole('button', { name: /^manage/ }).click();
  // Turning off the link keeps its confirmation, since a new link is a different one. Removing a person has none (the extra-motions journeys cover its Undo).
  const remove = c.page.getByRole('button', { name: 'Turn off', exact: true });
  await remove.focus(); await c.page.keyboard.press('Enter'); // a press with the keyboard: WebKit does not focus a button that is clicked
  const dlg = c.page.getByRole('dialog', { name: 'Confirm' });
  await dlg.waitFor(WAIT);
  assert.match(await dlg.innerText(), /Turn off this link\?/);
  // Tab and Shift+Tab loop inside the open dialog: it replaces a browser pop-up, which holds focus the same way.
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await c.page.keyboard.press(key);
    assert.ok(await c.page.evaluate(() => !!document.activeElement.closest('[role=dialog]')), `focus stays in the dialog after ${key}`);
  }
  await c.page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await c.page.evaluate(() => document.activeElement && document.activeElement.textContent), 'Turn off', 'focus goes back to the button that asked');
  assert.equal(await c.page.locator('#lk').count(), 1, 'cancelling kept the link');
  await remove.click();
  await dlg.getByRole('button', { name: 'Turn off' }).click();
  await c.page.getByRole('button', { name: 'Create a read-only link' }).waitFor(WAIT);
  await c.page.locator('#pe').fill('not an address');
  await c.page.getByRole('button', { name: 'Share', exact: true }).click();
  await c.page.getByRole('region', { name: 'Notices' }).getByRole('alert').waitFor(WAIT);
  await c.page.getByRole('link', { name: 'Report' }).click();
  const ask = c.page.getByRole('dialog', { name: /What is wrong with this page/ });
  await ask.waitFor(WAIT);
  await ask.getByRole('textbox').fill('phishing page');
  await c.page.keyboard.press('Enter');
  await c.page.locator('#rmsg', { hasText: 'Thank you' }).waitFor(WAIT);
  await noPolicyErrors(c.page);
  await finish(c, 'g-dialogs');
});

// ---- h. the command palette ----
test('h: Cmd or Ctrl+K opens a palette that opens tabs, themes and documents, also from inside the document, and Escape closes it', needsClicks, async () => {
  const other = await newDoc('motion h: other document');
  const doc = await newDoc('motion h: palette');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.keyboard.press('ControlOrMeta+k');
  const pal = c.page.getByRole('dialog', { name: 'Command palette' });
  await pal.waitFor(WAIT);
  await c.page.keyboard.press('Escape');
  await pal.waitFor({ state: 'detached', ...WAIT });
  await clickInFrame(c.page, c.frame.locator('[data-b]:not(style):not(script)').first(), { position: { x: 4, y: 4 } }); // focus is now inside the document's frame
  await c.page.keyboard.press('ControlOrMeta+k');
  await pal.waitFor(WAIT);
  await pal.getByRole('combobox').fill('history');
  await c.page.keyboard.press('Enter');
  await pal.waitFor({ state: 'detached', ...WAIT });
  await c.page.locator('.tabs button.on', { hasText: 'history' }).waitFor(WAIT);
  await c.page.keyboard.press('ControlOrMeta+k');
  await pal.waitFor(WAIT);
  await c.page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox', null, WAIT); // the palette clears its query as it opens, so typing before it has focus can be wiped
  await pal.getByRole('combobox').fill('fresco dark');
  await pal.getByRole('option').first().filter({ hasText: /fresco dark/i }).waitFor(WAIT); // Enter runs the first match, so wait for the list to be the filtered one
  await c.page.keyboard.press('Enter');
  await c.page.waitForFunction(() => document.documentElement.dataset.theme === 'fresco-dark', null, WAIT);
  await c.page.keyboard.press('ControlOrMeta+k');
  await noPolicyErrors(c.page); // before the next page load, whose own list starts empty
  await pal.getByRole('combobox').fill('other document');
  await pal.getByRole('option', { name: /motion h: other document/ }).waitFor(WAIT);
  await c.page.keyboard.press('Enter');
  await c.page.waitForURL(new RegExp(`/d/${other}$`));
  await finish(c, 'h-palette');
});

// The bug behind the journey above failing about one run in twenty in WebKit: fill puts the text in the box without a key press, WebKit ran
// the palette's document-list promise inside the box's input event, React redrew the box with the old empty search before reading that event,
// and Enter opened the first document instead of the theme. Here the list is handed over inside that event on purpose; WebKit and Chrome then
// run the palette's next step before React reads the event, Firefox after it.
test('h: text typed into the command palette stays when its document list arrives while the text goes in', async () => {
  const doc = await newDoc('motion h: list while typing');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (url, options) => {
      const r = await real(url, options);
      if (url !== '/api/docs') return r;
      const list = await r.json();
      // Resolved from a capture listener, the promise runs the palette's next step before React's own listener reads the event, in an engine
      // that runs promise reactions between listeners.
      r.json = () => new Promise((ok) => { window.__held = true; addEventListener('input', () => { window.__given = true; ok(list); }, { capture: true, once: true }); });
      return r;
    };
  });
  await c.page.keyboard.press('ControlOrMeta+k');
  const pal = c.page.getByRole('dialog', { name: 'Command palette' });
  await c.page.waitForFunction(() => window.__held, null, WAIT);
  await pal.getByRole('combobox').fill('fresco dark');
  assert.equal(await c.page.evaluate(() => window.__given), true, 'the palette got its document list inside the input event');
  assert.equal(await pal.getByRole('combobox').inputValue(), 'fresco dark', 'the typed text is still in the box');
  await pal.getByRole('option', { name: /^Theme: Fresco dark/ }).waitFor(WAIT);
  await c.page.keyboard.press('Enter');
  await c.page.waitForFunction(() => document.documentElement.dataset.theme === 'fresco-dark', null, WAIT);
  await finish(c, 'h-palette-list-while-typing');
});

/** Counts the palette messages that reach the page, so a journey cannot pass before the document has asked. */
const asks = (page) => page.evaluate(() => { window.__asks = 0; addEventListener('message', (e) => { if (e.data && e.data.herc === 1 && e.data.palette === true) window.__asks++; }); });

// Review findings frame-palette-unrestricted and palette-gate-open-while-typing: the frame's palette message opens the app's palette only with focus in the frame and a fresh user activation.
test('h: a document\'s own script cannot open the command palette while focus is not in its frame', { skip: !CHROME && 'a document\'s own script runs natively only in Chrome-family browsers; the runner\'s journeys are in browser/runner.test.js' }, async () => {
  const doc = await newDoc('motion h: hostile palette', '<!doctype html><p id="t">hostile</p><script>function ask(){parent.postMessage({herc:1,palette:true},"*")} setInterval(ask, 250);</script>');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await c.frame.locator('#t').waitFor(WAIT);
  // Playwright sends its own calls to the page as user gestures, so the page's activation stays fresh here: what keeps the palette shut is that focus is not in the frame.
  await asks(c.page);
  await c.page.waitForFunction(() => window.__asks >= 8, null, { timeout: 8000 });
  assert.equal(await c.page.getByRole('dialog', { name: 'Command palette' }).count(), 0, 'the document asked for the palette at least eight times and none opened');
  await finish(c, 'h-palette-hostile');
});

test('h: a document\'s own script cannot open the command palette while the person types in the New comment box', { skip: !CHROME && 'a document\'s own script runs natively only in Chrome-family browsers; the runner\'s journeys are in browser/runner.test.js' }, async () => {
  const doc = await newDoc('motion h: hostile palette typing', '<!doctype html><p id="t">hostile</p><script>function ask(){parent.postMessage({herc:1,palette:true},"*")} setTimeout(function(){ setInterval(ask, 250); }, 2000);</script>');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await c.frame.locator('#t').waitFor(WAIT);
  await asks(c.page);
  await c.page.getByRole('button', { name: /^comments/ }).click();
  const box = c.page.getByLabel('New comment');
  await box.click();
  // Typing keeps the page's user activation fresh the whole time the document is asking.
  for (let i = 0; i < 40 && (await c.page.evaluate(() => window.__asks)) < 8; i++) { await c.page.keyboard.type('x'); await c.page.waitForTimeout(200); }
  assert.ok(await c.page.evaluate(() => window.__asks) >= 8, 'the document asked at least eight times while the person typed');
  assert.equal(await c.page.getByRole('dialog', { name: 'Command palette' }).count(), 0, 'no palette opened over the person typing');
  assert.match(await box.inputValue(), /^x{5,}/, 'the keystrokes stayed in the box');
  await finish(c, 'h-palette-hostile-typing');
});

// ---- i. focus mode ----
test('i: focus mode slides the side panel away and the document takes the width; a second press turns the move around', needsClicks, async () => {
  const doc = await newDoc('motion i: focus');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  const before = await c.page.evaluate(() => document.querySelector('.stage').getBoundingClientRect().width);
  const grow = await watch(c.page, 'width', '.stage', () => c.page.locator('#focusbtn').click(), 900, { fromChange: true });
  assert.ok(distinct(grow) >= 4, 'the document widens through places in between');
  const full = await atRest(c.page, 'width', '.stage');
  assert.ok(full > before + 250, `the stage went from ${before} to ${full}`);
  // The spring passes 0 px before it rests. A value below 0 reaching the grid's columns would draw the stage 12 px wider than where it
  // ends (and under half as tall) for about 0.2 s before it steps back.
  assert.ok(Math.max(...grow) <= full + 0.5, `the document never widens past where it ends: ${Math.max(...grow)} drawn, ${full} at rest`);
  assert.equal(await c.page.locator('#side').getAttribute('inert'), '', 'the hidden panel cannot be reached by keyboard');
  await c.page.locator('#focusbtn').click();
  await c.page.waitForFunction((w) => Math.abs(document.querySelector('.stage').getBoundingClientRect().width - w) < 1.5, before, WAIT);
  assert.equal(await c.page.locator('#side').getAttribute('inert'), null);
  // A press while the first is still moving: the spring keeps its speed and goes back, it does not wait or jump.
  await c.page.locator('#focusbtn').click();
  const mid = await (await c.page.waitForFunction((w) => { const x = document.querySelector('.stage').getBoundingClientRect().width; return x > w + 2 && x; }, before, WAIT)).jsonValue();
  await c.page.locator('#focusbtn').click();
  await c.page.waitForFunction((w) => Math.abs(document.querySelector('.stage').getBoundingClientRect().width - w) < 1.5, before, WAIT);
  assert.ok(mid > before && mid < full - 2, `the second press came while it moved (${mid})`);
  await finish(c, 'i-focus-mode');
});

// ---- j. Home tiles in each document's own colour ----
test('j: Home shows documents as tiles in their own colours, with ink that reads at 4.5:1', needsClicks, async () => {
  await newDoc('motion j: night sky', PAGE_BG); await newDoc('motion j: plain note', '<!doctype html><title>plain</title><p>Nothing set.</p>');
  const c = await openAs('owner@bench.test', '/');
  const tile = c.page.locator('a.tile', { hasText: 'motion j: night sky' });
  await tile.waitFor(WAIT);
  const v = await tile.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, ink: getComputedStyle(e).color }));
  assert.equal(v.bg, 'rgb(16, 32, 48)');
  const lum = (col) => col.match(/\d+/g).slice(0, 3).map(Number).map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(v.bg), lum(v.ink)].sort((a, b) => b - a);
  assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `ink ${v.ink} on ${v.bg}`);
  const plain = await c.page.locator('a.tile', { hasText: 'motion j: plain note' }).evaluate((e) => e.getAttribute('data-tile'));
  assert.equal(plain, null, 'a document with no background of its own keeps the theme colours');
  // Opened in place from the tile, the viewer keeps the document's colour: the page wears it without a reload.
  await c.page.evaluate(() => { window.__marker = 'same page'; });
  // The document's frame is held back, so the colour can only come from what the tile's hover read, not from the frame's own report.
  await c.page.route('**/frame/*', async (r) => { await new Promise((ok) => setTimeout(ok, 3000)); await r.continue(); });
  await tile.click();
  await c.page.waitForURL(/\/d\//);
  await c.page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(16, 32, 48)' || getComputedStyle(document.documentElement).backgroundColor === 'rgb(16, 32, 48)', null, { timeout: 2000 });
  await c.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT);
  assert.equal(await c.page.evaluate(() => window.__marker), 'same page', 'the colour came without a page load');
  await finish(c, 'j-colour-tiles');
});

// ---- k. the theme spreads as a circle ----
test('k: a theme change spreads as a circle driven by a Motion spring, and the theme and its cookie change', needsClicks, async () => {
  const c = await openAs('owner@bench.test', '/account');
  await c.page.locator('button.thm').first().waitFor(WAIT);
  await c.page.locator('button.thm').first().click();
  const seen = await watch(c.page, 'reveal', null, () => c.page.getByRole('menuitemradio', { name: 'Fresco dark' }).click(), 3500, { fromChange: true });
  await c.page.waitForFunction(() => document.documentElement.dataset.theme === 'fresco-dark', null, WAIT);
  assert.ok((await c.context.cookies()).some((k) => k.name === 'herc_theme' && k.value === 'fresco-dark'));
  if (CHROME) {
    assert.ok(await c.page.evaluate(() => window.__vt) >= 1, 'the change ran as a view transition');
    const n = seen.filter((x) => Number.isFinite(x));
    assert.ok(distinct(n) >= 4 && Math.max(...n) >= 0.99, `the circle grows through places in between (${distinct(n)} values, up to ${Math.max(...n)})`);
  }
  await finish(c, 'k-theme-circle');
});

// ---- l. placeholders and instant comments ----
test('l: placeholders are in the first paint, only the switch to content moves, and loaded cards do not', async () => {
  const doc = await newDoc('motion l: placeholders');
  await (await scratch.signIn('commenter@bench.test')).post(`/api/docs/${doc}/comments`, { body: 'An existing comment.' });
  const html = await (await fetch(`${scratch.base}/d/${doc}`, { headers: { cookie: (await scratch.signIn('owner@bench.test')).cookie } })).text();
  assert.match(html, /class="skel"/, 'the server sends the placeholders');
  const c = await openAs('owner@bench.test', `/d/${doc}`, { });
  await c.page.route('**/api/docs/*/proposals', async (r) => { await new Promise((ok) => setTimeout(ok, 800)); await r.continue(); });
  await c.page.reload();
  await c.page.locator('.skel').waitFor(WAIT);
  await c.page.locator('.skel').waitFor({ state: 'detached', ...WAIT });
  const cards = await c.page.evaluate(() => [...document.querySelectorAll('.pane .card, .pane p')].map((e) => ({ opacity: getComputedStyle(e).opacity, transform: getComputedStyle(e).transform })));
  assert.ok(cards.every((k) => k.opacity === '1' && k.transform === 'none'), 'content that has loaded does not animate');
  await finish(c, 'l-placeholders');
});

// ---- m. hovering a comment lights its block ----
test('m: hovering a comment lights its block in the document, and leaving puts it out', needsClicks, async () => {
  const doc = await newDoc('motion m: glow');
  const first = await firstBlockId(doc);
  await (await scratch.signIn('commenter@bench.test')).post(`/api/docs/${doc}/comments`, { body: 'About this paragraph.', blockId: first });
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^comments/ }).click();
  const card = c.page.locator('.card', { hasText: 'About this paragraph.' });
  await card.hover();
  await c.frame.locator(`[data-b="${first}"].herc-glow`).waitFor(WAIT);
  await c.page.locator('header').hover();
  await c.frame.locator(`[data-b="${first}"].herc-glow`).waitFor({ state: 'detached', ...WAIT });
  await finish(c, 'm-hover-glow');
});

// ---- n. the phone's drag-up sheet ----
test('n: on a phone the side panel is a sheet that follows a drag and settles open or closed, and the document frame is tall', needsClicks, async () => {
  const doc = await newDoc('motion n: sheet');
  const c = await openAs('owner@bench.test', `/d/${doc}`, { viewport: { width: 390, height: 844 } });
  await c.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT);
  const sheet = c.page.locator('#side.sheet');
  await sheet.waitFor(WAIT);
  const frameH = await c.page.evaluate(() => document.querySelector('#frame').getBoundingClientRect().height);
  assert.ok(frameH > 400, `the frame is ${frameH}px tall`);
  const top = () => sheet.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await c.page.waitForFunction(() => document.querySelector('#side').getBoundingClientRect().top > 700, null, WAIT);
  const grab = c.page.locator('.grab'); const g = await grab.boundingBox();
  await c.page.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await c.page.mouse.down();
  await dragTo(c.page, g.x + g.width / 2, g.y + g.height / 2, g.y + g.height / 2 - 150);
  const during = await top();
  assert.ok(during < 700 && during > 250, `the sheet follows the finger (${during})`);
  await dragTo(c.page, g.x + g.width / 2, g.y + g.height / 2 - 150, g.y - 400); await c.page.mouse.up();
  await c.page.waitForFunction(() => document.querySelector('#side').getBoundingClientRect().top < 300, null, WAIT);
  assert.equal(await grab.getAttribute('aria-expanded'), 'true');
  // The sheet crosses 300 px while its spring is still settling; the handle is read once it has stopped, or the press lands beside it.
  await c.page.evaluate(() => new Promise((ok) => { let last = -1, n = 0; const tick = () => { const t = document.querySelector('#side').getBoundingClientRect().top; n = t === last ? n + 1 : 0; last = t; if (n >= 12) ok(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }));
  const g2 = await grab.boundingBox();
  await c.page.mouse.move(g2.x + g2.width / 2, g2.y + 10); await c.page.mouse.down();
  await dragTo(c.page, g2.x + g2.width / 2, g2.y + 10, g2.y + 500); await c.page.mouse.up();
  await c.page.waitForFunction(() => document.querySelector('#side').getBoundingClientRect().top > 700, null, WAIT);
  assert.equal(await grab.getAttribute('aria-expanded'), 'false');
  await finish(c, 'n-phone-sheet');
});

// ---- reduced motion ----
test('reduced motion: every move is a cut, the shimmer stops, and no animation is running after each press', needsClicks, async () => {
  const doc = await threeRevisions('motion reduced');
  await proposal(doc, 'Say it differently', 'Something different.');
  assert.equal((await owner.post(`/api/docs/${doc}/access`, { link: true })).status, 200);
  const c = await openAs('owner@bench.test', `/d/${doc}`, { reducedMotion: 'reduce' });
  await c.page.route('**/api/docs/*/comments', async (r) => { await new Promise((ok) => setTimeout(ok, 500)); await r.continue(); });
  await c.page.reload();
  await c.page.locator('.skel').waitFor(WAIT);
  assert.equal(await c.page.evaluate(() => document.getAnimations().length), 0, 'the shimmer is not running');
  await loaded(c);
  // A thing that is still moving passes through a new style on every frame; a cut shows a few. Count the different styles one element wore after each press.
  await c.page.evaluate(() => { window.__writes = new Map(); new MutationObserver((ms) => { for (const m of ms) if (m.attributeName === 'style') { const seen = window.__writes.get(m.target) || new Set(); seen.add(m.target.getAttribute('style')); window.__writes.set(m.target, seen); } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style'] }); });
  const after = async (what) => {
    await c.page.waitForTimeout(700);
    const r = await c.page.evaluate(() => { const top = [...window.__writes].sort((a, b) => b[1].size - a[1].size)[0]; const worst = top ? top[1].size : 0; const who = top ? `${top[0].tagName.toLowerCase()}.${top[0].className}` : ''; window.__writes = new Map(); return { running: document.getAnimations().length, worst, who }; });
    assert.equal(r.running, 0, `after ${what} an animation is still running`);
    assert.ok(r.worst <= 6, `after ${what} something is still moving (${r.worst} different styles on ${r.who})`);
  };
  await c.page.getByRole('button', { name: /^comments/ }).click(); await after('opening a tab');
  await c.page.locator('#focusbtn').click(); await after('focus mode');
  await c.page.locator('#focusbtn').click(); await after('leaving focus mode');
  await c.page.keyboard.press('ControlOrMeta+k'); await after('opening the palette');
  await c.page.keyboard.press('Escape'); await after('closing the palette');
  await c.page.getByRole('button', { name: /^history/ }).click(); await after('the history tab');
  await c.page.locator('#rv-1').getByRole('button', { name: 'View' }).click(); await after('viewing a revision');
  const count = await c.page.evaluate(() => document.querySelectorAll('iframe[data-frame]').length);
  assert.equal(count, 1, 'a cut leaves one frame');
  await c.page.getByRole('button', { name: 'Back to current' }).click(); await after('going back to current');
  await c.page.getByRole('button', { name: /^manage/ }).click();
  await c.page.locator('.card', { hasText: 'commenter@bench.test' }).getByRole('button', { name: 'Remove' }).click(); await after('removing someone, which offers Undo');
  await c.page.getByRole('button', { name: 'Turn off', exact: true }).focus(); await c.page.keyboard.press('Enter');
  await c.page.getByRole('dialog', { name: 'Confirm' }).waitFor(WAIT); await after('opening the Turn off confirmation');
  await c.page.keyboard.press('Escape'); await c.page.getByRole('dialog').waitFor({ state: 'detached', ...WAIT }); await after('pressing Escape');
  await c.page.locator('button.thm').first().click(); await after('opening the theme menu');
  await c.page.getByRole('menuitemradio', { name: 'Minimal' }).click(); await after('changing the theme');
  assert.equal(await c.page.evaluate(() => document.documentElement.dataset.theme), 'minimal');
  assert.equal(await c.page.evaluate(() => window.__vt), 0, 'no view transition starts');
  await c.page.getByRole('button', { name: /^proposals/ }).click();
  await c.page.getByRole('button', { name: 'Reject' }).click(); await after('rejecting a proposal');
  await finish(c, 'reduced-motion');
});
