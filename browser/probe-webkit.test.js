// Temporary probe: repeats motion b, motion i and extra o with every frame and every write timed, and prints what it saw. It never fails on a reading.
// HERC_PROBE_ROUNDS sets the number of rounds (default 3).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { startScratch } from '../scripts/try.js';
import { warmUp } from './warm-up.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW = fs.readFileSync(path.join(ROOT, 'examples', 'review.html'), 'utf8');
const WAIT = { timeout: 10000 };
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
const ROUNDS = Number(process.env.HERC_PROBE_ROUNDS || 3);
const LABEL = process.env.HERC_PROBE_LABEL || 'probe';
const FRESH = !!process.env.HERC_PROBE_FRESH, WARM = !!process.env.HERC_PROBE_WARM;
let scratch, browser, owner, editor;

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  editor = await scratch.signIn('editor@bench.test', 'Editor');
  browser = await LAUNCH[ENGINE]();
  if (WARM && !FRESH) { const t = Date.now(); await warmUp(browser, scratch, owner); say({ probe: 'warm', ms: Date.now() - t }); }
});
after(async () => { await browser?.close(); await scratch?.stop(); });

async function newDoc(title, html = REVIEW) {
  const made = await owner.post('/api/docs', { title, html });
  assert.equal(made.status, 201);
  for (const p of scratch.people.filter((x) => x.role !== 'owner')) await owner.post(`/api/docs/${made.body.id}/members`, { user: p.email, role: p.role });
  return made.body.id;
}
const firstBlockId = async (doc) => (await owner.get(`/api/docs/${doc}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
async function revise(doc, text, by = owner) {
  const block = await firstBlockId(doc);
  const made = await by.post(`/api/docs/${doc}/proposals`, { intent: `Say ${text}`, ops: [{ op: 'replace', block, html: text }] });
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);
  return block;
}

// Every frame of every document records its animation frames, and the page records writes to the frames' id and style and to .split's style;
// a document frame records when a block takes or drops herc-fresh and its animation events. Times are epoch ms (timeOrigin + now), so frames compare.
const PROBE = () => {
  const T = () => performance.timeOrigin + performance.now();
  const P = (window.__probe = { raf: [], log: [] });
  const tick = () => { if (P.raf.length < 40000) P.raf.push(T()); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const top = window === window.top;
  const watchDoc = () => {
    new MutationObserver((ms) => {
      const t = T();
      for (const m of ms) {
        const e = m.target;
        if (top && e.tagName === 'IFRAME' && m.attributeName === 'id') P.log.push({ t, k: 'id', key: e.getAttribute('src'), v: e.id });
        else if (top && e.tagName === 'IFRAME' && m.attributeName === 'style') P.log.push({ t, k: 'fstyle', key: e.getAttribute('src'), v: e.getAttribute('style') });
        else if (top && e.classList?.contains('split') && m.attributeName === 'style') P.log.push({ t, k: 'split', v: e.style.getPropertyValue('--aside-w') });
        else if (!top && m.attributeName === 'class' && e.hasAttribute?.('data-b')) P.log.push({ t, k: 'class', v: e.classList.contains('herc-fresh') });
        else if (top && m.type === 'childList') for (const n of m.addedNodes) if (n.tagName === 'IFRAME') P.log.push({ t, k: 'added', key: n.getAttribute('src') });
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['id', 'style', 'class'], childList: true });
    if (!top) {
      addEventListener('animationstart', (e) => P.log.push({ t: T(), k: 'astart', v: e.animationName }), true);
      addEventListener('animationend', (e) => P.log.push({ t: T(), k: 'aend', v: e.animationName }), true);
      addEventListener('message', (e) => { if (e.data && e.data.fresh) P.log.push({ t: T(), k: 'msg', v: e.data.fresh.length }); }, true);
    }
    if (top) addEventListener('load', (e) => { if (e.target.tagName === 'IFRAME') P.log.push({ t: T(), k: 'load', key: e.target.getAttribute('src') }); }, true);
  };
  if (document.documentElement) watchDoc(); else document.addEventListener('readystatechange', watchDoc, { once: true });
};

async function openAs(email, url) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
  const me = await scratch.signIn(email);
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.addInitScript(PROBE);
  await page.goto(`${scratch.base}${url}`);
  return { page, frame: page.frameLocator('#frame'), context };
}
const loaded = async (c) => { await c.frame.locator('[data-b]:not(style):not(script)').first().waitFor(WAIT); await c.page.getByRole('button', { name: /^proposals/ }).waitFor(WAIT); };

// The journeys' sampler, with each reading's time.
const sampler = ({ name, arg, span, fromChange = false, wait = 0 }) => new Promise((done) => {
  const T = () => performance.timeOrigin + performance.now();
  const q = (sel) => document.querySelector(sel);
  const R = {
    width: (sel) => { const e = q(sel); return e ? Math.round(e.getBoundingClientRect().width * 10) / 10 : null; },
    frames: () => [...document.querySelectorAll('iframe[data-frame]')].map((f) => ({ left: Math.round(f.getBoundingClientRect().left), id: f.id, op: Number(getComputedStyle(f).opacity).toFixed(2) })),
  };
  const out = [], times = [], t0 = performance.now(); let from = fromChange ? null : t0;
  (function tick() {
    const now = performance.now(); out.push(R[name](arg)); times.push(T());
    if (from === null && JSON.stringify(out.at(-1)) !== JSON.stringify(out[0])) from = now;
    if (from === null ? now - t0 < wait : now - from < span) requestAnimationFrame(tick); else done({ out, times });
  })();
});
const watch = async (page, name, arg, act, span, opts = {}) => { const run = page.evaluate(sampler, { name, arg, span, wait: WAIT.timeout, ...opts }); await act(); return run; };
const gaps = (ts, from, to) => { const xs = ts.filter((t) => t >= from && t <= to); const g = xs.slice(1).map((t, i) => t - xs[i]); return { frames: xs.length, maxGap: g.length ? Math.round(Math.max(...g)) : null }; };
const r0 = (x) => Math.round(x);
const say = (o) => console.log(`PROBE ${JSON.stringify({ label: LABEL, engine: ENGINE, ...o })}`);

for (let round = 1; round <= ROUNDS; round++) {
  test(`probe b round ${round}`, async () => {
    if (FRESH && round > 1) { await browser.close(); browser = await LAUNCH[ENGINE](); }
    if (FRESH && WARM) { const t = Date.now(); await warmUp(browser, scratch, owner); say({ probe: 'warm', round, ms: Date.now() - t }); }
    const doc = await newDoc(`probe b ${round}`); await revise(doc, 'Second revision text.'); await revise(doc, 'Third revision text.');
    const c = await openAs('owner@bench.test', `/d/${doc}`);
    await loaded(c);
    await c.page.getByRole('button', { name: /^history/ }).click();
    for (const [dir, act] of [['older', () => c.page.locator('#rv-1').getByRole('button', { name: 'View' }).click()], ['newer', () => c.page.getByRole('button', { name: 'Back to current' }).click()]]) {
      const tClick = Date.now();
      const s = await watch(c.page, 'frames', null, act, 4000, { fromChange: true });
      await c.page.waitForFunction(() => document.querySelectorAll('iframe[data-frame]').length === 1, null, WAIT).catch(() => {});
      const P = await c.page.evaluate(() => ({ raf: window.__probe.raf, log: window.__probe.log }));
      const rest = s.out[0][0]?.left;
      const two = s.out.map((fs, i) => ({ fs, t: s.times[i] })).filter((x) => x.fs.length === 2);
      const coming = two.map((x) => ({ d: (x.fs.find((f) => f.id === 'frame')?.left ?? NaN) - rest, t: x.t }));
      const idMove = P.log.filter((l) => l.k === 'id' && l.v === 'frame' && l.t >= s.times[0]).at(0)?.t;
      const loadT = P.log.filter((l) => l.k === 'load' && l.t >= s.times[0]).at(0)?.t;
      const writes = P.log.filter((l) => l.k === 'fstyle' && idMove && l.t >= idMove - 5 && l.t <= idMove + 1500);
      const old = dir === 'older' ? coming.some((x) => x.d < -2) : coming.some((x) => x.d > 2);
      say({ probe: 'b', round, dir, pass: two.length >= 2 && old, twoReadings: two.length, coming: coming.map((x) => [r0(x.d), idMove ? r0(x.t - idMove) : null]),
        loadToIdMove: loadT && idMove ? r0(idMove - loadT) : null, clickToIdMove: idMove ? r0(idMove - tClick) : null,
        firstWrites: writes.slice(0, 4).map((w) => [r0(w.t - idMove), (w.v || '').replace(/\s+/g, ' ').slice(0, 80)]),
        afterIdMove: idMove ? gaps(P.raf, idMove, idMove + 600) : null, sampled: s.out.length });
      await c.page.evaluate(() => { window.__probe.log.length = 0; });
    }
    await c.context.close();
  });

  test(`probe i round ${round}`, async () => {
    const doc = await newDoc(`probe i ${round}`);
    const c = await openAs('owner@bench.test', `/d/${doc}`);
    await loaded(c);
    const s = await watch(c.page, 'width', '.stage', () => c.page.locator('#focusbtn').click(), 900, { fromChange: true });
    const P = await c.page.evaluate(() => ({ raf: window.__probe.raf, log: window.__probe.log }));
    const distinct = new Set(s.out.map((x) => JSON.stringify(x))).size;
    const firstChange = s.times[s.out.findIndex((x) => x !== s.out[0])];
    const writes = P.log.filter((l) => l.k === 'split' && l.t >= s.times[0]);
    say({ probe: 'i', round, pass: distinct >= 4, distinct, sampled: s.out.length, widths: s.out.map((w, k) => [w, r0(s.times[k] - s.times[0])]).filter((x, k, a) => k === 0 || x[0] !== a[k - 1][0]).slice(0, 30),
      writes: writes.slice(0, 30).map((w) => [r0(w.t - s.times[0]), w.v]), duringMove: firstChange ? gaps(P.raf, firstChange - 50, firstChange + 900) : null });
    await c.context.close();
  });

  test(`probe o round ${round}`, async () => {
    const doc = await newDoc(`probe o ${round}`);
    const c = await openAs('owner@bench.test', `/d/${doc}`);
    await loaded(c);
    const block = await revise(doc, 'A paragraph that changed while you read.', editor);
    const out = []; const end = Date.now() + 15000;
    while (Date.now() < end && !(out.some((r) => r.fresh) && out.at(-1).fresh === false)) {
      const asked = Date.now();
      try {
        const f = await (await c.page.locator('#frame').elementHandle()).contentFrame();
        const r = f && await f.evaluate((b) => { const e = document.querySelector(`[data-b="${b}"]`); return e ? { fresh: e.classList.contains('herc-fresh'), shadow: getComputedStyle(e).boxShadow, inFrame: performance.timeOrigin + performance.now() } : null; }, block);
        if (r) out.push({ ...r, at: Date.now(), asked });
      } catch { /* a frame being replaced */ }
      await new Promise((ok) => setTimeout(ok, 50));
    }
    const lit = out.filter((s) => s.fresh);
    const dur = lit.length ? lit.at(-1).at - lit[0].at : null;
    const f = await (await c.page.locator('#frame').elementHandle()).contentFrame();
    const F = await f.evaluate(() => ({ raf: window.__probe?.raf || [], log: window.__probe?.log || [] }));
    const add = F.log.find((l) => l.k === 'class' && l.v)?.t, drop = F.log.find((l) => l.k === 'class' && !l.v && add && l.t > add)?.t;
    const as = F.log.find((l) => l.k === 'astart')?.t, ae = F.log.find((l) => l.k === 'aend')?.t;
    const spread = (sh) => { const px = (sh || '').match(/(-?[\d.]+)px/g) || []; return px.length >= 4 ? Number(px[3].replace('px', '')) : 0; };
    const shown = out.filter((s) => s.fresh && spread(s.shadow) > 0);
    say({ probe: 'o', round, pass: dur !== null && dur > 2000 && dur < 3600, testDur: dur, readings: out.length, lit: lit.length,
      classSpan: add && drop ? r0(drop - add) : null, animSpan: as && ae ? r0(ae - as) : null, addToAnimStart: add && as ? r0(as - add) : null,
      inFrameLitSpan: lit.length ? r0(lit.at(-1).inFrame - lit[0].inFrame) : null, inFrameShownSpan: shown.length ? r0(shown.at(-1).inFrame - shown[0].inFrame) : null,
      maxPollLatency: out.length ? Math.max(...out.map((s) => s.at - s.asked)) : null, lastLitLatency: lit.length ? lit.at(-1).at - lit.at(-1).asked : null,
      frameRafNearAdd: add ? gaps(F.raf, add, add + 3000) : null });
    await c.context.close();
  });
}
