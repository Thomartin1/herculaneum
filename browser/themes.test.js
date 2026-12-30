// The themes in Google Chrome (npm run test:browser): every page in each of the four themes at a desktop and a phone size, the menu and its cookie,
// the document frame filling its area, visible focus, and no policy violation. HERC_SHOTS=<folder> also saves a screenshot of each page, theme and size.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './launch.js';
import { startScratch } from '../scripts/try.js';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';
import { passwordServer, browser as cookieClient } from '../test/helpers.js';

const WAIT = { timeout: 15000 };
const SHOTS = process.env.HERC_SHOTS;
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const THEMES = ['auto', 'fresco-light', 'fresco-dark', 'minimal'];
// What the page's background must read in each case (the "auto" and "minimal" ones also follow the system setting).
const BG = { 'fresco-light': 'rgb(236, 230, 220)', 'fresco-dark': 'rgb(23, 17, 15)', 'minimal-light': 'rgb(255, 255, 255)', 'minimal-dark': 'rgb(18, 18, 18)' };
// The cinnabar line under the header in Fresco (a 3 px line, not a red band).
const LINE = { light: 'rgb(163, 34, 27)', dark: 'rgb(168, 39, 30)' };
let scratch, hosted, accounts, browser, owner, doc;
const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const doc2 = {};
const mails = [];

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  hosted = await startServer({ port: 0, config: authConfig({ SMTP_URL: 'smtp://unused', HERC_PASSWORD: '1', MAIL_FROM: 'herculaneum@example.org', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' }),
    settings: serverSettings({ HERC_WORKSPACES: 'multi', HERC_OPERATOR: 'Maison Lumière SAS', HERC_CONTACT: 'contact@example.org' }), mailer: async (m) => { mails.push(m); } });
  hosted.base = `http://127.0.0.1:${hosted.port}`;
  // A share link on a server with legal pages: its footer also links the terms, privacy and legal notice.
  const ann = cookieClient(hosted.base);
  await ann.post('/api/auth/herc/link', { email: 'ann.lefevre@example.org' });
  const token = new URL(mails.at(-1).text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
  await ann.post('/api/auth/herc/link/complete', { token, password: 'une-phrase-peu-probable-93' });
  await cookieClient(hosted.base).post('/api/auth/herc/link', { email: 'bob.durand@example.org' });
  doc2.linkToken = new URL(mails.at(-1).text.match(/https?:\/\/\S+/)[0]).searchParams.get('token'); // left unused: the page that asks for a password
  const visit = (await ann.post('/api/docs', { title: 'Site visit', html: '<h1>Site visit</h1><p>We meet at the north gate at nine.</p>' })).body.id;
  doc2.hostedLink = new URL((await ann.post(`/api/docs/${visit}/access`, { link: true })).body.link).pathname;
  accounts = await passwordServer(['dee']); // Account > Delete my account is offered only off local mode and outside the CLI
  browser = await launchChrome();
  const review = scratch.docs.find((d) => d.file === 'review.html');
  doc = review.id;
  // A document with a script of its own gets the script note above it; this one loads nothing from outside, so the page's console stays quiet.
  doc2.scripted = (await owner.post('/api/docs', { title: 'Click counter', html: '<h1>Click counter</h1><p><button id="n">Clicked 0 times</button></p><script>let c = 0; document.getElementById("n").onclick = (e) => { e.target.textContent = "Clicked " + (++c) + " times"; };</script>' })).body.id;
  const editor = await scratch.signIn('editor@bench.test');
  const first = (await owner.get(`/api/docs/${doc}`)).body.html.match(/data-b="(b\d+)"/)[1];
  doc2.proposal = (await editor.post(`/api/docs/${doc}/proposals`, { intent: 'Say it shorter', ops: [{ op: 'replace', block: first, html: 'The engine is a library, a server and a CLI.' }] })).body.proposal.id;
  const commenter = await scratch.signIn('commenter@bench.test');
  await commenter.post(`/api/docs/${doc}/comments`, { body: 'Is this still true after the last review? @Owner', blockId: first, quote: null, people: [] });
  const made = await owner.post(`/api/docs/${doc}/access`, { link: true });
  doc2.link = new URL(made.body.link).pathname;
});
after(async () => { await browser?.close(); hosted?.server.close(); accounts?.close(); await scratch?.stop(); });

/** A page for a person (or nobody) with the theme cookie and the system setting. `signedInAs` is an address on the scratch server, or a client from the password server. */
async function open(base, theme, size, scheme, signedInAs) {
  const context = await browser.newContext({ viewport: SIZES[size], colorScheme: scheme });
  if (typeof signedInAs === 'string') { const me = await scratch.signIn(signedInAs); await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: base }))); }
  if (signedInAs?.cookies) await context.addCookies(signedInAs.cookies().map((c) => ({ ...c, url: base })));
  if (theme) await context.addCookies([{ name: 'herc_theme', value: theme, url: base }]);
  const page = await context.newPage();
  const bad = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) bad.push(m.text()); });
  await page.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  return { page, context, bad };
}

const pages = [
  ['home', () => '/', 'editor@bench.test', async () => {}],
  ['search', () => '/?q=review', 'owner@bench.test', async () => {}],
  ['viewer-proposals', () => `/d/${doc}`, 'owner@bench.test', async (p) => { await p.getByRole('button', { name: /^proposals/ }).click(); await p.getByText('Say it shorter').waitFor(WAIT); }],
  ['viewer-preview', () => `/d/${doc}`, 'owner@bench.test', async (p) => { if (await p.locator('.grab').isVisible()) await p.locator('.grab').click(); await p.getByRole('button', { name: 'Preview' }).click(); await p.getByText('not applied').waitFor(WAIT); }],
  ['viewer-comments', () => `/d/${doc}`, 'owner@bench.test', async (p) => { await p.getByRole('button', { name: /^comments/ }).click(); await p.getByText('Is this still true').waitFor(WAIT); }],
  ['viewer-history', () => `/d/${doc}`, 'owner@bench.test', async (p) => { await p.getByRole('button', { name: /^history/ }).click(); await p.getByRole('button', { name: 'Verify trail' }).click(); await p.getByText('Trail intact').waitFor(WAIT); }],
  ['viewer-people', () => `/d/${doc}`, 'owner@bench.test', async (p) => { await p.getByRole('button', { name: /^people/ }).click(); await p.getByText('General access').waitFor(WAIT); }],
  ['viewer-scripted', () => `/d/${doc2.scripted}`, 'owner@bench.test', async (p) => { await p.locator('#scriptnote').waitFor(WAIT); }],
  ['viewer-delete', () => `/d/${doc}`, 'owner@bench.test', async (p) => { await p.getByRole('button', { name: /^people/ }).click(); await p.getByRole('button', { name: 'Delete document' }).scrollIntoViewIfNeeded(WAIT); }],
  ['account', () => '/account', 'owner@bench.test', async () => {}],
  ['account-delete', () => '/account', () => accounts.people.dee, async (p) => { await p.getByRole('button', { name: 'Delete my account' }).scrollIntoViewIfNeeded(WAIT); }, 'accounts'],
  ['workspaces', () => '/workspaces', 'owner@bench.test', async () => {}],
  ['device', () => '/device?user_code=ABCD-EFGH', 'owner@bench.test', async () => {}],
  ['sign-in-local', () => '/login', null, async () => {}],
  ['link-password', () => `/login/link?token=${doc2.linkToken}`, null, async (p) => { await p.getByLabel('Password').waitFor(WAIT); }, 'hosted'],
  ['link-expired', () => '/login/link?token=x', null, async () => {}],
  ['share-link', () => doc2.link, null, async () => {}],
  ['sign-in-hosted', () => '/login', null, async () => {}, 'hosted'],
  ['front', () => '/', null, async () => {}, 'hosted'],
  ['terms', () => '/terms', null, async () => {}, 'hosted'],
  ['privacy', () => '/privacy', null, async () => {}, 'hosted'],
  ['legal-notice', () => '/legal', null, async () => {}, 'hosted'],
  ['share-link-legal', () => doc2.hostedLink, null, async () => {}, 'hosted'],
];

// Four at a time: each page journey opens its own browser contexts and only reads, and the runner has four processors.
describe('pages', { concurrency: 4 }, () => {
for (const [name, url, who, prep, where] of pages) {
  test(`${name}: wears each theme at both sizes, fits the phone, loads under the page policy`, async () => {
    for (const theme of THEMES) for (const size of Object.keys(SIZES)) for (const scheme of ['light', 'dark']) {
      const base = where === 'hosted' ? hosted.base : where === 'accounts' ? accounts.base : scratch.base;
      const { page, context, bad } = await open(base, theme, size, scheme, typeof who === 'function' ? who() : who);
      const label = `${name} ${theme} ${size} system-${scheme}`;
      try {
        await page.goto(base + url());
        await page.locator('html[data-theme]').waitFor(WAIT);
        if (name.startsWith('viewer') || name.startsWith('share-link')) await page.frameLocator('#frame').locator('p[data-b]').first().waitFor(WAIT);
        await prep(page);
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme, label);
        const expected = theme === 'minimal' ? BG[`minimal-${scheme}`] : BG[theme === 'auto' ? `fresco-${scheme}` : theme];
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), expected, `${label}: background`);
        const fresco = theme !== 'minimal', dark = theme === 'fresco-dark' || (theme !== 'fresco-light' && scheme === 'dark');
        const header = await page.evaluate(() => { const h = document.querySelector('header'); if (!h) return null; const c = getComputedStyle(h); return { bg: c.backgroundColor, line: c.borderBottomWidth, lineColour: c.borderBottomColor, height: h.getBoundingClientRect().height }; });
        if (header && fresco) { assert.notEqual(header.bg, LINE[dark ? 'dark' : 'light'], `${label}: no red band`); assert.equal(header.line, '3px', `${label}: cinnabar line`); assert.equal(header.lineColour, LINE[dark ? 'dark' : 'light'], `${label}: cinnabar line colour`); }
        if (header && !fresco) assert.equal(header.bg, 'rgba(0, 0, 0, 0)', `${label}: Minimal has no band`);
        if (header && size === 'desktop' && !name.startsWith('terms') && name !== 'privacy' && name !== 'legal-notice') assert.ok(header.height >= 48 && header.height <= 49, `${label}: a 48 px header, not ${header.height}`);
        // The name reads Herculaneum to everyone; Fresco draws it in Cinzel capitals with the scroll H as the H.
        const mark = await page.evaluate(() => { const w = document.querySelector('.wordmark'); if (!w) return null; const lk = w.querySelector('.lk'); return { text: w.textContent, font: getComputedStyle(w).fontFamily, lk: getComputedStyle(lk).display, svg: !!w.querySelector('svg') }; });
        if (mark && name !== 'terms') {
          assert.match(mark.text, /Herculaneum/);
          if (fresco) { assert.match(mark.font, /Cinzel/); assert.equal(mark.lk, 'inline'); assert.ok(await page.evaluate(() => document.fonts.check('600 19px Cinzel')), `${label}: Cinzel loaded`); } else assert.equal(mark.lk, 'none');
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: no sideways scrolling`);
        // The markup the server sends holds no style attribute (the live page carries Motion's own inline styles while it animates).
        const sent = await (await page.request.get(page.url())).text();
        assert.deepEqual(await page.evaluate((h) => [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('[style]')].map((e) => e.tagName), sent), [], `${label}: style attribute`);
        // Delete buttons read at 4.5:1 on the colour behind them; the plaster grain on top of it is counted in test/theme.test.js.
        const deletes = await page.evaluate(() => [...document.querySelectorAll('button.danger')].map((e) => { let behind = null; for (let n = e; n && !behind; n = n.parentElement) { const bg = getComputedStyle(n).backgroundColor; if (bg !== 'rgba(0, 0, 0, 0)') behind = bg; } return { ink: getComputedStyle(e).color, behind }; }));
        if (name === 'viewer-delete' || name === 'account-delete') assert.ok(deletes.length > 0, `${label}: a delete button`);
        for (const d of deletes) assert.ok(contrast(d.ink, d.behind) >= 4.5, `${label}: delete button ${d.ink} on ${d.behind} reads ${contrast(d.ink, d.behind).toFixed(2)}:1`);
        assert.deepEqual(await page.evaluate(() => window.__violations), [], label);
        assert.deepEqual(bad, [], label);
        if (SHOTS && (scheme === 'light' || theme === 'auto' || theme === 'minimal')) {
          const file = path.join(SHOTS, `${name}-${theme}${theme === 'auto' || theme === 'minimal' ? `-${scheme}` : ''}-${size}.png`);
          if (!fs.existsSync(file)) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: file }); }
        }
      } finally { await context.close(); }
    }
  });
}
});

test('the document frame fills its rounded stage edge to edge, white, in every theme, beside a floating side panel', async () => {
  for (const theme of THEMES) {
    const { page, context } = await open(scratch.base, theme, 'desktop', 'light', 'owner@bench.test');
    try {
      await page.goto(`${scratch.base}/d/${doc}`);
      await page.frameLocator('#frame').locator('p[data-b]').first().waitFor(WAIT);
      const m = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), f = r('#frame'), st = r('.stage'), a = r('#side'); return { l: f.left - st.left, r: st.right - f.right, b: st.bottom - f.bottom, t: f.top - st.top, w: f.width, ar: a.left - st.right, bg: getComputedStyle(document.querySelector('#frame')).backgroundColor, bw: getComputedStyle(document.querySelector('#frame')).borderTopWidth }; });
      assert.deepEqual([m.l, m.r, m.b, m.t], [1, 1, 1, 1], `${theme}: frame against its stage's 1px edge`);
      assert.ok(Math.abs(m.ar - 12) <= 1, `${theme}: the stage floats 12px from the side panel, not ${m.ar}`);
      assert.equal(m.bg, 'rgb(255, 255, 255)'); assert.equal(m.bw, '0px');
    } finally { await context.close(); }
  }
});

test('the menu in the header and on Account saves the theme in a cookie, the page changes at once, and the next page and a reload keep it', async () => {
  const { page, context } = await open(scratch.base, null, 'desktop', 'light', 'owner@bench.test');
  try {
    await page.goto(`${scratch.base}/`);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'auto', 'no choice yet is Automatic');
    const menu = page.locator('button.thm').first();
    await menu.click();
    assert.deepEqual(await page.getByRole('menuitemradio').allInnerTexts(), ['Automatic', 'Fresco light', 'Fresco dark', 'Minimal']);
    await page.getByRole('menuitemradio', { name: 'Fresco dark' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'fresco-dark', null, WAIT); // the new theme spreads in as a circle, so it lands a frame later
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'fresco-dark');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), BG['fresco-dark']);
    assert.equal((await context.cookies()).find((c) => c.name === 'herc_theme')?.value, 'fresco-dark');
    await page.goto(`${scratch.base}/account`);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'fresco-dark', 'the next page');
    const both = page.locator('button.thm');
    assert.equal(await both.count(), 2, 'the header and Account');
    assert.equal(await both.nth(1).getAttribute('aria-label'), 'Theme: Fresco dark');
    await both.nth(1).click();
    await page.getByRole('menuitemradio', { name: 'Minimal' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'minimal', null, WAIT);
    await page.waitForFunction(() => document.querySelector('button.thm').getAttribute('aria-label') === 'Theme: Minimal', null, WAIT);
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'minimal');
    // A cookie holding anything else is Automatic.
    await context.addCookies([{ name: 'herc_theme', value: 'sepia', url: scratch.base }]);
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'auto');
  } finally { await context.close(); }
});

test('keyboard focus shows a ring in every theme, on the header too', async () => {
  for (const theme of THEMES) for (const scheme of ['light', 'dark']) {
    const { page, context } = await open(scratch.base, theme, 'desktop', scheme, 'owner@bench.test');
    try {
      await page.goto(`${scratch.base}/account`);
      await page.waitForSelector('html.glide'); // the ring listens once the page has hydrated; a Tab pressed before that shows the browser's own outline
      const seen = [];
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        // The ring glides to the control and its spring overshoots, so it is read once it has stayed on the control for 10 frames in a row; a ring that never does is reported by the assertions below with its readings.
        await page.evaluate(() => new Promise((ok) => {
          const t0 = performance.now(); let still = 0;
          const tick = () => {
            const e = document.activeElement, g = document.querySelector('.ring');
            if (e.tagName === 'BODY') return ok();
            const r = g.getBoundingClientRect(), b = e.getBoundingClientRect();
            const on = getComputedStyle(g).opacity === '1' && Math.max(Math.abs(r.left - (b.left - 3)), Math.abs(r.top - (b.top - 3)), Math.abs(r.width - (b.width + 6)), Math.abs(r.height - (b.height + 6))) < 1;
            still = on ? still + 1 : 0;
            if (still >= 10 || performance.now() - t0 > 5000) ok(); else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }));
        seen.push(await page.evaluate(() => { const e = document.activeElement, s = getComputedStyle(e); let behind = null; for (let n = e; n && !behind; n = n.parentElement) { const bg = getComputedStyle(n).backgroundColor; if (bg !== 'rgba(0, 0, 0, 0)') behind = bg; } return { tag: e.tagName, what: `${e.className}|${e.textContent.slice(0, 16)}|${JSON.stringify(e.getBoundingClientRect())}|${JSON.stringify(document.querySelector('.ring').getBoundingClientRect())}`, w: s.outlineWidth, st: s.outlineStyle, c: s.outlineColor, ring: (() => { const g = document.querySelector('.ring'), r = g.getBoundingClientRect(), b = e.getBoundingClientRect(); return { c: getComputedStyle(g).borderTopColor, o: getComputedStyle(g).opacity, fit: Math.max(Math.abs(r.left - (b.left - 3)), Math.abs(r.top - (b.top - 3)), Math.abs(r.width - (b.width + 6)), Math.abs(r.height - (b.height + 6))) }; })(), behind: behind ?? getComputedStyle(document.documentElement).backgroundColor }; }));
      }
      assert.ok(seen.filter((x) => x.tag !== 'BODY').length >= 5, `${theme} ${scheme}: Tab reached controls`);
      for (const f of seen.filter((x) => x.tag !== 'BODY')) { assert.equal(f.st, 'solid', `${theme} ${scheme}: ${f.tag} outline`); assert.equal(f.w, '2px'); // The page's moving ring draws the focus, and the browser's own outline is kept at the same size but made transparent while it runs.
        assert.equal(f.ring.o, '1', `${theme} ${scheme}: ${f.tag} has the gliding ring`); assert.ok(f.ring.fit < 1.5, `${theme} ${scheme}: ${f.tag} the ring sits ${f.ring.fit}px off its control ${f.what}`);
        assert.notEqual(f.ring.c, f.behind, `${theme} ${scheme}: ${f.tag} ring is not the colour behind it`); }
    } finally { await context.close(); }
  }
});
