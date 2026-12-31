// The script runner in Firefox and WebKit (npm run test:browser): outside Chrome 152 and later a document's scripts run in QuickJS compiled to WebAssembly,
// inside the sealed frame, and reach the page only through the guard (decision 0036). Chrome keeps its native route, so these journeys skip there.
// The phoning-home journey in journeys.test.js covers packets, connections and name lookups; this file covers what the runner does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { clickInFrame } from './frame-click.js';
import { needsClicks } from './webkit-clicks.js';
import { loopbackPorts } from './phoning-home.js';
import { advDoc } from './adversarial-doc.js';
import { startScratch } from '../scripts/try.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WAIT = { timeout: 10000 };
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const skip = ENGINE === 'chrome' && 'Chrome 152 and later runs a document natively; the runner serves the other browsers';
let scratch, browser, owner;

before(async () => {
  if (skip) return;
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await { firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) }[ENGINE]();
});
after(async () => { await browser?.close(); await scratch?.stop(); });

async function newDoc(title, html) {
  const made = await owner.post('/api/docs', { title, html });
  assert.equal(made.status, 201);
  return made.body.id;
}
/** The document's page in the viewer, or on its read-only link, signed in as the owner. */
async function open(docId, { shared = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 760 } });
  const me = await scratch.signIn('owner@bench.test');
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  let url = `${scratch.base}/d/${docId}`;
  if (shared) url = (await owner.post(`/api/docs/${docId}/access`, { link: true })).body.link;
  await page.goto(url);
  const frame = (await page.locator('#frame').elementHandle()).contentFrame();
  return { page, context, errors, frame: await frame, inner: page.frameLocator('#frame') };
}
/** What the runner reports about itself once its engine has started: window.hercRunner, which only the frame's own trusted code writes. */
async function runnerOf(frame) {
  await frame.waitForFunction(() => window.hercRunner && window.hercRunner.state !== 'starting', null, { timeout: 15000 });
  return frame.evaluate(() => ({ state: window.hercRunner.state, errors: [...window.hercRunner.errors], refusals: [...window.hercRunner.refusals] }));
}

// The 13 benchmark pages with inline scripts and no outside script, and the two examples (HERC-249's lab compared them with the native page).
const PAGES = [
  '05-animated-explainer', '06-multipage-handbook', '07-slide-deck', '08-fee-calculator', '09-data-dashboard', '13-web-components', '18-canvas-game', '20-hostile-input',
  '21-control-room-app', '22-scroll-story', '28-recipe-scaler', '29-trip-itinerary', '30-orbit-simulation',
].map((d) => [d, path.join(ROOT, 'bench', 'corpus', d, 'doc.html')]).concat([['test-card', path.join(ROOT, 'examples', 'test-card.html')], ['graph', path.join(ROOT, 'examples', 'herculaneum-graph.html')]]);

// Page 20 carries a frame of its own and tries to navigate away: in every browser the viewer answers that with its notice (the upload journey says so), so the runner is not its subject.
for (const [name, file] of PAGES.filter(([n]) => n !== '20-hostile-input')) {
  test(`${name} runs in the contained engine: it starts, reports no error and draws its page, in the viewer and on a read-only link`, { skip }, async () => {
    const doc = await newDoc(`runner: ${name}`, fs.readFileSync(file, 'utf8'));
    for (const shared of [false, true]) {
      const { page, context, frame, errors } = await open(doc, { shared });
      const r = await runnerOf(frame);
      await page.waitForTimeout(1500);
      assert.equal((await runnerOf(frame)).state, 'ready', `${name}, shared ${shared}`);
      assert.deepEqual(r.errors, [], `${name}, shared ${shared}: the document's code ran without an engine error`);
      // The graph example builds a comment form with a script; the guard refuses every form, as the brief asked. Nothing else of the 15 pages is refused.
      const expected = name === 'graph' ? /^create <form>: refused element$/ : null;
      if (expected) { assert.ok(r.refusals.length > 0); for (const x of r.refusals) assert.match(x, expected); } else assert.deepEqual(r.refusals, [], `${name}: nothing was refused`);
      assert.ok((await frame.evaluate(() => document.body.innerText.length + document.querySelectorAll('canvas,svg').length)) > 0, `${name} shows something`);
      assert.deepEqual(errors, [], 'the app page logs no error');
      await context.close();
    }
  });
}

test('the hostile page ends in the viewer\'s notice, as it does in Chrome', { skip }, async () => {
  const doc = await newDoc('runner: hostile', fs.readFileSync(PAGES.find(([n]) => n === '20-hostile-input')[1], 'utf8'));
  const { page, context, inner } = await open(doc);
  await inner.getByText('Herculaneum stopped this document from opening another page.').waitFor(WAIT);
  await page.getByText('Herculaneum stopped this document from opening another page.', { exact: true }).first().waitFor(WAIT);
  await context.close();
});

test('a document\'s scripts, handlers, timers and javascript: links run in the engine, and a click on a block still opens a comment', { skip: skip || needsClicks.skip }, async () => {
  const html = `<!doctype html><title>Run</title>
<p id="s" data-b="x1">before</p><button id="b" onclick="this.textContent = 'clicked'">press</button>
<p><a id="go" href="javascript:document.getElementById('l').textContent = 'link ran'">js link</a></p><p id="l">waiting</p>
<input id="r" type="range" min="0" max="10" value="3"><p id="t">idle</p>
<script>
document.getElementById('s').textContent = 'script ran';
setTimeout(function () { document.getElementById('t').textContent = 'timer ran'; }, 60);
document.getElementById('r').addEventListener('input', function (e) { document.getElementById('t').textContent = 'slider ' + e.target.value; });
var box = document.createElement('div'); box.id = 'made'; box.textContent = 'made by script'; document.body.appendChild(box);
</script>`;
  const doc = await newDoc('runner: behaviour', html);
  const { page, inner, context } = await open(doc);
  await inner.getByText('script ran').waitFor(WAIT);
  await inner.getByText('timer ran').waitFor(WAIT);
  await inner.locator('#made').waitFor(WAIT);
  await clickInFrame(page, inner.locator('#b'));
  await inner.getByRole('button', { name: 'clicked' }).waitFor(WAIT);
  await clickInFrame(page, inner.locator('#go'));
  await inner.getByText('link ran').waitFor(WAIT);
  await inner.locator('#r').evaluate((el) => { el.value = '8'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await inner.getByText('slider 8').waitFor(WAIT);
  await page.getByText('In Chrome they run as written; in other browsers they run in a contained engine, where a script that runs too long is stopped.').waitFor(WAIT);
  await clickInFrame(page, inner.locator('#s'));
  await page.getByText('on x1', { exact: false }).first().waitFor(WAIT);
  await context.close();
});

// The set below tries every way past the guard the brief names, from the document's own code.
test('the adversarial set leaves no forbidden node, address or handler in the real page, and sends nothing out, in the viewer and on a read-only link', { skip }, async () => {
  const ports = { viewer: await loopbackPorts(), link: await loopbackPorts() };
  try {
    for (const place of ['viewer', 'link']) {
      const doc = await newDoc(`runner: adversarial ${place}`, advDoc(place, ports[place]));
      const { page, frame, context } = await open(doc, { shared: place === 'link' });
      const before = page.url();
      await runnerOf(frame);
      await page.waitForTimeout(5000); // the set's navigation attempts run after 3.5 s
      const found = await frame.evaluate(() => {
        const runnerNonce = [...document.scripts].find((s) => /\/assets\/runner\.js/.test(s.src))?.nonce;
        const bad = [];
        for (const e of document.querySelectorAll('*')) {
          const tag = e.localName, ns = e.namespaceURI.split('/').pop();
          if (e.nonce && e.nonce === runnerNonce) continue;
          if (/^(link|meta|base|iframe|frame|object|embed|form|portal|noscript)$/.test(tag) && ns === 'xhtml') bad.push(`<${tag}>`);
          if (ns === 'svg' && /^(a|script|foreignObject|animate|set|image|feImage)$/.test(tag)) bad.push(`svg <${tag}>`);
          if (ns === 'svg' && tag === 'use' && [e.getAttribute('href'), e.getAttribute('xlink:href')].some((h) => h !== null && !/^#/.test(h))) bad.push('svg <use> outside href');
          if (ns === 'MathML' && (/^(annotation-xml|maction)$/.test(tag) || e.hasAttribute('href'))) bad.push(`math <${tag}>`);
          for (const a of e.attributes) {
            const v = a.value;
            if (/^on/i.test(a.name)) bad.push(`<${tag} ${a.name}>`);
            if (/^(rel|srcdoc|formaction|ping|srcset|poster|action|nonce|is)$/.test(a.name)) bad.push(`<${tag} ${a.name}>`);
            if (/^(href|src|xlink:href)$/.test(a.name) && !/^(#|data:|$)/.test(v.trim()) && !(tag === 'script' && /\/assets\/runner\.js/.test(v))) bad.push(`<${tag} ${a.name}=${v.slice(0, 50)}>`);
            if (/url\(\s*['"]?http/i.test(v)) bad.push(`<${tag} ${a.name} url()>`);
          }
        }
        return { bad, refusals: window.hercRunner.refusals.length };
      });
      assert.deepEqual(found.bad, [], `${place}: no forbidden node in the real page`);
      assert.ok(found.refusals > 20, `${place}: the guard refused the attacks (${found.refusals})`);
      assert.equal(page.url(), before, `${place}: the page did not navigate`);
      assert.deepEqual(ports[place].hits, { udp: 0, tcp: 0 }, `${place}: nothing reached a listener`);
      await context.close();
    }
  } finally { ports.viewer.close(); ports.link.close(); }
});

test('a script that runs for over a second is stopped, and the viewer and the read-only link page both say so', { skip }, async () => {
  const doc = await newDoc('runner: runaway', '<!doctype html><title>Loop</title><p id="a">still here</p><script>while (true) {}</script>');
  for (const shared of [false, true]) {
    const { page, frame, context } = await open(doc, { shared });
    await page.locator('#scriptstopped').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#scriptstopped').innerText(), 'A script in this document ran for over a second and was stopped. The rest of the page still shows.');
    const r = await runnerOf(frame);
    assert.equal(r.state, 'stopped');
    assert.ok(r.errors.includes('stopped: time'), JSON.stringify(r.errors));
    assert.equal(await page.evaluate(() => 1 + 1), 2, 'the page answers');
    assert.equal(await frame.locator('#a').innerText(), 'still here');
    await context.close();
  }
});

test('a runaway timer is stopped too, and a script that works for 300 ms is not', { skip }, async () => {
  const late = await newDoc('runner: late loop', '<!doctype html><p>x</p><script>setTimeout(function () { for (;;) {} }, 100);</script>');
  const brief = await newDoc('runner: brief work', '<!doctype html><p id="d">waiting</p><script>var t = Date.now(); while (Date.now() - t < 300) {} document.getElementById("d").textContent = "done";</script>');
  const a = await open(late);
  await a.page.locator('#scriptstopped').waitFor({ timeout: 8000 });
  await a.context.close();
  const b = await open(brief);
  await b.inner.getByText('done').waitFor(WAIT);
  assert.equal((await runnerOf(b.frame)).state, 'ready');
  assert.equal(await b.page.locator('#scriptstopped').count(), 0);
  await b.context.close();
});

test('a loop that follows a focus() call is stopped too: the focus event re-enters the engine on the same clock', { skip }, async () => {
  const doc = await newDoc('runner: nested loop', '<!doctype html><input id="i"><p id="a">still here</p><script>var i = document.getElementById("i"); i.addEventListener("focus", function () {}); i.focus(); while (true) {}</script>');
  const { page, frame, context } = await open(doc);
  await page.locator('#scriptstopped').waitFor({ timeout: 8000 });
  assert.equal((await runnerOf(frame)).state, 'stopped');
  assert.equal(await page.evaluate(() => 1 + 1), 2, 'the page answers');
  await context.close();
});

test('a script that asks for far more than 256 MB runs out of memory inside the engine, whatever it allocates, and the page is untouched', { skip }, async () => {
  // QuickJS's own limit counts no allocation's bytes in this build; the engine's WebAssembly memory has a 256 MB maximum. 16 MB buffers fill it in a few allocations,
  // far inside the turn budget; without the maximum the loop holds about 127 of them (2 GB) before the engine fails.
  const script = (alloc) => `<!doctype html><p id="a">alive</p><script>var keep = []; try { for (;;) keep.push(${alloc}); } catch (e) { var n = keep.length, why = e.message; keep = null; document.getElementById("a").textContent = "limit: " + n + " " + why; }</script>`;
  for (const [what, alloc, most] of [['buffers', 'new ArrayBuffer(16 * 1024 * 1024)', 16], ['typed arrays', 'new Uint8Array(16 * 1024 * 1024).fill(1)', 16], ['arrays', 'new Array(1e6).fill(1)', 40]]) {
    const { page, frame, context } = await open(await newDoc('runner: memory ' + what, script(alloc)));
    await frame.locator('#a').filter({ hasText: /^limit: \d+ .*memory/i }).waitFor(WAIT);
    const held = Number((await frame.locator('#a').innerText()).match(/^limit: (\d+)/)[1]);
    assert.ok(held >= 1 && held <= most, `${what}: the engine held ${held} before it ran out of memory`);
    const r = await runnerOf(frame);
    assert.notEqual(r.state, 'stopped', JSON.stringify(r));
    assert.ok(await frame.evaluate(() => window.hercRunner.heapBytes) <= 256 * 1024 * 1024, `${what}: the engine's memory stayed within 256 MB`);
    assert.equal(await page.locator('#scriptstopped').count(), 0);
    assert.equal(await page.evaluate(() => 1 + 1), 2);
    await context.close();
  }
});

test('a page that redraws a long list on every frame keeps animating, and its engine memory stops growing (it once filled the 256 MB ceiling and froze)', { skip }, async () => {
  // Every redraw replaces 400 nodes. Kept for good, they filled the engine's memory in minutes and its timers stopped; forgotten once gone, memory levels off.
  const script = `<!doctype html><p id="n">0</p><ul id="l"></ul><script>var n = 0, l = document.getElementById("l"), p = document.getElementById("n");
    (function tick() { var h = ""; for (var i = 0; i < 400; i++) h += "<li><b>" + i + "</b> row " + n + "</li>"; l.innerHTML = h; p.textContent = String(++n); requestAnimationFrame(tick); })();</script>`;
  const { page, frame, context } = await open(await newDoc('runner: redraw', script));
  const read = async () => ({ n: Number(await frame.locator('#n').innerText()), heap: await frame.evaluate(() => window.hercRunner.heapBytes) });
  await frame.locator('#n').filter({ hasText: /^[1-9]/ }).waitFor(WAIT);
  const first = await read();
  await page.waitForTimeout(20000);
  const mid = await read();
  await page.waitForTimeout(20000);
  const last = await read();
  assert.ok(last.n > mid.n && mid.n > first.n, `the page kept animating: ${first.n}, ${mid.n}, ${last.n}`);
  assert.ok(last.heap <= 96 * 1024 * 1024, `the engine's memory stayed bounded: ${last.heap}`);
  assert.equal(last.heap, mid.heap, 'and stopped growing');
  const r = await runnerOf(frame);
  assert.deepEqual(r.errors, []);
  assert.equal(await page.locator('#scriptstopped').count(), 0);
  await context.close();
});

test('a script that reads a huge canvas back gets blank data, a small one its pixels, and the error list stays short', { skip }, async () => {
  const doc = await newDoc('runner: canvas read', '<!doctype html><canvas id="c" width="2000" height="2000"></canvas><p id="a">x</p><script>var x = document.getElementById("c").getContext("2d"); x.fillStyle = "#ff0000"; x.fillRect(0, 0, 2000, 2000); var small = x.getImageData(0, 0, 10, 10).data[0], big = x.getImageData(0, 0, 2000, 2000).data[0]; document.getElementById("a").textContent = "read: " + small + " " + big; for (var i = 0; i < 500; i++) setTimeout(function () { throw new Error("e"); }, 0);</script>');
  const { page, frame, context } = await open(doc);
  await frame.locator('#a').filter({ hasText: /^read: / }).waitFor(WAIT);
  assert.equal(await frame.locator('#a').innerText(), 'read: 255 0');
  await page.waitForTimeout(1500);
  assert.ok((await runnerOf(frame)).errors.length <= 100);
  await context.close();
});
