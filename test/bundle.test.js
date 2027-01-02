// The React pages ship as one bundle the page policy admits as it is: no eval, no new Function, and a size that stays in view.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { renderDoc } from '../src/ui.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(ROOT, 'dist', 'app.js'), 'utf8');

test('the bundle needs no eval, so the page policy (script-src with a nonce only) never has to admit one', () => {
  assert.doesNotMatch(bundle, /\beval\s*\(/);
  assert.doesNotMatch(bundle, /new\s+Function\s*\(/);
});

// 110 KB was the plan card's figure for React and Motion alone; the motions add Motion's layout and drag features, the palette, the dialogs and the page menus that delete a page.
test('the bundle stays under 172 KB compressed', () => {
  const gzip = zlib.gzipSync(bundle, { level: 9 }).length;
  assert.ok(gzip < 172 * 1024, `the bundle is ${gzip} bytes gzip`);
});

test('a coloured document\'s page carries the colour as one integers-only rule, and no style attribute, handler or dangerous markup', () => {
  const html = renderDoc({ id: 'd1', title: 'T', html: '<style>body{background:#102030}</style><p>x</p>' }, { name: 'A', id: 'u' }, { nonce: 'n' });
  assert.match(html, /<html [^>]*class="docbg"/);
  const rule = /<style>([^<]*)<\/style>/.exec(html)[1];
  assert.match(rule, /^:root\.docbg\{(--doc-[a-z-]+:rgb\(\d{1,3}, \d{1,3}, \d{1,3}\);?)+\}$/);
  const walk = (n, out = []) => { if (n.tagName) out.push(n); (n.childNodes || []).forEach((c) => walk(c, out)); return out; };
  for (const n of walk(parse(html))) assert.deepEqual(n.attrs.filter((a) => a.name === 'style' || /^on/i.test(a.name)), [], n.tagName);
});
