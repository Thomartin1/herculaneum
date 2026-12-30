// WebKit on Linux draws through Mesa, which compiles each shader the first time a page needs it and keeps the result in
// ~/.cache/mesa_shader_cache. A new GitHub runner starts with that folder empty, so there the first sealed frame swap, changed block's
// glow, focus-mode move and Live pill WebKit draws stall while Mesa compiles: for up to a second it draws a frame every 130 to 560 ms,
// and a journey that reads such a move frame by frame finds it already over (motions b and i, extra o and p). Measured on the runner on
// 30 Dec 2026 with a new WebKit and server each round: with the folder kept, only the first of eight rounds stalled; cleared before each
// round, all eight stalled and four failed motion b; cleared before each of eight rounds of the WebKit files as CI runs them, two rounds
// failed without warmUp (b, p) and none with it. Each file whose journeys read these moves calls warmUp once after launching WebKit, so
// they read moves Mesa has compiled before. Caching the folder between CI runs instead would leave the first run after each WebKit or
// runner image update cold. Presses are DOM clicks, not mouse events, so a Mac whose display sleeps (browser/webkit-clicks.js) runs it too.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEW = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'review.html'), 'utf8');
const WAIT = { timeout: 10000 };

/**
 * In `browser`, as `owner` on `scratch`, in a throwaway context: one swap to an older revision and back, one glow, focus mode on and off,
 * and the Live pill saying what the poll brought.
 */
export async function warmUp(browser, scratch, owner) {
  const made = await owner.post('/api/docs', { title: 'warm-up', html: REVIEW });
  const doc = made.body.id;
  await owner.post(`/api/docs/${doc}/members`, { user: 'editor@bench.test', role: 'editor' });
  const block = (await owner.get(`/api/docs/${doc}`)).body.html.match(/<(?!style|script)[a-z0-9]+\b[^>]*data-b="(b\d+)"/)[1];
  const p = await owner.post(`/api/docs/${doc}/proposals`, { intent: 'Warm up', ops: [{ op: 'replace', block, html: 'Warmed up.' }] });
  await owner.post(`/api/proposals/${p.body.proposal.id}/accept`, { seenVersion: p.body.proposal.version });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
  await context.addCookies(owner.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  try {
    const page = await context.newPage();
    await page.goto(`${scratch.base}/d/${doc}`);
    await page.frameLocator('#frame').locator('[data-b]:not(style):not(script)').first().waitFor(WAIT);
    const press = (locator) => locator.evaluate((e) => e.click());
    const frame = page.frameLocator('#frame'), changed = frame.getByText('Warmed up.');
    const oneFrame = () => page.waitForFunction(() => document.querySelectorAll('iframe[data-frame]').length === 1, null, WAIT);
    await changed.waitFor(WAIT);
    await press(page.getByRole('button', { name: /^history/ }));
    await press(page.locator('#rv-1').getByRole('button', { name: 'View' }));
    await changed.waitFor({ state: 'detached', ...WAIT });
    await oneFrame();
    await press(page.getByRole('button', { name: 'Back to current' }));
    await changed.waitFor(WAIT);
    await oneFrame();
    // Viewing a revision reads the side panel again, which takes in a comment made before it as no news; from here a comment is news to the
    // next poll (every 4 s), and the pill then speaks for 6 s: its wait starts here and runs beside the moves below.
    const spoke = page.locator('.live').getByRole('button', { name: /commented/ }).waitFor({ timeout: 15000 });
    spoke.catch(() => {}); // when a move below fails first, closing the context ends this wait too: that is not a second failure to raise
    await (await scratch.signIn('editor@bench.test')).post(`/api/docs/${doc}/comments`, { body: 'Warm-up note.' });
    await page.evaluate((b) => document.getElementById('frame').contentWindow.postMessage({ herc: 1, fresh: [b] }, '*'), block);
    await frame.locator(`[data-b="${block}"].herc-fresh`).waitFor({ state: 'attached', ...WAIT });
    await frame.locator(`[data-b="${block}"].herc-fresh`).waitFor({ state: 'detached', ...WAIT });
    const narrow = await page.evaluate(() => document.querySelector('.stage').getBoundingClientRect().width);
    await press(page.locator('#focusbtn'));
    await page.waitForFunction((w) => document.querySelector('.stage').getBoundingClientRect().width > w + 250, narrow, WAIT);
    await press(page.locator('#focusbtn'));
    await page.waitForFunction((w) => Math.abs(document.querySelector('.stage').getBoundingClientRect().width - w) < 1.5, narrow, WAIT);
    await spoke;
  } finally { await context.close(); }
}
