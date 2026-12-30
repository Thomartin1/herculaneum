// A fresh WebKit on GitHub's Linux runner stalls the first time it draws a sealed frame swap, a changed block's glow and a focus-mode move:
// for up to a second it draws a frame every 130 to 560 ms, so a journey that reads such a move frame by frame sees it already over.
// Measured on the runner on 30 Dec 2026 (14 rounds alone, 14 beside the other WebKit files): every stall that broke a reading came in the
// first round, and each later round of the same moves in the same browser drew a frame every 16 to 100 ms. Each file whose journeys read
// these moves calls warmUp once, after launching WebKit, so the journeys read moves in a browser that has drawn each of them before.
// Presses are DOM clicks, not mouse events, so a Mac whose display sleeps (browser/webkit-clicks.js) runs it too.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEW = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'review.html'), 'utf8');
const WAIT = { timeout: 10000 };

/** In `browser`, as `owner` on `scratch`: one swap to an older revision and back, one glow, and focus mode on and off, in a throwaway context. */
export async function warmUp(browser, scratch, owner) {
  const made = await owner.post('/api/docs', { title: 'warm-up', html: REVIEW });
  const doc = made.body.id;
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
    await page.evaluate((b) => document.getElementById('frame').contentWindow.postMessage({ herc: 1, fresh: [b] }, '*'), block);
    await frame.locator(`[data-b="${block}"].herc-fresh`).waitFor({ state: 'attached', ...WAIT });
    await frame.locator(`[data-b="${block}"].herc-fresh`).waitFor({ state: 'detached', ...WAIT });
    const narrow = await page.evaluate(() => document.querySelector('.stage').getBoundingClientRect().width);
    await press(page.locator('#focusbtn'));
    await page.waitForFunction((w) => document.querySelector('.stage').getBoundingClientRect().width > w + 250, narrow, WAIT);
    await press(page.locator('#focusbtn'));
    await page.waitForFunction((w) => Math.abs(document.querySelector('.stage').getBoundingClientRect().width - w) < 1.5, narrow, WAIT);
  } finally { await context.close(); }
}
