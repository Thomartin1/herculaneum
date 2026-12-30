// Showing a document light or dark for display only (HERC-226, part doc-display-mode): the captain asked to turn a document dark or light independently of how it
// was made, for display. The expected values below are typed, worked out from the filter's definition (invert, then hue-rotate 180deg) or read from the benchmark pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
import { rewriteSchemes, toneOf, invertRgb, counterRgb, lookFromCookie, lookFrom, SCHEME_TOKENS, LOOK_STYLE } from '../src/look.js';
import { lookOf, shownBackground } from '../src/docbg.js';
import { renderFrame, renderShared, renderDoc } from '../src/ui.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const BENCH = (n) => read('bench', 'corpus', n, 'doc.html');

test('only light and dark are looks; a cookie or address with anything else reads as the document as made', () => {
  assert.equal(lookFrom('dark'), 'dark');
  for (const v of ['', 'DARK', 'dark;x', '<script>', null, undefined, 'x'.repeat(5000)]) assert.equal(lookFrom(v), null);
  assert.equal(lookFromCookie('a=1; herc_look=light; b=2'), 'light');
  assert.equal(lookFromCookie('herc_look=sepia'), null);
  assert.equal(lookFromCookie('xherc_look=dark'), null);
});

test('the filter turns white black, keeps black black, and its counter colour comes back as the colour asked for', () => {
  assert.deepEqual(invertRgb([255, 255, 255]), [0, 0, 0]);
  assert.deepEqual(invertRgb([0, 0, 0]), [255, 255, 255]);
  const amber = [217, 119, 6];
  const back = invertRgb(counterRgb(amber));
  back.forEach((v, i) => assert.ok(Math.abs(v - amber[i]) <= 2, `amber channel ${i}: ${back}`));
  assert.equal(toneOf(null), 'light', 'no background reads as light');
  assert.equal(toneOf([23, 17, 15]), 'dark');
  assert.equal(toneOf([236, 230, 220]), 'light');
});

test('a prefers-color-scheme condition becomes true for the picked scheme and false for the other, in style elements only', () => {
  const html = '<style>@media (prefers-color-scheme: dark){a{}}@media(prefers-color-scheme:light){b{}}</style><p>(prefers-color-scheme: dark)</p><style media="(prefers-color-scheme: DARK)">c{}</style>';
  const dark = rewriteSchemes(html, 'dark');
  assert.equal(dark.changed, true);
  assert.equal(dark.html, `<style>@media (${SCHEME_TOKENS.dark[0]}){a{}}@media(${SCHEME_TOKENS.light[1]}){b{}}</style><p>(prefers-color-scheme: dark)</p><style media="(${SCHEME_TOKENS.dark[0]})">c{}</style>`);
  assert.match(rewriteSchemes(html, 'light').html, /^<style>@media \(max-width:0\.0001px\)\{a\{\}\}@media\(min-width:0\.0002px\)/);
  const none = rewriteSchemes('<style>a{color:red}</style><p>(prefers-color-scheme: dark)</p>', 'dark');
  assert.deepEqual(none, { html: '<style>a{color:red}</style><p>(prefers-color-scheme: dark)</p>', changed: false });
});

test('the rewrite is one bounded scan: many conditions and many unclosed style elements stay fast', () => {
  const many = '<style>' + '@media (prefers-color-scheme: dark){a{}}'.repeat(100_000) + '</style>';
  const unclosed = '<style>'.repeat(100_000) + 'x';
  const t0 = performance.now();
  assert.equal(rewriteSchemes(many, 'dark').changed, true);
  rewriteSchemes(unclosed, 'dark');
  assert.ok(performance.now() - t0 < 1500, `took ${performance.now() - t0} ms`);
});

test('test card and graph carry their own design: dark and light need no invert, and the page colour follows', () => {
  for (const f of ['test-card.html', 'herculaneum-graph.html']) {
    const html = read('examples', f);
    const dark = lookOf(html, 'dark'), light = lookOf(html, 'light');
    assert.equal(dark.invert, false, f);
    assert.equal(light.invert, false, f);
    assert.notEqual(dark.html, html, `${f} is rewritten`);
    assert.match(dark.html, /min-width:0\.0001px/);
  }
});

test('benchmark pages: light pages turn dark by invert, dark pages stay as made, and the shown colour is the filter\'s', () => {
  // bench 01 sets no background (light); 12 sets rgb(253, 246, 236); 30 sets rgb(5, 7, 15), as docbg.test.js reads from Chrome.
  const d01 = lookOf(BENCH('01-plain-note'), 'dark');
  assert.deepEqual([d01.invert, d01.bg], [true, 'rgb(0, 0, 0)']);
  const d12 = lookOf(BENCH('12-image-onepager'), 'dark');
  assert.equal(d12.invert, true);
  assert.equal(d12.bg, `rgb(${invertRgb([253, 246, 236]).join(', ')})`);
  assert.deepEqual([lookOf(BENCH('30-orbit-simulation'), 'dark').invert, lookOf(BENCH('30-orbit-simulation'), 'dark').bg], [false, 'rgb(5, 7, 15)']);
  const l30 = lookOf(BENCH('30-orbit-simulation'), 'light');
  assert.deepEqual([l30.invert, l30.bg], [true, `rgb(${invertRgb([5, 7, 15]).join(', ')})`]);
  assert.deepEqual([lookOf(BENCH('01-plain-note'), 'light').invert, lookOf(BENCH('01-plain-note'), null).invert], [false, false]);
  const asMade = { id: 'x', rev: 1, html: BENCH('12-image-onepager') };
  assert.equal(shownBackground(asMade, null), 'rgb(253, 246, 236)');
  assert.equal(shownBackground(asMade, 'light'), 'rgb(253, 246, 236)');
});

test('the frame: as made has no filter; an invert look carries the fixed style once; a bridge frame always carries it, switched off', () => {
  const html = BENCH('01-plain-note');
  const made = renderFrame(html, { look: null });
  assert.doesNotMatch(made, /herc-look/);
  const dark = renderFrame(html, { look: 'dark' });
  assert.equal(dark.split('id="herc-look"').length, 2);
  assert.ok(dark.includes(LOOK_STYLE));
  assert.doesNotMatch(dark, /id="herc-look"[^>]*media=/);
  const light = renderFrame(html, { look: 'light' });
  assert.doesNotMatch(light, /herc-look/, 'a page already light stays as made');
  const bridged = renderFrame(html, { bridge: true });
  assert.match(bridged, /<style id="herc-look" media="not all">/);
  assert.match(renderFrame(html, { bridge: true, look: 'dark' }), /<style id="herc-look" data-look="dark">/);
  assert.equal(renderFrame(html, { look: 'sepia' }), made, 'an unknown look is the document as made');
});

test('the invert style: screen only, pictures turn back, canvas and inline svg turn with the page', () => {
  assert.match(LOOK_STYLE, /^@media screen\{html\{filter:invert\(1\) hue-rotate\(180deg\)!important\}/);
  assert.match(LOOK_STYLE, /html img,html video,html \[style\*="background-image"\],html svg image\{filter:invert\(1\) hue-rotate\(180deg\)\}/);
  assert.doesNotMatch(LOOK_STYLE, /canvas|svg[,{]/, 'no rule turns a canvas or a whole svg back');
});

test('the link page: the display switch is beside the theme menu, and the frame address carries the look', () => {
  const d = { id: 'd1', title: 'T', html: BENCH('01-plain-note'), rev: 1 };
  const page = renderShared(d, { token: 'a'.repeat(24), nonce: 'n', look: 'dark' });
  assert.match(page, /<select class="thm" data-look-menu[^>]*><option value="">As made<\/option><option value="light">Light<\/option><option value="dark" selected>Dark<\/option><\/select>/);
  assert.ok(page.indexOf('data-look-menu') < page.indexOf('data-theme-menu'));
  assert.match(page, /src="\/s\/a{24}\/frame\?look=dark"/);
  assert.doesNotMatch(renderShared(d, { token: 'a'.repeat(24), nonce: 'n', look: '"><x' }), /frame\?look=/);
  assert.match(renderDoc(d, { id: 'u' }, { nonce: 'n', look: 'dark' }), /:root\.docbg\{--doc-bg:rgb\(0, 0, 0\)/);
});

test('over HTTP: the cookie and ?look= reach the frame, the policy headers do not change, and the stored document does not', async () => {
  const { server, base, signIn } = await boot();
  try {
    const me = await signIn('me@example.com');
    const html = BENCH('01-plain-note');
    const made = (await me.post('/api/docs', { title: 'Plain', html })).body;
    const stored = (await me.get(`/api/docs/${made.id}`)).body.html;
    const cookie = (await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: 'me@example.com' }) })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const get = (p, extra = '') => fetch(`${base}${p}`, { headers: { 'sec-fetch-dest': 'iframe', cookie: cookie + extra } });
    const plain = await get(`/frame/${made.id}`);
    const plainBody = await plain.text();
    assert.doesNotMatch(plainBody, /data-look=/);
    const viaCookie = await get(`/frame/${made.id}`, '; herc_look=dark');
    assert.match(await viaCookie.text(), /<style id="herc-look" data-look="dark">/);
    const viaParam = await get(`/frame/${made.id}?look=dark`);
    assert.match(await viaParam.text(), /data-look="dark"/);
    const garbage = await get(`/frame/${made.id}?look=%3Cscript%3E`, '; herc_look=dark');
    assert.doesNotMatch(await garbage.text(), /data-look=/, 'an address that names an unknown look shows the document as made');
    const same = (r, h) => r.headers.get(h).replace(/nonce-[^']*/, 'nonce-N');
    for (const h of ['content-security-policy', 'connection-allowlist', 'x-frame-options', 'vary', 'cache-control']) assert.equal(same(viaCookie, h), same(plain, h), h);
    assert.equal((await me.get(`/api/docs/${made.id}`)).body.html, stored, 'the stored document is untouched');
    assert.equal((await me.get(`/api/docs/${made.id}`)).body.rev, 1);

    // The link page: ?look= alone decides; the cookie does not reach the sealed frame.
    const { link } = (await me.post(`/api/docs/${made.id}/access`, { link: true })).body;
    const shared = (q, extra = '') => fetch(`${link}/frame${q}`, { headers: { 'sec-fetch-dest': 'iframe', cookie: extra } });
    const sharedDark = await shared('?look=dark');
    assert.match(await sharedDark.text(), /id="herc-look" data-look="dark"/);
    const sharedPlain = await shared('', 'herc_look=dark');
    assert.doesNotMatch(await sharedPlain.text(), /herc-look/);
    assert.equal(same(sharedDark, 'content-security-policy'), same(sharedPlain, 'content-security-policy'));
    assert.doesNotMatch(await (await shared('?look=' + 'x'.repeat(4000))).text(), /herc-look/);
    const page = await (await fetch(link, { headers: { cookie: 'herc_look=dark' } })).text();
    assert.match(page, /frame\?look=dark/);

    // Home tiles and the open-in-place read follow the look.
    const look = async (extra) => (await fetch(`${base}/api/docs/${made.id}/look`, { headers: { cookie: cookie + extra } })).json();
    assert.equal((await look('')).bg, null);
    assert.equal((await look('; herc_look=dark')).bg, 'rgb(0, 0, 0)');
    const home = await (await fetch(`${base}/`, { headers: { cookie: cookie + '; herc_look=dark' } })).text();
    assert.match(home, /"bg":"rgb\(0, 0, 0\)"/);
  } finally { server.close(); }
});
