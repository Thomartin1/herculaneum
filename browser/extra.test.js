// The extra motions of HERC-91 (options o to v, x and z that the captain picked), one journey each, and one with reduced motion.
// They run in Chrome for Testing, and again in Firefox and WebKit (HERC_BROWSER); in WebKit on a Mac whose display is asleep, the journeys that click, hover
// or drag are skipped (browser/webkit-clicks.js). A move is seen the way a person sees it: a position, size or opacity is read
// while the move runs, so a cut (one value) and a spring (many values in between) are told apart. HERC_RECORD=<folder> records each journey as a .webm.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { needsClicks } from './webkit-clicks.js';
import { startScratch } from '../scripts/try.js';
import { said, waitSaid } from './said.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW = fs.readFileSync(path.join(ROOT, 'examples', 'review.html'), 'utf8');
const PLAIN = '<!doctype html><title>Plain</title><h1>Plain</h1><p>Stars over the bay.</p><p>Tides come in.</p>';
const WAIT = { timeout: 10000 };
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
const CHROME = ENGINE === 'chrome';
const RECORD = process.env.HERC_RECORD;
let scratch, browser, owner, editor, stillBrowser;

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  editor = await scratch.signIn('editor@bench.test', 'Editor');
  browser = await LAUNCH[ENGINE]();
  // Chrome's emulated reduced motion never reaches a sandboxed frame in its own process; the launch flag does.
  stillBrowser = CHROME ? await launchChrome({ args: ['--force-prefers-reduced-motion'] }) : browser;
  if (RECORD) fs.mkdirSync(RECORD, { recursive: true });
});
after(async () => { await browser?.close(); if (stillBrowser !== browser) await stillBrowser?.close(); await scratch?.stop(); });

async function newDoc(title, html = REVIEW) {
  const made = await owner.post('/api/docs', { title, html });
  assert.equal(made.status, 201);
  for (const p of scratch.people.filter((x) => x.role !== 'owner')) await owner.post(`/api/docs/${made.body.id}/members`, { user: p.email, role: p.role });
  return made.body.id;
}
const firstBlockId = async (doc) => (await owner.get(`/api/docs/${doc}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
/** One more revision, made as the editor and accepted by the owner: the first block says `text`. Resolves the block's id. */
async function revise(doc, text) {
  const block = await firstBlockId(doc);
  const made = await editor.post(`/api/docs/${doc}/proposals`, { intent: `Say ${text}`, ops: [{ op: 'replace', block, html: text }] });
  assert.equal(made.status, 201);
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);
  return block;
}

/** `glow: true` keeps what the document's frames draw of the changed-block glow (keepGlow), for glowOver. */
async function openAs(email, url, { reducedMotion = 'no-preference', viewport = { width: 1280, height: 800 }, glow = false, ...options } = {}) {
  const context = await (reducedMotion === 'reduce' ? stillBrowser : browser).newContext({ viewport, reducedMotion, ...(RECORD ? { recordVideo: { dir: RECORD, size: viewport } } : {}), ...options });
  const me = await scratch.signIn(email);
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  if (glow) await context.addInitScript(keepGlow);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__vt = 0; if (document.startViewTransition) { const f = document.startViewTransition.bind(document); document.startViewTransition = (...a) => { window.__vt++; return f(...a); }; }
    window.__violations = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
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
/** Resolves once the side panel and the box in it have stood still for 12 frames in a row: the panel closes an open @ list when it scrolls, so typing while it is still settling can lose the list. */
const still = (page, sel) => page.evaluate((q) => new Promise((ok) => {
  const key = () => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left, r.top, r.width, r.height, document.getElementById('side').scrollTop].join(); };
  let last = key(), n = 0;
  const tick = () => { const k = key(); n = k === last ? n + 1 : 0; last = k; if (n >= 12) ok(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}), sel);
const loaded = async (ctx) => { await ctx.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT); await ctx.page.getByRole('button', { name: /^proposals/ }).waitFor(WAIT); };
const noPolicyErrors = async (page) => assert.deepEqual(await page.evaluate(() => window.__violations), [], 'the page policy was not violated');
const distinct = (xs) => new Set(xs.map((x) => JSON.stringify(x))).size;
const frames2 = () => new Promise((ok) => setTimeout(ok, 60));

/** Playwright runs this in the page: one reading on every animation frame for `span` ms, and resolves the readings. With `fromChange` the `span` ms
 * start at the first reading that differs from the first one, and with no change it stops after `wait` ms; with `still` it stops as soon as that
 * many frames in a row read the same. */
const sampler = ({ name, arg, span, fromChange = false, wait = 0, still = 0 }) => new Promise((done) => {
  const q = (sel) => document.querySelector(sel);
  const R = {
    rect: (sel) => { const e = q(sel); if (!e) return null; const r = e.getBoundingClientRect(); return `${Math.round(r.left * 10) / 10},${Math.round(r.top * 10) / 10},${Math.round(r.width * 10) / 10},${Math.round(r.height * 10) / 10}`; },
    width: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().width * 10) / 10 : null; },
    height: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().height * 10) / 10 : null; },
    scaleX: (sel) => { const e = q(sel); return e ? Math.round(new DOMMatrix(getComputedStyle(e).transform).a * 100) / 100 : null; },
    opacity: (sel) => { const e = q(sel); return e ? Number(getComputedStyle(e).opacity) : null; },
    // Where the digits of a rolling number are: the parts of its shadow root that move.
    rolling: (sel) => { const h = q(sel)?.querySelector('number-flow-react'); return h && h.shadowRoot ? [...h.shadowRoot.querySelectorAll('.digit, .digit__num, .number')].map((d) => { const r = d.getBoundingClientRect(); return `${Math.round(r.top * 10)}:${Math.round(r.left * 10)}:${getComputedStyle(d).opacity}`; }).join('|') : null; },
    ring: () => { const e = q('.ring'); if (!e) return null; const r = e.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Number(getComputedStyle(e).opacity).toFixed(1)}`; },
    // The ring against the focused control: its opacity, how far its corner is from 3 px outside the control's, and whether the browser counts
    // the focus as keyboard focus.
    ringOn: () => {
      const e = q('.ring'), a = document.activeElement; if (!e || !a) return null;
      const r = e.getBoundingClientRect(), b = a.getBoundingClientRect();
      return { op: getComputedStyle(e).opacity, dx: Math.round(Math.abs(r.left - (b.left - 3)) * 10) / 10, dy: Math.round(Math.abs(r.top - (b.top - 3)) * 10) / 10, keyboard: a.matches(':focus-visible') };
    },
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
/** Runs in the page: from now on keeps what the Live pill says after each change in it, and each width the browser lays it out at for a frame about
 * to be painted (a ResizeObserver: a reading on an animation frame runs before Motion's own frame has changed the pill, so it can miss that frame). */
const keepPill = () => {
  const e = document.querySelector('.live'), log = window.__pill = { said: [e.textContent], widths: [] };
  new MutationObserver(() => log.said.push(e.textContent)).observe(e, { childList: true, subtree: true, characterData: true });
  new ResizeObserver((rs) => log.widths.push(Math.round(rs[0].borderBoxSize[0].inlineSize * 10) / 10)).observe(e);
};
const changes = (xs) => xs.filter((x, i) => i === 0 || x !== xs[i - 1]);
/** The reading once it has been the same for 12 frames in a row: a spring comes to rest as late as the machine makes it. After 10 s, the last reading. */
const atRest = async (page, name, arg) => (await page.evaluate(sampler, { name, arg, span: WAIT.timeout, still: 12 })).at(-1);
/** The document's front frame, to read inside it. */
const inFrame = async (page) => (await (await page.locator('#frame').elementHandle()).contentFrame());
/** Runs in every frame of the page as an init script, so it is in place before the bridge lights a block: from the first frame drawn with a block
 * glowing, it keeps one reading per drawn frame (the animation frame's time, and each glowing block's shadow and animation) until a frame is drawn
 * with none, which is the last reading. The glow is read on the frames the document draws, not from the test: on the Linux runner WebKit can draw
 * nothing in the frame for up to 2.6 s after the glow's last drawn frame, and the animation's end, which takes the glow off, waits for the next
 * drawn frame, so the class stayed up to 5.1 s while what was drawn lasted 2.25 to 2.48 s, and the computed style read in between kept the last
 * drawn value (32 runs on 30 Dec 2026). */
const keepGlow = () => {
  if (window.top === window) return;
  const log = window.__glow = [];
  let raf = 0;
  const tick = (t) => {
    const lit = [...document.querySelectorAll('.herc-fresh')].map((e) => { const s = getComputedStyle(e); return { b: e.getAttribute('data-b'), shadow: s.boxShadow, name: s.animationName }; });
    log.push({ t, lit });
    raf = lit.length ? requestAnimationFrame(tick) : 0;
  };
  new MutationObserver(() => { if (!raf && document.querySelector('.herc-fresh')) raf = requestAnimationFrame(tick); }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
};
/** What keepGlow kept of block `id` in the front frame, one reading per drawn frame (`at` in ms), once the block has glowed and stopped glowing,
 * or after 15 s: a revision comes with the next poll, as late as the machine makes it. The page must be opened with `glow: true`. */
async function glowOver(page, id) {
  let out = [], kept = false; const end = Date.now() + 15000;
  while (Date.now() < end && !(out.some((r) => r.fresh) && out.at(-1).fresh === false)) {
    const log = await inFrame(page).then((f) => f && f.evaluate(() => window.__glow ?? null)).catch(() => undefined); // undefined: a frame being replaced
    if (log) {
      kept = true;
      out = log.map(({ t, lit }) => { const r = lit.find((x) => x.b === id); return { fresh: !!r, shadow: r ? r.shadow : 'none', name: r ? r.name : 'none', at: t }; });
    }
    await new Promise((ok) => setTimeout(ok, 50));
  }
  assert.ok(kept, 'glowOver reads what keepGlow kept: open the page with { glow: true }');
  return out;
}
const spread = (s) => { const px = (s || '').match(/(-?[\d.]+)px/g) || []; return px.length >= 4 ? Number(px[3].replace('px', '')) : 0; };

// ---- o. changed blocks glow, then fade ----
test('o: a revision that arrives while reading makes its changed blocks glow for about 2.5 s, fading in and out; so do the blocks changed since the last visit', async () => {
  const doc = await newDoc('extra o: glow');
  const c = await openAs('owner@bench.test', `/d/${doc}`, { glow: true });
  await loaded(c);
  const block = await revise(doc, 'A paragraph that changed while you read.');
  const seen = await glowOver(c.page, block);
  const lit = seen.filter((s) => s.fresh);
  assert.ok(lit.length >= 10, `the changed block carries the glow (seen on ${lit.length} readings)`);
  assert.equal(new Set(lit.map((s) => s.name)).size, 1); assert.equal(lit[0].name, 'herc-fresh');
  const spans = lit.map((s) => spread(s.shadow));
  assert.ok(Math.max(...spans) >= 2.5, `it reaches a full glow (${Math.max(...spans)} px)`);
  assert.ok(spans.some((x) => x > 0.3 && x < 2.2), 'and passes through places in between going in or out');
  const dur = lit.at(-1).at - lit[0].at;
  assert.ok(dur > 2000 && dur < 3600, `it lasts about 2.5 s (${dur} ms)`);
  assert.ok(seen.at(-1).fresh === false, 'and it is gone afterwards');
  // Blocks that did not change do not glow.
  const f = await inFrame(c.page);
  assert.equal(await f.evaluate((b) => [...document.querySelectorAll('.herc-fresh')].filter((e) => e.getAttribute('data-b') !== b).length, block), 0);
  // Changed since the last visit: the page remembered the revision it showed, so reopening after another revision glows that one.
  const block2 = await revise(doc, 'A second change, made while nobody looked.');
  await c.page.goto(`${scratch.base}/d/${doc}`);
  await loaded(c);
  const again = await glowOver(c.page, block2);
  assert.ok(again.some((s) => s.fresh), 'the block changed since the last visit glows when the document opens');
  await noPolicyErrors(c.page);
  await finish(c, 'o-glow');
});

test('o: a person who opens a document for the first time sees nothing glow, and a read-only link has no glow and no script in its frame', async () => {
  const doc = await newDoc('extra o: first visit', PLAIN);
  await revise(doc, 'Changed before anyone came.');
  assert.equal((await owner.post(`/api/docs/${doc}/access`, { link: true })).status, 200);
  const c = await openAs('viewer@bench.test', `/d/${doc}`);
  await c.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT);
  await new Promise((ok) => setTimeout(ok, 1500));
  const f = await inFrame(c.page);
  assert.equal(await f.evaluate(() => document.querySelectorAll('.herc-fresh').length), 0, 'a first visit has no last revision to compare with');
  // Ids that are no block, or not an id at all, make nothing glow.
  await c.page.evaluate(() => document.getElementById('frame').contentWindow.postMessage({ herc: 1, fresh: ['nope', '"],body,[x="', 'x'.repeat(60), 7] }, '*'));
  await new Promise((ok) => setTimeout(ok, 600));
  assert.equal(await f.evaluate(() => document.querySelectorAll('.herc-fresh').length), 0, 'a malformed id or one that is no block glows nothing');
  await finish(c, 'o-first-visit');
  const url = (await owner.get(`/api/docs/${doc}/members`)).body.access.link;
  const share = await openAs('viewer@bench.test', new URL(url).pathname);
  await share.frame.locator('p').first().waitFor(WAIT);
  await revise(doc, 'Changed while a link was open.');
  await new Promise((ok) => setTimeout(ok, 6000));
  const g = await inFrame(share.page);
  assert.deepEqual(await g.evaluate(() => ({ scripts: document.querySelectorAll('script').length, fresh: document.querySelectorAll('.herc-fresh').length })), { scripts: 0, fresh: 0 });
  assert.ok(await g.evaluate(() => document.querySelectorAll('[data-b]').length) > 0, 'the link page showed the document');
  await finish(share, 'o-link');
});

// ---- p. the Live pill ----
test('p: the Live pill says what the poll brought, shrinks back, and opens it when pressed', needsClicks, async () => {
  const doc = await newDoc('extra p: pill');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  const pill = c.page.locator('.live');
  await pill.waitFor(WAIT);
  assert.equal(await said(c.page, '.live'), 'Live');
  const before = await pill.evaluate((e) => e.getBoundingClientRect().width);
  await owner.post(`/api/docs/${doc}/comments`, { body: 'My own note.' }); // the person's own actions are not news to them
  // The poll that brings the comment redraws its tab's count and the pill together.
  await waitSaid(c.page, '.tabs button:nth-of-type(2) .cnt', '1', 12000);
  assert.equal(await said(c.page, '.live'), 'Live', 'nothing announces what you did yourself');
  const grown = watch(c.page, 'width', '.live', () => editor.post(`/api/docs/${doc}/comments`, { body: 'Is this the final figure?' }), 1500, { fromChange: true });
  await pill.getByRole('button', { name: /commented/ }).waitFor({ timeout: 12000 });
  assert.match(await said(c.page, '.live'), /Editor commented/);
  await c.page.waitForFunction((w) => document.querySelector('.live').getBoundingClientRect().width > w + 40, before, WAIT).catch(() => assert.fail('the pill is wider while it speaks'));
  await pill.getByRole('button', { name: /commented/ }).click();
  assert.equal(await c.page.getByRole('button', { name: /^comments/ }).getAttribute('aria-pressed'), 'true', 'pressing it opens the Comments tab');
  const widths = await grown;
  assert.ok(distinct(widths.filter((w) => w > before + 2 && w < Math.max(...widths) - 2)) >= 2, 'it grew through places in between');
  await waitSaid(c.page, '.live', 'Live');
  // Left alone, it shrinks back by itself.
  await editor.post(`/api/docs/${doc}/comments`, { body: 'A second thought.' });
  await pill.getByRole('button', { name: /commented/ }).waitFor({ timeout: 12000 });
  await waitSaid(c.page, '.live', 'Live', 12000);
  assert.ok(Math.abs((await pill.evaluate((e) => e.getBoundingClientRect().width)) - before) < 3, 'and is its first width again');
  await noPolicyErrors(c.page);
  await finish(c, 'p-live-pill');
});

// ---- q. counts roll ----
test('q: a tab count, the unread count and the revision roll digit by digit and are read whole, and an upload counts up', async () => {
  const doc = await newDoc('extra q: counts');
  const other = await newDoc('extra q: elsewhere');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  const tab = c.page.getByRole('button', { name: /^comments/ });
  await tab.locator('.cnt').waitFor(WAIT);
  assert.equal(await said(c.page, '.tabs button:nth-of-type(2) .cnt'), '0');
  const same = await c.page.evaluate(() => { const b = document.querySelector('.tabs button:nth-of-type(2)'), t = b.querySelector('.tl').getBoundingClientRect(), n = b.querySelector('.cnt').getBoundingClientRect(); return n.top < t.bottom && n.left >= t.right - 1; });
  assert.ok(same, 'the count sits beside the tab\'s name, not under it');
  const lit = await c.page.evaluate(() => [...document.querySelectorAll('.tabs > button')].map((b, i) => { const r = b.getBoundingClientRect(), t = document.querySelectorAll('.tabs .lit .tabcopy')[i].getBoundingClientRect(); return Math.max(Math.abs(r.left - t.left), Math.abs(r.width - t.width)); }));
  assert.ok(lit.length >= 3 && lit.every((d) => d <= 1), `each label copied under the marker lines up with its own button (${lit.map((d) => d.toFixed(1))})`);
  const rolled = watch(c.page, 'rolling', '.tabs button:nth-of-type(2) .cnt', async () => {
    await editor.post(`/api/docs/${doc}/comments`, { body: 'One.' });
    await waitSaid(c.page, '.tabs button:nth-of-type(2) .cnt', '1', 12000);
  }, 1500, { fromChange: true });
  const states = await rolled;
  assert.ok(distinct(states) >= 3, `the number rolls through places in between (${distinct(states)} positions)`);
  assert.equal(await c.page.getByRole('button', { name: /^comments\s*1$/ }).count(), 1, 'a screen reader gets the whole number in the tab\'s name');
  const unread0 = Number((await said(c.page, '#unread') || '0').replace(/\D/g, ''));
  await editor.post(`/api/docs/${other}/comments`, { body: 'Elsewhere.' });
  await waitSaid(c.page, '#unread', `${unread0 + 1} unread`, 12000);
  await noPolicyErrors(c.page);
  await finish(c, 'q-counts-roll');
  const home = await openAs('owner@bench.test', '/');
  await home.page.locator('#files').setInputFiles([1, 2, 3].map((i) => ({ name: `n${i}.html`, mimeType: 'text/html', buffer: Buffer.from(`<!doctype html><title>Upload ${i}</title><p>${i}</p>`) })));
  await waitSaid(home.page, '#upcount', '3 of 3 uploaded', 15000);
  await noPolicyErrors(home.page);
  await finish(home, 'q-uploads');
});

test('q: on a desktop in Fresco, with a two-digit count, no tab name is cut short', async () => {
  const doc = await newDoc('extra q: wide tabs');
  for (let i = 0; i < 12; i++) await editor.post(`/api/docs/${doc}/comments`, { body: `Note ${i}.` });
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await c.context.addCookies([{ name: 'herc_theme', value: 'fresco-light', url: scratch.base }]);
  await c.page.reload();
  await loaded(c);
  await waitSaid(c.page, '.tabs button:nth-of-type(2) .cnt', '12', 12000);
  const cut = await c.page.evaluate(() => { const row = document.querySelector('.tabs').getBoundingClientRect(); const textWidth = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width; }; return [...document.querySelectorAll('.tabs > button .tl')].filter((e) => e.getClientRects().length !== 1 || e.getBoundingClientRect().right > row.right + 0.5 || textWidth(e) > e.getBoundingClientRect().width + 0.5).map((e) => e.textContent); });
  assert.deepEqual(cut, [], 'every tab name shows whole');
  await c.context.close();
});

for (const width of [360, 375, 390]) test(`q: on a ${width} px phone in Minimal every tab name and its count stay whole on one line and the row does not scroll sideways`, async () => {
  const doc = await newDoc('extra q: narrow tabs');
  for (let i = 0; i < 10; i++) await editor.post(`/api/docs/${doc}/comments`, { body: `Note ${i}.` });
  const c = await openAs('owner@bench.test', `/d/${doc}`, { viewport: { width, height: 800 } });
  await c.context.addCookies([{ name: 'herc_theme', value: 'minimal', url: scratch.base }]);
  await c.page.reload();
  await loaded(c);
  await waitSaid(c.page, '.tabs button:nth-of-type(2) .cnt', '10', 12000);
  const fit = await c.page.evaluate(() => {
    const t = document.querySelector('.tabs');
    const textWidth = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width; };
    const names = [...t.querySelectorAll(':scope > button .tl')];
    const lit = [...t.querySelectorAll(':scope > button')].map((b, i) => { const r = b.getBoundingClientRect(), c = t.querySelectorAll('.lit .tabcopy')[i].getBoundingClientRect(); return Math.max(Math.abs(r.left - c.left), Math.abs(r.width - c.width), Math.abs(r.height - c.height)); });
    const beside = [...t.querySelectorAll(':scope > button')].every((b) => !b.querySelector('.cnt') || b.querySelector('.cnt').getBoundingClientRect().top < b.querySelector('.tl').getBoundingClientRect().bottom);
    return { lit, beside, scroll: t.scrollWidth, client: t.clientWidth, theme: document.documentElement.dataset.theme, shown: names.map((e) => e.textContent), cut: names.filter((e) => e.getClientRects().length !== 1 || e.getBoundingClientRect().right > t.getBoundingClientRect().right + 0.5 || textWidth(e) > e.getBoundingClientRect().width + 0.5).map((e) => e.textContent) };
  });
  assert.equal(fit.theme, 'minimal');
  assert.equal(fit.scroll, fit.client, 'the row does not scroll sideways');
  assert.ok(fit.beside, 'every count stays beside its name, on the name\'s line');
  assert.ok(fit.lit.every((d) => d <= 1), `each label copied under the marker has its own button's box (${fit.lit.map((d) => d.toFixed(1))})`);
  assert.deepEqual(fit.cut, [], `every tab name shows whole on one line (${fit.shown})`);
  await c.context.close();
});

// ---- r. buttons answer in their label ----
test('r: Copy link becomes Copied with a drawn check and returns, and Comment says Sent', needsClicks, async () => {
  const doc = await newDoc('extra r: labels');
  assert.equal((await owner.post(`/api/docs/${doc}/access`, { link: true })).status, 200);
  const c = await openAs('owner@bench.test', `/d/${doc}`, CHROME ? { permissions: ['clipboard-read', 'clipboard-write'] } : {});
  await loaded(c);
  await c.page.getByRole('button', { name: /^manage/ }).click();
  const copy = c.page.locator('button', { hasText: /^Copy link$/ });
  await copy.waitFor(WAIT);
  await copy.click();
  await c.page.locator('button .ans', { hasText: 'Copied' }).waitFor({ timeout: 3000 });
  assert.equal(await c.page.locator('button .ans svg.check').count(), 1, 'a check is drawn beside it');
  if (CHROME) assert.equal(await c.page.evaluate(() => navigator.clipboard.readText()), (await owner.get(`/api/docs/${doc}/members`)).body.access.link, 'and the link is on the clipboard');
  await c.page.locator('button .ans', { hasText: 'Copy link' }).waitFor({ timeout: 4000 });
  await c.page.locator('button .ans svg.check').waitFor({ state: 'detached', timeout: 3000 }); // the label has gone back and the check has left
  await c.page.getByRole('button', { name: /^comments/ }).click();
  await c.page.getByLabel('New comment').fill('Looks right.');
  await c.page.getByRole('button', { name: 'Comment', exact: true }).click();
  await c.page.locator('button .ans', { hasText: 'Sent' }).waitFor({ timeout: 3000 });
  await c.page.locator('button .ans', { hasText: /^Comment$/ }).waitFor({ timeout: 4000 });
  await noPolicyErrors(c.page);
  await finish(c, 'r-labels');
});

// ---- s. Undo instead of pop-ups ----
test('s: removing a person ends their access at once and offers Undo for 5 s that gives back the same role; a thread resolves at once and Undo reopens it', needsClicks, async () => {
  const doc = await newDoc('extra s: undo');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^manage/ }).click();
  const row = c.page.locator('.card', { hasText: 'commenter@bench.test' });
  const roleOf = async (email) => (await owner.get(`/api/docs/${doc}/members`)).body.members.find((m) => m.email === email)?.role;
  assert.equal(await roleOf('commenter@bench.test'), 'commenter');
  await row.getByRole('button', { name: 'Remove' }).click();
  assert.equal(await c.page.getByRole('dialog').count(), 0, 'no pop-up asks first');
  const notice = c.page.getByRole('region', { name: 'Notices' }).getByRole('status').filter({ hasText: 'removed from this document' });
  await notice.waitFor(WAIT);
  assert.equal(await roleOf('commenter@bench.test'), undefined, 'access has already ended');
  const bar = await watch(c.page, 'scaleX', '.notice .drain', () => frames2(), 1200);
  assert.ok(distinct(bar.filter((x) => x !== null && x < 1)) >= 3 && bar.at(-1) < bar[0], 'a bar drains while the time runs');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await notice.waitFor({ state: 'detached', ...WAIT });
  await c.page.locator('.card', { hasText: 'commenter@bench.test' }).waitFor(WAIT);
  assert.equal(await roleOf('commenter@bench.test'), 'commenter', 'Undo gives back the same role');
  // Left alone for 5 s, the removal stands and the notice goes.
  await c.page.locator('.card', { hasText: 'viewer@bench.test' }).getByRole('button', { name: 'Remove' }).click();
  const gone = c.page.getByRole('region', { name: 'Notices' }).getByRole('status').filter({ hasText: 'removed from this document' });
  await gone.waitFor(WAIT);
  await gone.waitFor({ state: 'detached', timeout: 8000 });
  assert.equal(await roleOf('viewer@bench.test'), undefined);
  // A thread resolves at once; Undo reopens it.
  const made = await editor.post(`/api/docs/${doc}/comments`, { body: 'Please check the total.' });
  const thread = made.body.comment.threadId;
  const statusOf = async () => (await owner.get(`/api/docs/${doc}/comments`)).body.find((t) => t.id === thread).status;
  await c.page.getByRole('button', { name: /^comments/ }).click();
  await c.page.locator('.card', { hasText: 'Please check the total.' }).getByRole('button', { name: 'Resolve' }).click({ timeout: 15000 });
  const resolved = c.page.getByRole('region', { name: 'Notices' }).getByRole('status').filter({ hasText: 'Thread resolved' });
  await resolved.waitFor(WAIT);
  assert.equal(await statusOf(), 'resolved');
  await resolved.getByRole('button', { name: 'Undo' }).click();
  await resolved.waitFor({ state: 'detached', ...WAIT });
  await waitSaid(c.page, '#resolved summary', 'Resolved · 0');
  assert.notEqual(await statusOf(), 'resolved');
  await noPolicyErrors(c.page);
  await finish(c, 's-undo');
});

test('s: removing someone from a workspace has no pop-up and Undo puts them back with their role; leaving yourself still asks', needsClicks, async () => {
  const c = await openAs('owner@bench.test', '/workspaces');
  const row = c.page.locator('li', { hasText: 'editor@bench.test' }).or(c.page.locator('li', { hasText: 'Editor' })).first();
  await row.waitFor(WAIT);
  const roles = async () => (await owner.get('/api/workspaces/w1')).body.members.map((m) => `${m.name}:${m.role}`).sort();
  const was = await roles();
  assert.ok(was.some((x) => x.startsWith('Editor:')));
  await row.getByRole('button', { name: 'Remove' }).click();
  assert.equal(await c.page.getByRole('dialog').count(), 0, 'no pop-up');
  const notice = c.page.getByRole('region', { name: 'Notices' }).getByRole('status').filter({ hasText: 'removed from the workspace' });
  await notice.waitFor(WAIT);
  assert.ok(!(await roles()).some((x) => x.startsWith('Editor:')), 'they are out at once');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await c.page.locator('li', { hasText: 'Editor' }).first().waitFor(WAIT);
  assert.deepEqual(await roles(), was, 'back with the same role');
  await c.page.locator('li', { hasText: '(you)' }).getByRole('button', { name: 'Leave' }).click();
  await c.page.getByRole('dialog').waitFor(WAIT);
  await c.page.keyboard.press('Escape');
  await finish(c, 's-workspace-undo');
});

// ---- t. menus grow from their button ----
test('t: the theme menu grows from its button, stays against it, and a choice changes the theme', needsClicks, async () => {
  const c = await openAs('owner@bench.test', '/account');
  const button = c.page.locator('button.thm').first();
  await button.waitFor(WAIT);
  const seen = await watch(c.page, 'rect', '.thmmenu', () => button.click(), 900, { fromChange: true });
  const rects = seen.filter(Boolean).map((r) => r.split(',').map(Number));
  assert.ok(distinct(rects.map((r) => r[2])) >= 3, `the menu grows through widths in between (${distinct(rects.map((r) => r[2]))} widths)`);
  const first = rects[0], last = rects.at(-1);
  assert.ok(first[2] < last[2] * 0.97, 'it starts smaller than it ends');
  const box = await c.page.locator('.thmmenu').evaluate((e) => e.getBoundingClientRect().toJSON()), b = await button.evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(box.right - b.right) <= 1.5, 'its right edge is the button\'s');
  assert.ok(box.top >= b.bottom, 'and it hangs below the button');
  assert.equal(await c.page.evaluate(() => document.activeElement.getAttribute('aria-checked')), 'true', 'focus is on the chosen theme');
  await c.page.keyboard.press('ArrowDown'); await c.page.keyboard.press('Enter');
  await c.page.waitForFunction(() => document.documentElement.dataset.theme !== 'auto', null, WAIT);
  await c.page.locator('.thmmenu').waitFor({ state: 'detached', timeout: 3000 }); // the menu has closed
  await c.page.keyboard.press('Escape');
  await noPolicyErrors(c.page);
  await finish(c, 't-menu');
});

// ---- u. mentions at the caret, a growing box ----
test('u: @ suggestions open at the caret, only people with access are offered, and the comment box grows with its text up to a limit', needsClicks, async () => {
  const doc = await newDoc('extra u: mentions');
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^comments/ }).click();
  const box = c.page.getByLabel('New comment');
  await box.waitFor(WAIT);
  await box.click();
  await still(c.page, '#nc');
  await c.page.keyboard.type('@Ed');
  await c.page.locator('#sug.open').waitFor(WAIT);
  const at0 = await c.page.locator('#sug').evaluate((e) => e.getBoundingClientRect().toJSON());
  const field = await box.evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(at0.left < field.left + 40, 'at the start of the line it sits at the start of the field');
  await box.fill('');
  await c.page.keyboard.type('A long sentence before the mention @Ed');
  await c.page.locator('#sug.open').waitFor(WAIT);
  const at1 = await c.page.locator('#sug').evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(at1.left > at0.left + 60, `later in the line it sits further right, under the @ (${at0.left} then ${at1.left})`);
  const names = await c.page.locator('#sug [role=option]').allInnerTexts();
  assert.deepEqual(names.map((n) => n.trim()), ['Editor'], 'only people who can open the document are offered');
  await c.page.keyboard.press('Enter');
  assert.match(await box.inputValue(), /@Editor $/);
  // The box follows its text, by a spring.
  const h0 = await box.evaluate((e) => e.getBoundingClientRect().height);
  const heights = await watch(c.page, 'height', '#nc', async () => { for (let i = 0; i < 6; i++) await c.page.keyboard.press('Shift+Enter'); await c.page.keyboard.type('x'); }, 1200, { fromChange: true });
  const h1 = await atRest(c.page, 'height', '#nc');
  assert.ok(h1 > h0 + 50, `the box grew (${h0} to ${h1})`);
  assert.ok(distinct(heights.filter((h) => h > h0 + 2 && h < h1 - 2)) >= 2, 'through places in between');
  for (let i = 0; i < 40; i++) await c.page.keyboard.press('Shift+Enter');
  assert.ok(await atRest(c.page, 'height', '#nc') <= 800 * 0.4 + 1, 'and stops at 40% of the window');
  await noPolicyErrors(c.page);
  await finish(c, 'u-mentions');
});

// ---- v. search dims, then reflows ----
test('v: while a search works the old results dim, then the new ones take their places', async () => {
  const ids = {};
  for (const t of ['Aaa plan', 'Bbb budget', 'Ccc notes', 'Ddd budget']) ids[t] = await newDoc(t, PLAIN);
  const c = await openAs('owner@bench.test', '/', { reducedMotion: 'no-preference' });
  await c.page.route('**/?q=*', async (r) => { await new Promise((ok) => setTimeout(ok, 900)); await r.continue(); });
  await c.page.locator('.tile', { hasText: 'Ddd budget' }).waitFor(WAIT);
  const before = await c.page.locator('.tile', { hasText: 'Ddd budget' }).evaluate((e) => e.getBoundingClientRect().toJSON());
  const search = c.page.getByLabel('Search documents');
  const vt0 = await c.page.evaluate(() => window.__vt);
  const run = watch(c.page, 'opacity', '#results', async () => { await search.fill('budget'); await search.press('Enter'); }, 2600, { fromChange: true });
  await c.page.waitForFunction(() => document.getElementById('results').getAttribute('aria-busy') === 'true', null, WAIT);
  await c.page.waitForFunction(() => Number(getComputedStyle(document.getElementById('results')).opacity) < 0.9, null, { timeout: 1500 }); // the old results are dimmed while it works
  const moving = watch(c.page, 'rect', `a.tile[href="/d/${ids['Ddd budget']}"]`, () => c.page.waitForFunction(() => document.getElementById('results').getAttribute('aria-busy') === 'false', null, WAIT), 1800, { fromChange: true });
  const ops = await run; const slide = (await moving.catch(() => [])).filter(Boolean);
  assert.ok(Math.min(...ops) < 0.8, 'it dims');
  assert.equal(await atRest(c.page, 'opacity', '#results'), 1, 'then comes back');
  const shown = await c.page.locator('.tile b').allInnerTexts();
  assert.ok(shown.includes('Bbb budget') && shown.includes('Ddd budget') && !shown.includes('Aaa plan') && !shown.includes('Ccc notes'), `only the matches stay (${shown})`);
  assert.match(c.page.url(), /\?q=budget/);
  assert.ok(slide.length > 0 && slide.some((r) => r !== slide[0] && r !== slide.at(-1)), `the survivor slides through places in between (${[...new Set(slide)].join(' | ')})`);
  assert.equal(await c.page.evaluate(() => window.__vt), vt0, 'a search starts no view transition, so Motion alone moves the tiles');
  const after = await c.page.locator('.tile', { hasText: 'Ddd budget' }).evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(after.left !== before.left || after.top !== before.top, 'the survivor moved to a new place');
  await search.fill('zzzqqq'); await search.press('Enter');
  await c.page.getByText('Nothing matches.').waitFor(WAIT);
  assert.equal(await c.page.locator('.tile').count(), 0, 'no results says so and shows no tile');
  await noPolicyErrors(c.page);
  await finish(c, 'v-search');
});

// ---- x. typing the title fills Delete ----
test('x: typing the title fills the Delete button and it arms at the whole title; a wrong letter does not arm it', needsClicks, async () => {
  const doc = await newDoc('extra x: delete', PLAIN);
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await c.frame.locator('p').first().waitFor(WAIT);
  await c.page.getByRole('button', { name: /^manage/ }).click();
  const field = c.page.locator('#dt');
  await field.waitFor(WAIT);
  const fill = () => atRest(c.page, 'scaleX', '.delete .fill');
  assert.equal(await fill(), 0);
  const title = 'extra x: delete';
  await field.pressSequentially(title.slice(0, 5));
  const part = await fill();
  assert.ok(Math.abs(part - 5 / title.length) < 0.06, `five letters of ${title.length} fill ${part}`);
  assert.equal(await c.page.locator('.delete.armed').count(), 0);
  await field.fill(title);
  assert.equal(await fill(), 1); assert.equal(await c.page.locator('.delete.armed').count(), 1, 'the whole title arms it');
  await field.fill(`${title}!`);
  assert.ok(await fill() < 1, 'an extra letter takes some of the fill back');
  assert.equal(await c.page.locator('.delete.armed').count(), 0, 'and disarms it');
  await c.page.getByRole('button', { name: 'Delete document' }).click();
  await c.page.locator('#dterr').getByText('type the document title exactly').waitFor(WAIT);
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 200, 'the server still checks, and nothing was deleted');
  await noPolicyErrors(c.page);
  await finish(c, 'x-delete');
});

// ---- z. focus glides ----
test('z: keyboard focus glides from control to control; a mouse press shows no ring', needsClicks, async () => {
  const c = await openAs('owner@bench.test', '/account');
  // The ring is in the server's markup; html.glide says its focus listeners are on.
  await c.page.locator('html.glide').waitFor({ state: 'attached', ...WAIT });
  await c.page.keyboard.press('Tab');
  const first = await atRest(c.page, 'ringOn');
  assert.equal(first.op, '1'); assert.ok(first.dx < 1.5 && first.dy < 1.5, `the ring sits around the focused control (${first.dx}, ${first.dy})`);
  const glide = await watch(c.page, 'ring', null, () => c.page.keyboard.press('Tab'), 800, { fromChange: true });
  // A place is the ring's left and top: WebKit on macOS moves Tab only between form fields, and the first two on Account (first name,
  // last name) sit in one column, so the ring glides straight down.
  const places = glide.filter(Boolean).map((s) => s.split(',').slice(0, 2).join());
  assert.ok(distinct(places) >= 3, `the ring travels through places between two controls (${distinct(places)} positions)`);
  const landed = await atRest(c.page, 'ringOn');
  assert.ok(landed.dx + landed.dy < 3, `and lands on the new one (${landed.dx}, ${landed.dy})`);
  await c.page.mouse.click(5, 300); await c.page.getByRole('button', { name: 'Sign out' }).hover();
  await c.page.locator('.acct button.kbtn').click();
  const palette = c.page.getByRole('dialog', { name: 'Command palette' });
  await palette.waitFor(WAIT);
  // Closed with a press outside it, not Escape: after a key press Chrome counts the focus the palette gives back to its button as keyboard
  // focus, and the ring rightly shows there.
  await c.page.mouse.click(5, 790);
  await palette.waitFor({ state: 'detached', ...WAIT });
  assert.equal((await atRest(c.page, 'ringOn')).op, '0', 'a mouse press leaves no ring');
  await noPolicyErrors(c.page);
  await finish(c, 'z-focus');
});

// Reviewer findings on s and z (settled, no captain decision): a refused resolve says so and offers no Undo; Undo keeps Addressed; the ring follows a control that moves.
test('s: a refused Resolve says it was refused and offers no Undo', needsClicks, async () => {
  const doc = await newDoc('extra s: refused');
  const made = await owner.post(`/api/docs/${doc}/comments`, { body: 'Mine, not yours to close.' });
  assert.equal(made.status, 201);
  const c = await openAs('commenter@bench.test', `/d/${doc}`);
  await loaded(c);
  await c.page.getByRole('button', { name: /^comments/ }).click();
  await c.page.locator('.card', { hasText: 'Mine, not yours to close.' }).getByRole('button', { name: 'Resolve' }).click();
  await c.page.getByRole('region', { name: 'Notices' }).getByText(/resolve refused/i).waitFor(WAIT);
  assert.equal(await c.page.getByRole('button', { name: 'Undo' }).count(), 0, 'nothing was resolved, so nothing to undo');
  assert.equal((await owner.get(`/api/docs/${doc}/comments`)).body.find((t) => t.body === 'Mine, not yours to close.')?.status ?? 'open', 'open');
  await noPolicyErrors(c.page);
});

test('z: the ring follows a focused control that moves afterwards', async () => {
  const c = await openAs('owner@bench.test', '/account');
  await c.page.locator('html.glide').waitFor({ state: 'attached', ...WAIT });
  await c.page.keyboard.press('Tab');
  const on = await atRest(c.page, 'ringOn');
  assert.ok(on.op === '1' && on.dx < 1.5 && on.dy < 1.5, `a Tab shows the ring around the control (${JSON.stringify(on)})`);
  await c.page.evaluate(() => { document.activeElement.style.position = 'relative'; document.activeElement.style.left = '24px'; document.activeElement.style.top = '10px'; });
  const off = await atRest(c.page, 'ringOn');
  assert.ok(off.dx + off.dy < 3, `the ring moved with the control (${off.dx + off.dy} px off)`);
  await noPolicyErrors(c.page);
});

// The reduced-motion journey's ring check failed on Linux: a Tab that landed before the hide started by a click had run left the ring hidden.
test('z: a control that takes keyboard focus while the ring is still hiding gets the ring', async () => {
  const c = await openAs('owner@bench.test', '/account');
  // The ring is in the server's markup; html.glide says its focus listeners are on.
  await c.page.locator('html.glide').waitFor({ state: 'attached', ...WAIT });
  await c.page.keyboard.press('Tab');
  assert.equal((await atRest(c.page, 'ringOn')).op, '1', 'a Tab shows the ring');
  // In one task, as within one frame: the focus leaves with nowhere to go (the ring starts hiding), then the next control takes it after a key press.
  await c.page.evaluate(() => {
    const all = [...document.querySelectorAll('a[href], button, input, select, textarea')].filter((e) => e.getClientRects().length), a = document.activeElement;
    a.blur(); all[all.indexOf(a) + 1].focus();
  });
  const onIt = await atRest(c.page, 'ringOn');
  assert.ok(onIt.keyboard, 'the browser counts the new focus as keyboard focus');
  assert.ok(onIt.op === '1' && onIt.dx < 1.5 && onIt.dy < 1.5, `the ring shows around the newly focused control (${JSON.stringify(onIt)})`);
  await noPolicyErrors(c.page);
  await c.context.close();
});

test('r: a refused clipboard does not claim Copied', needsClicks, async () => {
  const doc = await newDoc('extra r: refused');
  assert.equal((await owner.post(`/api/docs/${doc}/access`, { link: true })).status, 200);
  const c = await openAs('owner@bench.test', `/d/${doc}`);
  await c.page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')) }, configurable: true }); });
  await c.page.reload();
  await loaded(c);
  await c.page.getByRole('button', { name: /^manage/ }).click();
  await c.page.locator('button', { hasText: /^Copy link$/ }).click();
  // A refused copy selects the link to copy by hand, and only then does the press settle; a Copied would be drawn by the second frame after.
  await c.page.waitForFunction(() => document.activeElement?.id === 'lk', null, WAIT);
  await c.page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  assert.equal(await c.page.locator('button .ans', { hasText: 'Copied' }).count(), 0, 'the label never says Copied');
  assert.equal(await c.page.locator('button .ans svg.check').count(), 0);
});

// ---- reduced motion ----
test('reduced motion: the glow shows without fading, the Undo bar is a countdown in words, numbers, the pill, the menu and the ring are cuts', needsClicks, async () => {
  const doc = await newDoc('extra reduced', REVIEW);
  const c = await openAs('owner@bench.test', `/d/${doc}`, { reducedMotion: 'reduce', glow: true });
  await loaded(c);
  await c.page.locator('.live').waitFor(WAIT);
  const block = await revise(doc, 'A change under reduced motion.');
  const seen = await glowOver(c.page, block);
  const lit = seen.filter((s) => s.fresh);
  assert.ok(lit.length >= 10, 'the glow shows');
  assert.deepEqual([...new Set(lit.map((s) => s.name))], ['herc-still'], 'with the animation that holds still');
  assert.equal(new Set(lit.slice(0, -1).map((s) => s.shadow)).size, 1, 'at one strength, with no fading in or out (the last reading is the cut to nothing)');
  const dur = lit.at(-1).at - lit[0].at;
  assert.ok(dur > 2000 && dur < 3600, `for about 2.5 s (${dur} ms)`);
  // The pill and a count cut.
  await c.page.evaluate(keepPill);
  const rolling = c.page.evaluate(sampler, { name: 'rolling', arg: '.tabs button:nth-of-type(2) .cnt', span: 1500, fromChange: true, wait: WAIT.timeout });
  const pill = await watch(c.page, 'width', '.live', () => editor.post(`/api/docs/${doc}/comments`, { body: 'Under reduced motion.' }), 1500, { fromChange: true });
  const wide = Math.max(...pill), narrow = pill.find((w) => w !== null);
  assert.ok(wide > narrow + 20, 'the pill grew to say what came');
  assert.deepEqual(pill.filter((w) => w !== null && w > narrow + 1 && w < wide - 1), [], 'and nothing between the two widths was ever drawn');
  await waitSaid(c.page, '.tabs button:nth-of-type(2) .cnt', '1', 12000);
  assert.ok(distinct(await rolling) <= 2, 'the count goes from one number to the next with no digit in between');
  // Undo is a countdown in words.
  await c.page.getByRole('button', { name: /^manage/ }).click();
  await c.page.locator('.card', { hasText: 'viewer@bench.test' }).getByRole('button', { name: 'Remove' }).click();
  const notice = c.page.getByRole('region', { name: 'Notices' }).getByRole('status').filter({ hasText: 'removed from this document' });
  await notice.waitFor(WAIT);
  assert.equal(await c.page.locator('.notice .drain').count(), 0, 'there is no bar');
  await notice.getByText(/^[45] s left$/).waitFor(WAIT);
  await notice.getByText(/^[123] s left$/).waitFor({ timeout: 5000 });
  // The menu is a cut.
  const rects = await watch(c.page, 'rect', '.thmmenu', () => c.page.locator('button.thm').first().click(), 700, { fromChange: true });
  assert.ok(distinct(rects.filter(Boolean).map((r) => r.split(',')[2])) <= 1, `the menu is there at its size at once (${[...new Set(rects.filter(Boolean))].slice(0,6).join(' | ')})`);
  await c.page.keyboard.press('Escape');
  // The ring is on the focused control at once.
  await c.page.locator('body').click({ position: { x: 5, y: 5 } });
  await c.page.keyboard.press('Tab');
  await atRest(c.page, 'ringOn');
  const jump = await watch(c.page, 'ring', null, () => c.page.keyboard.press('Tab'), 400, { fromChange: true });
  assert.ok(distinct(jump) <= 2, `the ring goes to the next control with no place in between (${[...new Set(jump)].join(' | ')})`);
  const onIt = await atRest(c.page, 'ringOn');
  assert.ok(onIt.op === '1' && onIt.dx < 1.5 && onIt.dy < 1.5, `and sits on it (${JSON.stringify(onIt)})`);
  assert.equal(await c.page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length), 0, 'nothing keeps moving');
  // By now, or within 6 s of the poll, the pill says Live again by itself.
  await waitSaid(c.page, '.live', 'Live', 12000);
  // The log is read two animation frames later: the ResizeObserver reports a change only after the next frame's layout, which follows that frame's callbacks.
  const kept = await c.page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(window.__pill)))));
  assert.deepEqual(changes(kept.said), ['Live', 'Editor commented', 'Live'], 'the pill said Live, what came, then Live, never two of them at once');
  const widths = changes(kept.widths);
  assert.deepEqual(widths, [widths[0], Math.max(...widths), widths[0]], `and was laid out at its two widths only (${widths.join(', ')})`);
  await noPolicyErrors(c.page);
  await finish(c, 'reduced-extra');
});
