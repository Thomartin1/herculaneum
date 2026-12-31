// Themes: the cookie picks one of four names (anything else is Automatic) and the server sets it on <html>; the look's files come from a fixed list
// (404 for .., encoded traversal and unlisted names); the markup keeps to classes and this server's own addresses; every text pair of the stylesheet reads at 4.5:1 or more.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { boot } from './helpers.js';
import { themeFrom, ASSETS } from '../src/web.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const all = (n, out = []) => { if (n.tagName) out.push(n); for (const c of n.childNodes ?? []) all(c, out); return out; };
const attr = (n, k) => n.attrs.find((a) => a.name === k)?.value;
const raw = (base, p) => new Promise((resolve, reject) => { // fetch would tidy `..` away before it left; this sends the path as written
  const u = new URL(base);
  http.get({ host: u.hostname, port: u.port, path: p, headers: { accept: '*/*' } }, (res) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(b).toString('utf8') })); }).on('error', reject);
});

test('only the four theme names are read from the cookie', () => {
  for (const t of ['auto', 'fresco-light', 'fresco-dark', 'minimal']) assert.equal(themeFrom(`a=1; herc_theme=${t}; b=2`), t);
  for (const bad of [undefined, '', 'herc_theme=', 'herc_theme=fresco', 'herc_theme=Minimal', 'herc_theme=minimal ', 'herc_theme="><script>x()</script>', 'xherc_theme=minimal']) assert.equal(themeFrom(bad), 'auto', String(bad));
});

test('pages: the server sets the cookie theme on <html>, an unknown value never reaches the markup, markup has no style attribute and no outside address', async () => {
  const s = await boot({ HERC_OPERATOR: 'Acme', HERC_CONTACT: 'x@acme.com' });
  try {
    const r0 = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'ana@example.com' }) });
    const session = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = await s.signIn('ana@example.com');
    const made = await me.post('/api/docs', { title: 'T', html: '<p>hi</p>' });
    const { link } = (await me.post(`/api/docs/${made.body.id}/access`, { link: true })).body;
    const pages = { home: ['/', 1], search: ['/?q=T', 1], viewer: [`/d/${made.body.id}`, 1], account: ['/account', 1], workspaces: ['/workspaces', 1], device: ['/device', 1],
      'sign-in': ['/login', 0], 'link confirm': ['/login/link', 0], share: [new URL(link).pathname, 0], terms: ['/terms', 0], privacy: ['/privacy', 0] };
    for (const [name, [p, signedIn]] of Object.entries(pages)) {
      const get = async (theme, look) => (await fetch(s.base + p, { headers: { cookie: [signedIn && session, theme && `herc_theme=${theme}`, look && `herc_look=${look}`].filter(Boolean).join('; ') } })).text();
      for (const t of ['auto', 'fresco-light', 'fresco-dark', 'minimal']) assert.match(await get(t), new RegExp(`^<!doctype html><html lang="en" data-theme="${t}">`), `${name} ${t}`);
      const evil = await get('"><script>evil()</script>');
      assert.match(evil, /^<!doctype html><html lang="en" data-theme="auto">/, name);
      assert.doesNotMatch(evil, /evil\(\)/, name);
      assert.match(await get(''), /data-theme="auto"/, `${name}: no cookie is Automatic`);
      const els = all(parse(await get('minimal')));
      assert.deepEqual(els.filter((n) => attr(n, 'style') !== undefined).map((n) => n.tagName), [], `${name}: a style attribute`);
      assert.deepEqual(all(parse(await get('minimal', 'dark'))).filter((n) => attr(n, 'style') !== undefined).map((n) => n.tagName), [], `${name}: a style attribute under a look`);
      for (const n of els) for (const a of n.attrs) if (['href', 'src', 'action', 'poster', 'srcset'].includes(a.name)) assert.doesNotMatch(a.value, /^(https?:)?\/\//i, `${name}: <${n.tagName} ${a.name}> names an outside address`);
      assert.ok(els.some((n) => n.tagName === 'link' && attr(n, 'rel') === 'stylesheet' && /^\/assets\/herculaneum\.css\?v=[0-9a-f]{10}$/.test(attr(n, 'href'))), `${name}: stylesheet`);
      assert.ok(els.some((n) => n.tagName === 'link' && attr(n, 'rel') === 'icon' && /^\/assets\/favicon\.svg/.test(attr(n, 'href'))), `${name}: favicon`);
      if (['home', 'viewer', 'account', 'share'].includes(name)) assert.ok(els.some((n) => ['select', 'button'].includes(n.tagName) && n.attrs.some((a) => a.name === 'data-theme-menu')), `${name}: theme menu`);
    }
    // The React pages' menu is a button that opens a list, named for the theme in force; the pages without React keep the select.
    const menu = all(parse(await (await fetch(`${s.base}/account`, { headers: { cookie: `${session}; herc_theme=fresco-dark` } })).text())).filter((n) => n.attrs.some((a) => a.name === 'data-theme-menu'));
    assert.equal(menu.length, 2, 'the header and Account both carry the menu');
    for (const m of menu) { assert.equal(m.tagName, 'button'); assert.equal(attr(m, 'aria-label'), 'Theme: Fresco dark'); }
    const css = ASSETS.get('/assets/herculaneum.css').body.toString();
    assert.doesNotMatch(css, /https?:|@import|\{\{/, 'the stylesheet names no outside address and no unfilled reference');
  } finally { s.close(); }
});

test('assets: the listed files with their type, long caching and nosniff; nothing else, not even by traversal', async () => {
  const s = await boot();
  try {
    const types = { 'herculaneum.css': 'text/css', 'theme.js': 'text/javascript', 'cinzel-600.woff2': 'font/woff2', 'grain-light.png': 'image/png', 'grain-dark.png': 'image/png', 'favicon.svg': 'image/svg+xml', 'app.js': 'text/javascript', 'runner.js': 'text/javascript' };
    assert.deepEqual([...ASSETS.keys()].sort(), Object.keys(types).map((n) => `/assets/${n}`).sort());
    for (const [name, type] of Object.entries(types)) {
      const r = await fetch(`${s.base}/assets/${name}?v=whatever`);
      assert.equal(r.status, 200, name); assert.match(r.headers.get('content-type'), new RegExp(`^${type.replace('+', '\\+')}`), name);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', name);
      assert.match(r.headers.get('cache-control'), /max-age=31536000.*immutable/, name);
      assert.equal(r.headers.get('set-cookie'), null, name);
      if (name !== 'herculaneum.css') assert.deepEqual(Buffer.from(await r.arrayBuffer()), fs.readFileSync(path.join(ROOT, name === 'app.js' || name === 'runner.js' ? 'dist' : 'web', name)), name);
    }
    const secret = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').slice(0, 40);
    for (const p of ['/assets/../package.json', '/assets/%2e%2e/package.json', '/assets/..%2fpackage.json', '/assets/%2E%2E%2Fpackage.json', '/assets/..%5cpackage.json', '/assets/../src/server.js', '/assets/herculaneum.css/', '/assets/herculaneum.css%00.png',
      '/assets/', '/assets', '/assets/nope.css', '/assets/Herculaneum.css', '/assets/FONTS.md', '/assets/%66avicon.svg', '/assets//etc/passwd', '/assets/..//..//etc/passwd']) {
      const r = await raw(s.base, p);
      assert.notEqual(r.status, 200, p); assert.ok(r.status === 404 || r.status === 302, `${p} answered ${r.status}`);
      assert.ok(!r.body.includes(secret) && !r.body.includes('createHandler'), `${p} leaked a file`);
    }
  } finally { s.close(); }
});

// ---- contrast ----
const css = fs.readFileSync(path.join(ROOT, 'web', 'herculaneum.css'), 'utf8');
const block = (selector) => {
  const at = css.indexOf(`${selector}{`);
  assert.ok(at >= 0, `rule ${selector}`);
  return Object.fromEntries([...css.slice(at + selector.length + 1, css.indexOf('}', at)).replace(/\burl\([^)]*\)/g, 'url').matchAll(/(--[\w-]+):([^;]+?)(?:;|$)/g)].map((m) => [m[1], m[2].trim()]));
};
const hex = (c) => { if (c.length === 4) c = `#${[...c.slice(1)].map((d) => d + d).join('')}`; return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); };
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (top, p, under) => top.map((v, i) => v * p + under[i] * (1 - p)); // color-mix(in srgb, top p%, transparent) laid over `under`
function grainMax(file) { // the strongest grain alpha, read from the tile itself
  const buf = fs.readFileSync(path.join(ROOT, 'web', file)); let at = 8; const idat = [];
  while (at < buf.length) { const len = buf.readUInt32BE(at); const type = buf.toString('ascii', at + 4, at + 8); if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len)); at += 12 + len; }
  const px = zlib.inflateSync(Buffer.concat(idat)); const row = 256 * 4 + 1; let max = 0;
  for (let y = 0; y < 256; y++) { assert.equal(px[y * row], 0); for (let x = 0; x < 256; x++) max = Math.max(max, px[y * row + 1 + x * 4 + 3]); }
  return [[px[1], px[2], px[3]], max / 255];
}

const base = block(':root');
const darkMinimal = block('@media(prefers-color-scheme:dark){:root');
const freLight = block(':root:not([data-theme=minimal])');
const freDark = block(':root[data-theme=fresco-dark]');
const autoDark = block('@media(prefers-color-scheme:dark){:root[data-theme=auto]');
const palettes = {
  'Minimal light': { ...base },
  'Minimal dark': { ...base, ...darkMinimal },
  'Fresco light': { ...base, ...freLight, grain: grainMax('grain-light.png') },
  'Fresco dark': { ...base, ...freLight, ...freDark, grain: grainMax('grain-dark.png') },
};

test('Automatic in a dark system is the Fresco dark palette', () => {
  const { 'color-scheme': _a, ...a } = autoDark; const { 'color-scheme': _b, ...b } = freDark;
  assert.deepEqual(a, b);
});

for (const [name, p] of Object.entries(palettes)) {
  test(`${name}: every text pair reads at 4.5:1 or more`, () => {
    const v = (k) => { let x = p[k]; while (x?.startsWith('var(')) x = p[x.slice(4, -1)]; assert.match(x, /^#([0-9a-f]{3}|[0-9a-f]{6})$/i, `${k} is ${x}`); return hex(x); };
    const bg = v('--bg'), surface = v('--surface'), acc = v('--acc');
    const dragTint = Number(css.match(/\.drop\.over\{[^}]*var\(--acc\) (\d+)%/)[1]) / 100; // the tint the upload box takes while a file is dragged over it
    const grainBg = p.grain ? mix(p.grain[0], p.grain[1], bg) : bg; // plaster grain tints the background it sits on
    const pairs = {
      'ink on bg': [v('--ink'), bg], 'ink on grain': [v('--ink'), grainBg], 'ink on card': [v('--ink'), surface], 'muted on bg': [v('--muted'), bg], 'muted on grain': [v('--muted'), grainBg], 'muted on card': [v('--muted'), surface],
      'heading accent on bg': [v('--acc-t'), bg], 'heading accent on grain': [v('--acc-t'), grainBg], 'accent on card': [v('--acc-t'), surface], 'button': [v('--acc-ink'), acc], 'header band': [v('--head-ink'), p['--head-bg'] === 'transparent' ? bg : v('--head-bg')],
      'deleted': [v('--del-ink'), v('--del-bg')], 'inserted': [v('--ins-ink'), v('--ins-bg')], 'ink in a field': [v('--ink'), p['--input-bg'] === 'transparent' ? bg : v('--input-bg')],
      'ink on banner': [v('--ink'), mix(acc, 0.14, bg)], 'tagged name on card': [v('--acc-t'), mix(acc, 0.12, surface)],
      'muted on drag-over': [v('--muted'), mix(acc, dragTint, grainBg)], 'ink on drag-over': [v('--ink'), mix(acc, dragTint, grainBg)],
    };
    for (const k of ['--warn', '--bad', '--ok']) { pairs[`${k} on bg`] = [v(k), bg]; pairs[`${k} on card`] = [v(k), surface]; pairs[`${k} on grain`] = [v(k), grainBg]; }
    if (/^#/.test(p['--link'])) pairs['link'] = [v('--link'), bg];
    // The delete buttons (a document's delete card, Account > Delete my account) write in this colour on a card or on the page.
    const danger = css.match(/button\.danger\{(?:[^}]*;)?color:([^;}]+)/);
    assert.ok(danger, 'button.danger sets a colour');
    const dangerInk = danger[1].startsWith('var(') ? v(danger[1].slice(4, -1)) : hex(danger[1]);
    pairs['delete button on bg'] = [dangerInk, bg]; pairs['delete button on card'] = [dangerInk, surface]; pairs['delete button on grain'] = [dangerInk, grainBg];
    // The line above a document that has scripts (they run as written in Chrome and in the runner elsewhere): ink on a grey tint over the page.
    const note = css.match(/\.scriptnote\{[^}]*background:#([0-9a-f]{3})([0-9a-f])[;}]/i);
    assert.ok(note, '.scriptnote sets a #rgba background');
    pairs['ink on script note'] = [v('--ink'), mix(hex(`#${note[1]}`), parseInt(note[2], 16) / 15, grainBg)];
    for (const [k, [f, b]] of Object.entries(pairs)) assert.ok(ratio(f, b) >= 4.5, `${name}: ${k} reads ${ratio(f, b).toFixed(2)}:1`);
  });
}
