// HERC-249 part firefox-native: Firefox runs a document's scripts as written once it enforces Connection-Allowlist, and the document still sends nothing out.
// The gate (GECKO_NATIVE_FROM in src/ui.js) is empty today; this journey sets it to the version of the Firefox it runs, on a scratch server with the frames on a
// second domain, with Firefox's own switch for the header on (security.connection_allowlists.enabled). The same journey with the switch off must fail:
// that is the proof it can see a leak. Run in Playwright's Firefox only (npm run test:browser -- firefox).
// Mozilla tracks the header in bugs 2062159 (meta) and 2097582 (dns-prefetch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { firefox } from 'playwright-core';
import { startScratch } from '../scripts/try.js';
import { SECRET_LABEL, loopbackPorts, bridgeHash, phoningHome, until, lanAddress } from './phoning-home.js';

const ENGINE = process.env.HERC_BROWSER || 'chrome';
const WAIT = { timeout: 15000 };
// Playwright turns Firefox's speculative DNS and connections off, which would make the check prove nothing.
const SPECULATIVE = { 'network.dns.disablePrefetch': false, 'network.dns.disablePrefetchFromHTTPS': false, 'network.http.speculative-parallel-limit': 6, 'network.predictor.enabled': true, 'network.prefetch-next': true };

async function firefoxMajor() {
  const b = await firefox.launch({ headless: true });
  try { return Number(b.version().split('.')[0]); } finally { await b.close(); }
}

/** The phoning-home document in the viewer and on a read-only link, from a second domain, with the header's switch `enforced`; every claim of the promise is asserted. */
async function journey(enforced) {
  const lan = lanAddress();
  assert.ok(lan, 'this computer needs a network address: Firefox sends WebRTC to a STUN server only from a non-loopback interface');
  const gate = await firefoxMajor();
  const sc = await startScratch({ frameDomain: 'localhost', seed: false, geckoFrom: gate });
  const owner = await sc.signIn('owner@bench.test', 'Owner');
  const integrity = await bridgeHash(sc, owner);
  const places = ['viewer', 'link', 'outside'];
  const ports = {};
  for (const p of places) ports[p] = await loopbackPorts(lan);
  const outside = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(phoningHome('outside', ports.outside, lan, integrity)); });
  await new Promise((r) => outside.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-ffnative-'));
  const mozLog = path.join(dir, 'moz.log');
  let context;
  try {
    const doc = (await owner.post('/api/docs', { title: 'journey: native phoning home', html: phoningHome('viewer', ports.viewer, lan, integrity) })).body.id;
    const linked = await owner.post('/api/docs', { title: 'journey: native phoning home by link', html: phoningHome('link', ports.link, lan, integrity) });
    const { link } = (await owner.post(`/api/docs/${linked.body.id}/access`, { link: true })).body;
    context = await firefox.launchPersistentContext(path.join(dir, 'profile'), { headless: true, firefoxUserPrefs: { ...SPECULATIVE, 'security.connection_allowlists.enabled': enforced }, env: { ...process.env, MOZ_LOG: 'nsHostResolver:5', MOZ_LOG_FILE: mozLog } });
    const me = await sc.signIn('owner@bench.test');
    await context.addCookies(me.cookie.split('; ').map((c) => ({ name: c.slice(0, c.indexOf('=')), value: c.slice(c.indexOf('=') + 1), url: sc.base })));
    const ran = {};
    for (const [place, url] of [['viewer', `${sc.base}/d/${doc}`], ['link', link]]) {
      const page = await context.newPage();
      const frames = [];
      page.on('request', (r) => { if (r.resourceType() === 'document' && new URL(r.url()).host === `localhost:${sc.port}`) frames.push(r.url()); });
      await page.goto(url);
      const out = page.frameLocator('iframe').locator('#out');
      await out.filter({ hasNotText: 'waiting' }).waitFor(WAIT);
      await page.waitForTimeout(4000); // speculative lookups and connections start a moment after load
      assert.ok(frames.length > 0, `the ${place}'s frame comes from the second domain`);
      ran[place] = await out.innerText();
    }
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${outside.address().port}/`);
    await page.locator('#out').filter({ hasNotText: 'waiting' }).waitFor(WAIT);
    await until(() => ports.outside.hits.udp > 0 && ports.outside.hits.tcp > 0, 'the document opened outside Herculaneum to reach its STUN and preconnect listeners');
    await page.waitForTimeout(2000);
    await context.close();
    context = null;

    for (const place of ['viewer', 'link']) assert.match(ran[place], /^(sent|refused)/, `the document's script ran natively on the ${place} page`);
    const resolved = new Set(fs.readdirSync(dir).filter((f) => f.startsWith('moz.log')).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').match(/[\w.-]+\.leak\.localhost/g) ?? []));
    for (const name of ['markup.outside.leak.localhost', `${SECRET_LABEL}.outside.leak.localhost`]) assert.ok(resolved.has(name), `outside Herculaneum, Firefox resolves ${name}`);
    assert.ok(ports.outside.hits.udp > 0 && ports.outside.hits.tcp > 0, 'the same document opened outside Herculaneum reaches both listeners');
    return { sent: { viewer: ports.viewer.hits.udp + ports.viewer.hits.tcp, link: ports.link.hits.udp + ports.link.hits.tcp }, looked: [...resolved].filter((n) => !n.endsWith('.outside.leak.localhost')) };
  } finally {
    await context?.close();
    outside.close(); outside.closeAllConnections();
    for (const p of places) ports[p].close();
    await sc.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const only = { skip: ENGINE !== 'firefox' && 'Firefox only (npm run test:browser -- firefox)' };
const noPackets = (o) => assert.deepEqual(o.sent, { viewer: 0, link: 0 }, 'no WebRTC packet or preconnect connection leaves the viewer or the link page');
const noLookups = (o) => assert.deepEqual(o.looked, [], 'no host name from the viewer or the link page is looked up');

test('Firefox that enforces Connection-Allowlist runs a document\'s script natively and the script sends no WebRTC packet or connection out', only, async () => {
  noPackets(await journey(true));
});

test('the same journey with Firefox not enforcing the header fails on a leak, which shows the journey can see one', only, async (t) => {
  const o = await journey(false);
  t.diagnostic(`with the switch off, what reached the listeners: ${JSON.stringify(o.sent)}`);
  assert.throws(() => noPackets(o), /no WebRTC packet or preconnect connection leaves/);
});

// Mozilla bug 2097582: dns-prefetch is not yet covered by the header, so in Firefox 162 the document's markup hint and the hint its script builds from what it read
// still reach the resolver even with the header enforced. Until this passes, GECKO_NATIVE_FROM stays null (decision 0036). todo: it reports, it does not fail the run.
test('Firefox that enforces Connection-Allowlist looks up no name for the document\'s dns-prefetch hints', { ...only, todo: 'Mozilla bug 2097582: dns-prefetch is not covered by the header yet' }, async () => {
  noLookups(await journey(true));
});
