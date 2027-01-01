// Varro's tag, its Ask Varro buttons and its Start Varro control in Chrome for Testing, against the scratch server and a scripted stand-in model (no model is called).
// Intent (the captain's words): "Varro should be properly tagged like a person" and "something to manually trigger Varro / indicate that Varro is working".
// HERC_SHOTS=<folder> also saves a screenshot of each state in Fresco light, Fresco dark and Minimal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './launch.js';
import { startScratch } from '../scripts/try.js';
import { standInProvider } from '../src/varro/standin.js';
import { triage } from '../test/helpers-varro.js';

const WAIT = { timeout: 15000 };
const SHOTS = process.env.HERC_SHOTS;
let scratch, browser, doc, provider, release;

before(async () => {
  // Each model call waits for `release`, so the working state can be read while a job is running.
  const said = (req) => req.messages.map((m) => m.content).join('\n');
  const inner = standInProvider((req) => ({ json: req.schema?.name !== 'triage' ? undefined : /make it better/.test(said(req)) && !/What should change\?/.test(said(req))
    ? triage({ clarity: 'unclear', reply: 'What should change?', options: ['The wording', 'The colours'] }) : triage({ next: 'answer', reply: 'It is a test card.' }) }));
  provider = { ...inner, complete: async (req) => { await (release ?? Promise.resolve()); return inner.complete(req); } };
  scratch = await startScratch({ varroOn: true, varroEnv: { MISTRAL_API_KEY: 'stand-in-key' }, varroProvider: provider });
  browser = await launchChrome();
  doc = scratch.docs.find((d) => d.file === 'test-card.html').id;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); await scratch?.stop(); });

async function open(email, theme = 'fresco-light') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const me = await scratch.signIn(email);
  await context.addCookies([...me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })), { name: 'herc_theme', value: theme, url: scratch.base }]);
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${doc}`);
  await page.locator('.tabs button', { hasText: /comments/i }).click();
  await page.locator('#nc').waitFor(WAIT);
  return { page, context };
}
const shot = async (page, name) => SHOTS && (await page.evaluate(() => window.scrollTo(0, 0)), await page.waitForTimeout(2000), page.screenshot({ path: path.join(SHOTS, `varro-${name}.png`) }));

test('a tag looks like a person\'s, Ask Varro lines requests up, Start Varro runs them in one job and shows it working', async () => {
  const { page, context } = await open('commenter@bench.test');
  try {
    // Nothing waits yet: no control in the header.
    assert.equal(await page.locator('.varropill').count(), 0);

    // Varro is the last row of the @ list and carries the agent badge.
    await page.locator('#nc').click();
    await page.keyboard.type('@');
    await page.locator('#sug.open').waitFor(WAIT);
    const rows = await page.locator('#sug [role=option]').allInnerTexts();
    assert.match(rows.at(-1), /^Varro\s*agent$/i, JSON.stringify(rows));
    for (let i = 0; i < rows.length - 1; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#nc').inputValue(), '@Varro ');
    await page.keyboard.type('what is this page?');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();

    // The tag is drawn as a person's tag, the thread waits, and the header offers Start Varro with the count; nothing was spent.
    const first = page.locator('.card', { hasText: 'what is this page?' }).first();
    await first.locator('.at', { hasText: '@Varro' }).waitFor(WAIT);
    await first.getByText('waiting for Varro').waitFor(WAIT);
    await page.locator('#startvarro', { hasText: 'Start Varro · 1 waiting' }).waitFor(WAIT);
    assert.equal(provider.calls.length, 0);
    await shot(page, `${await page.locator('html').getAttribute('data-theme')}-waiting`);

    // Ask Varro in New comment: on an empty box it only puts the tag there; with words it posts them tagged.
    await page.locator('#ask-nc').click();
    assert.equal(await page.locator('#nc').inputValue(), '@Varro ');
    await page.locator('#nc').fill('check the figures');
    await page.locator('#ask-nc').click();
    await page.locator('#startvarro', { hasText: 'Start Varro · 2 waiting' }).waitFor(WAIT);
    const second = page.locator('.card', { hasText: 'check the figures' }).first();
    await second.locator('.at', { hasText: '@Varro' }).waitFor(WAIT);

    // One press starts one job; while it runs the pill and the threads say so, and the press is not offered again.
    let free; release = new Promise((r) => { free = r; });
    await page.locator('#startvarro').click();
    await page.locator('.varropill.busy', { hasText: 'Varro is working on 2' }).waitFor(WAIT);
    await first.locator('[data-varro=working]').waitFor(WAIT);
    assert.equal(await page.locator('#startvarro').count(), 0);
    await shot(page, `${await page.locator('html').getAttribute('data-theme')}-working`);
    free(); release = null;

    // Both answers arrive signed Varro with the agent badge, and the control goes.
    await first.locator('.reply', { hasText: 'It is a test card.' }).waitFor(WAIT);
    await second.locator('.reply', { hasText: 'It is a test card.' }).waitFor(WAIT);
    assert.match(await first.locator('.reply b').first().innerText(), /^Varro$/);
    assert.equal(await first.locator('.reply .badge', { hasText: 'agent' }).count(), 1);
    await page.waitForFunction(() => !document.querySelector('.varropill'), null, WAIT);
    assert.equal(provider.calls.filter((c) => c.schema?.name === 'triage').length, 2);

    // A thread's own Ask Varro posts the reply tagged, drawn as a tag, and the thread waits again.
    const again = page.locator('.card', { hasText: 'check the figures' }).first();
    await again.getByRole('button', { name: 'Ask Varro' }).click();
    await again.locator('.reply .at', { hasText: '@Varro' }).waitFor(WAIT);
    await again.getByText('waiting for Varro').waitFor(WAIT);
    await page.locator('#startvarro', { hasText: 'Start Varro · 1 waiting' }).waitFor(WAIT);
  } finally { await context.close(); }
});

test('Varro\'s question marks its thread, and the answer resumes it at once with no press', async () => {
  const { page, context } = await open('commenter@bench.test');
  try {
    await page.locator('#nc').fill('@Varro make it better');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('#startvarro').waitFor(WAIT);
    await page.locator('#startvarro').click();
    const card = page.locator('.card', { hasText: 'make it better' }).first();
    await card.locator('[data-varro=asked]', { hasText: 'Varro asked' }).waitFor(WAIT);
    await page.locator('.varropill', { hasText: 'Varro is waiting for an answer' }).waitFor(WAIT);
    await card.getByPlaceholder('Reply to answer Varro (no tag needed)').fill('1');
    await card.getByRole('button', { name: 'Send' }).click();
    await card.locator('.reply', { hasText: 'It is a test card.' }).waitFor(WAIT);
    assert.equal(await page.locator('#startvarro').count(), 0, 'the answer ran by itself: no press was offered for it');
    await card.getByRole('button', { name: 'Ask Varro' }).click();
    await page.locator('#startvarro').waitFor(WAIT);
  } finally { await context.close(); }
});

test('a viewer sees how many wait for Varro but has no Start and no Ask Varro', async () => {
  const { page, context } = await open('viewer@bench.test');
  try {
    await page.locator('.varropill', { hasText: /waiting for Varro/ }).waitFor(WAIT);
    assert.equal(await page.locator('#startvarro').count(), 0);
    assert.equal(await page.locator('#ask-nc').count(), 0);
  } finally { await context.close(); }
});

test('the states read in Fresco dark and Minimal too', { skip: !SHOTS }, async () => {
  for (const theme of ['fresco-dark', 'minimal']) {
    const { page, context } = await open('commenter@bench.test', theme);
    try {
      await page.locator('#nc').fill(`@Varro one more look in ${theme}`);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      const card = page.locator('.card', { hasText: `one more look in ${theme}` }).first();
      await card.getByText('waiting for Varro').waitFor(WAIT);
      await page.locator('#startvarro').waitFor(WAIT);
      await card.scrollIntoViewIfNeeded();
      await shot(page, `${theme}-waiting`);
      let free; release = new Promise((r) => { free = r; });
      await page.locator('#startvarro').click();
      await card.locator('[data-varro=working]').waitFor(WAIT);
      await card.scrollIntoViewIfNeeded();
      await shot(page, `${theme}-working`);
      free(); release = null;
      await page.waitForFunction(() => !document.querySelector('.varropill'), null, WAIT);
    } finally { await context.close(); }
  }
});
