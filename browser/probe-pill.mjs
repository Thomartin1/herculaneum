// Temporary: reads the Live pill under reduced motion on the runner. Removed before the pull request.
import fs from 'node:fs';
import { launchChrome } from './launch.js';
import { webkit, firefox } from 'playwright-core';
import { startScratch } from '../scripts/try.js';
const REVIEW = fs.readFileSync('examples/review.html', 'utf8');
const ENGINE = process.env.HERC_BROWSER || 'chrome', ROUNDS = Number(process.env.ROUNDS || 10);
const scratch = await startScratch();
const owner = await scratch.signIn('owner@bench.test', 'Owner'), editor = await scratch.signIn('editor@bench.test', 'Editor');
const browser = ENGINE === 'chrome' ? await launchChrome({ args: ['--force-prefers-reduced-motion'] }) : ENGINE === 'webkit' ? await webkit.launch() : await firefox.launch();
const INSTR = () => {
  const L = document.querySelector('.live'); const n = () => document.querySelectorAll('.live .livetext').length;
  const w = () => Math.round(L.getBoundingClientRect().width * 10) / 10;
  window.__P = { raf: [], post: [], mut: [], ro: [] };
  new ResizeObserver((es) => { for (const e of es) window.__P.ro.push([Math.round(performance.now()), n(), Math.round(e.borderBoxSize[0].inlineSize * 10) / 10, Math.round(L.getBoundingClientRect().width * 10) / 10]); }).observe(L);
  new MutationObserver(() => window.__P.mut.push([Math.round(performance.now()), n(), w()])).observe(L, { childList: true, subtree: true });
  (function tick(t) { window.__P.raf.push([Math.round(performance.now()), n(), w()]); setTimeout(() => window.__P.post.push([Math.round(performance.now()), n(), w()]), 0); requestAnimationFrame(tick); })();
};
let fails = 0;
for (let r = 1; r <= ROUNDS; r++) {
  const made = await owner.post('/api/docs', { title: `pill ${r}`, html: REVIEW }); const doc = made.body.id;
  await owner.post(`/api/docs/${doc}/members`, { user: 'editor@bench.test', role: 'editor' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await context.addCookies(owner.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${doc}`);
  await page.frameLocator('#frame').locator('[data-b]:not(style):not(script)').first().waitFor();
  await page.getByRole('button', { name: /^proposals/ }).waitFor();
  await page.locator('.live').waitFor();
  await new Promise((ok) => setTimeout(ok, 500));
  await page.evaluate(INSTR);
  await editor.post(`/api/docs/${doc}/comments`, { body: 'Under reduced motion.' });
  await page.locator('.live').getByRole('button', { name: /commented/ }).waitFor({ timeout: 12000 });
  await new Promise((ok) => setTimeout(ok, 400));
  const P = await page.evaluate(() => window.__P);
  const twoRaf = P.raf.filter((x) => x[1] === 2), twoPost = P.post.filter((x) => x[1] === 2);
  const widths = [...new Set(P.raf.map((x) => x[2]))];
  const narrow = P.raf[0][2], wide = Math.max(...P.raf.map((x) => x[2])), final = P.raf.at(-1)[2];
  const between = P.raf.filter((x) => x[2] > narrow + 1 && x[2] < wide - 1).length;
  if (between) fails++;
  console.log('PILL', JSON.stringify({ engine: ENGINE, r, narrow, wide, final, between, twoRaf: twoRaf.map((x) => x.slice(0)), twoPost: twoPost.length, mut: P.mut.slice(0, 6), ro: P.ro, widths, seq: P.raf.map((x) => x[2]).filter((w, i, a) => i === 0 || w !== a[i - 1]) }));
  await context.close();
}
console.log('PILL-SUMMARY', ENGINE, 'rounds', ROUNDS, 'would fail', fails);
await browser.close(); await scratch.stop();
