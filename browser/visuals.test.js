// Varro's drawn figures in a real browser (plan tier 1, "a chart is proposed"): the figure the server drew shows in the sealed frame, its data table is
// one click away, the pause control stops the loop, and a reader who asked for reduced motion sees the final state at rest. HERC_SHOTS=<folder> saves pictures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { firefox, webkit } from 'playwright-core';
import { launchChrome } from './launch.js';
import { needsClicks } from './webkit-clicks.js';
import { startScratch } from '../scripts/try.js';
import { figureOf, REVENUE, CHANGE_FLOW } from '../test/helpers-visuals.js';

const WAIT = { timeout: 10000 };
const SHOTS = process.env.HERC_SHOTS;
const NOTE = '<h1>Quarterly report</h1><p>Revenue grew by twelve percent in the third quarter.</p><p>Costs stayed flat across all teams.</p>';
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
let scratch, browser, owner;

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await LAUNCH[ENGINE]();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); await scratch?.stop(); });

const STEPS = [{ caption: 'Someone drafts it.', targets: ['draft'] }, { caption: 'A reviewer reads it.', targets: ['review'] }, { caption: 'It merges.', targets: ['merge'] }];

async function proposed(html, after = 'Costs', note = NOTE) {
  const made = await owner.post('/api/docs', { title: 'visuals', html: note });
  const doc = made.body.id;
  const block = new RegExp(`data-b="(b\\d+)"[^>]*>${after}`).exec((await owner.get(`/api/docs/${doc}`)).body.html)[1];
  const p = await owner.post(`/api/docs/${doc}/proposals`, { unit: 'The report', intent: 'Draw it', ops: [{ op: 'insert', after: block, html }] });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return doc;
}
async function open(doc, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const me = await scratch.signIn('owner@bench.test');
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${doc}`);
  await page.getByRole('button', { name: /^proposals/ }).click();
  const card = page.locator('.card', { hasText: 'Draw it' });
  await card.waitFor({ timeout: 15000 });
  return { page, card, frame: page.frameLocator('#frame'), context };
}
const until = async (read, want) => { const end = Date.now() + 5000; let v; while (Date.now() < end) { v = await read(); if (want.test(v)) return v; await new Promise((r) => setTimeout(r, 100)); } assert.match(v, want); };
// A click lands where the control is when it is sent: the viewer slides a preview in, so a click waits until the page's finite animations have ended.
const still = (page) => until(() => page.evaluate(() => String(document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity).length)), /^0$/);
// The viewer fades a preview in; a picture waits for it to end.
const shot = async (page, name) => SHOTS && (await page.waitForTimeout(1500), page.screenshot({ path: path.join(SHOTS, `${ENGINE}-${name}.png`) }));

test('a drawn bar chart is named on the Changes line, previews in the frame with its data table closed, and stays after accepting', needsClicks, async () => {
  const doc = await proposed(await figureOf(REVENUE));
  const { page, card, frame, context } = await open(doc);
  await card.getByText('a bar chart', { exact: false }).waitFor(WAIT);
  assert.doesNotMatch(await card.innerText(), /page styles|page colours/);
  await card.getByRole('button', { name: 'Preview' }).click();
  await frame.locator('figure[data-herc-visual="v1"] svg').waitFor(WAIT);
  assert.equal(await frame.locator('figure[data-herc-visual="v1"] details[open]').count(), 0);
  assert.ok((await frame.locator('figure[data-herc-visual="v1"] svg').boundingBox()).width > 300, 'the chart is drawn at a readable width');
  await shot(page, 'chart-preview');
  await card.getByRole('button', { name: /^Accept/ }).click();
  await page.getByText('not applied').waitFor({ state: 'detached', ...WAIT });
  assert.match((await owner.get(`/api/docs/${doc}`)).body.html, /data-herc-visual="v1"/);
  await frame.locator('figure[data-herc-visual="v1"] svg').waitFor(WAIT);
  await frame.locator('figure[data-herc-visual="v1"]:not(.herc-fresh)').waitFor(WAIT); // the new revision's glow ends before a reader's click
  await frame.locator('figure[data-herc-visual="v1"] summary').click();
  await frame.locator('figure[data-herc-visual="v1"] table').waitFor(WAIT);
  assert.deepEqual(await frame.locator('figure[data-herc-visual="v1"] tbody tr').allInnerTexts(), ['Q1\t10 M€', 'Q2\t14 M€', 'Q3\t20 M€']);
  await shot(page, 'chart-accepted-table-open');
  await context.close();
});

test('an animated diagram loops with a pause control that stops it, and shows its final state at rest under reduced motion', needsClicks, async () => {
  const html = await figureOf({ ...CHANGE_FLOW, steps: STEPS });
  const doc = await proposed(html);
  const running = (frame) => frame.locator('figure[data-herc-visual="v1"] .hv-s1').first().evaluate((el) => getComputedStyle(el).animationPlayState + '|' + getComputedStyle(el).animationName);
  {
    const { page, card, frame, context } = await open(doc, { reducedMotion: 'no-preference' });
    await card.getByRole('button', { name: 'Preview' }).click();
    await frame.locator('figure[data-herc-visual="v1"] svg').waitFor(WAIT);
    const label = frame.locator('figure[data-herc-visual="v1"] label.hv-pause');
    assert.ok(await label.isVisible(), 'the pause control is visible');
    const [state, name] = (await running(frame)).split('|');
    assert.equal(state, 'running');
    assert.match(name, /^hv-v1-/);
    await shot(page, 'flow-playing');
    await frame.locator('figure[data-herc-visual="v1"]:not(.herc-fresh)').waitFor(WAIT);
    await still(page);
    await label.click();
    await until(() => running(frame), /^paused\|/);
    await shot(page, 'flow-paused');
    await label.click();
    await until(() => running(frame), /^running\|/);
    await context.close();
  }
  // The browser's reduced-motion emulation does not reach the sealed frame (another origin), so the reduced case is read on a page of its own with the same figure.
  const context = await browser.newContext({ viewport: { width: 760, height: 640 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><body style="margin:16px;font:16px Arial">${html}</body>`);
  const state = await page.locator('.hv-s1').first().evaluate((el) => ({ name: getComputedStyle(el).animationName, opacity: getComputedStyle(el).opacity }));
  assert.deepEqual(state, { name: 'none', opacity: '1' }, 'no animation runs and the final state shows');
  assert.ok(await page.locator('label.hv-pause').isVisible());
  await shot(page, 'flow-reduced-motion');
  await context.close();
});

test('a figure whose own rules try to paint over the next paragraph is held in its box by the containment the server writes', needsClicks, async () => {
  const S = 'figure[data-herc-visual="v1"]';
  const html = (await figureOf(REVENUE)).replace('<style>', `<style>${S}{height:0}${S} svg{background:#fff;opacity:.99}`);
  const doc = await proposed(html, 'Revenue');
  const { card, frame, context } = await open(doc);
  await card.getByRole('button', { name: 'Preview' }).click();
  await frame.locator('figure[data-herc-visual="v1"] svg').waitFor(WAIT);
  const topmost = () => frame.locator('p', { hasText: 'Costs stayed' }).evaluate((el) => { const r = el.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t === el || el.contains(t); });
  assert.equal(await topmost(), true, 'the paragraph after the figure is what a reader reaches');
  // The same figure without its containment covers the paragraph: the assertion above can fail.
  await frame.locator('figure[data-herc-visual="v1"]').evaluate((el) => el.removeAttribute('style'));
  assert.equal(await topmost(), false);
  await context.close();
});

// The keyboard focus ring of the data toggle and of the pause control lies inside the figure, whose paint containment would cut it off; with HERC_SHOTS the
// same run saves pictures for the look approval on a light and a dark page.
const DARK = `<style>body{background:#161616;color:#eeeeee}</style>${NOTE}`;
test('on a light and a dark page the keyboard focus ring of the data toggle and of the pause control lies inside the figure', needsClicks, async () => {
  for (const [scheme, note] of [['light', NOTE], ['dark', DARK]]) {
    for (const [name, wire] of [['chart', REVENUE], ['flow', { ...CHANGE_FLOW, steps: STEPS }]]) {
      const doc = await proposed(await figureOf(wire, { page: note }), 'Costs', note);
      const { page, card, frame, context } = await open(doc, { reducedMotion: 'no-preference' });
      await card.getByRole('button', { name: /^Accept/ }).click();
      await page.getByText('not applied').waitFor({ state: 'detached', ...WAIT });
      await frame.locator('figure[data-herc-visual="v1"] svg').waitFor(WAIT);
      await frame.locator('figure[data-herc-visual="v1"]:not(.herc-fresh)').waitFor(WAIT);
      await still(page);
      await page.keyboard.press('Shift');
      const focused = frame.locator(name === 'chart' ? 'figure[data-herc-visual="v1"] summary' : 'figure[data-herc-visual="v1"] .hv-pausebox').first();
      await focused.focus();
      const ring = await focused.evaluate((el, chart) => {
        const box = chart ? el : el.nextElementSibling;
        const figure = el.closest('figure').getBoundingClientRect();
        const r = box.getBoundingClientRect(), c = getComputedStyle(box);
        const grow = parseFloat(c.outlineWidth) + parseFloat(c.outlineOffset);
        return { visible: el.matches(':focus-visible'), drawn: c.outlineStyle !== 'none', grow, left: r.left - grow - figure.left, top: r.top - grow - figure.top, right: figure.right - (r.right + grow), bottom: figure.bottom - (r.bottom + grow) };
      }, name === 'chart');
      const where = `${scheme} ${name}: ${JSON.stringify(ring)}`;
      assert.ok(ring.visible && ring.drawn, `the focused control shows a ring (${where})`);
      for (const side of ['left', 'top', 'right', 'bottom']) assert.ok(ring[side] >= -0.5, `the ring stays inside the figure on the ${side} (${where})`);
      await shot(page, `${name}-${scheme}-focus`);
      await context.close();
    }
  }
});
