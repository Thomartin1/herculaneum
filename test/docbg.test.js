// The viewer takes the open document's background (React move, document colour): the server's reading of the document's text,
// and the colours the browser's own frame may report. The expected colours are what Google Chrome computed for <html>, else <body>,
// when each benchmark page was loaded with the network blocked (14 of the 29 pages set their own).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { docBackground } from '../src/docbg.js';
import { parseRgb, acceptBackground, surround, contrast } from '../dist/ssr.mjs';

const CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bench', 'corpus');
const CHROME = {
  '05-animated-explainer': 'rgb(15, 23, 42)', '07-slide-deck': 'rgb(17, 17, 17)', '12-image-onepager': 'rgb(253, 246, 236)', '14-legacy-email': 'rgb(238, 238, 238)',
  '17-kanban-board': 'rgb(233, 237, 242)', '18-canvas-game': 'rgb(11, 15, 20)', '21-control-room-app': 'rgb(14, 17, 22)', '22-scroll-story': 'rgb(11, 16, 38)',
  '23-chartjs-report': 'rgb(251, 250, 247)', '28-recipe-scaler': 'rgb(251, 246, 236)', '29-trip-itinerary': 'rgb(245, 239, 227)', '30-orbit-simulation': 'rgb(5, 7, 15)',
  '31-vue-library-catalogue': 'rgb(247, 243, 234)',
};
const pages = fs.readdirSync(CORPUS).filter((d) => fs.existsSync(path.join(CORPUS, d, 'doc.html'))).sort();
const read = (d) => fs.readFileSync(path.join(CORPUS, d, 'doc.html'), 'utf8');

test('the reader gives Chrome\'s colour on every benchmark page, and nothing where a page sets none', () => {
  assert.equal(pages.length, 29);
  for (const d of pages) assert.equal(docBackground(read(d)), CHROME[d] ?? null, d);
});

test('print rules are skipped and the bgcolor attribute is read', () => {
  assert.equal(docBackground('<style>@media print{body{background:#000}}body{background:#fefefe}</style><p>x'), 'rgb(254, 254, 254)');
  assert.equal(docBackground('<style media="print">body{background:#000}</style><p>x'), null);
  assert.equal(docBackground('<body bgcolor="#eeeeee"><p>x'), 'rgb(238, 238, 238)');
  assert.equal(docBackground('<body bgcolor="#eeeeee" style="background:#102030"><p>x'), 'rgb(16, 32, 48)');
});

test('html wins over body, a translucent or unreadable colour reads as none, and a variable is followed', () => {
  assert.equal(docBackground('<style>html{background:#010203}body{background:#fff}</style>'), 'rgb(1, 2, 3)');
  assert.equal(docBackground('<style>html{background:#fff}body{background:#000}</style>'), 'rgb(255, 255, 255)');
  assert.equal(docBackground('<style>body{background:rgba(0,0,0,.5)}</style>'), null);
  assert.equal(docBackground('<style>body{background:linear-gradient(red,blue)}</style>'), null);
  assert.equal(docBackground('<style>body{background:color-mix(in srgb,red,blue)}</style>'), null);
  assert.equal(docBackground('<style>:root{--paper:#fdf6ec}body{background:var(--paper)}</style>'), 'rgb(253, 246, 236)');
  assert.equal(docBackground('<style>body{background:#111 !important}</style><body style="background:#fff">'), 'rgb(17, 17, 17)');
  assert.equal(docBackground(undefined), null);
});

test('the viewer accepts only rgb(n, n, n) from its frame and refuses everything else', () => {
  assert.deepEqual(parseRgb('rgb(15, 23, 42)'), [15, 23, 42]);
  for (const bad of ['rgb(300, 0, 0)', 'rgba(0, 0, 0, 0.5)', 'rgb(1,2,3)', 'url(https://evil.example/x)', 'rgb(1, 2, 3); position:fixed', 'red', '#fff', 7, {}, ['rgb(1, 2, 3)'], undefined]) {
    const calls = [];
    const root = { classList: { add: (c) => calls.push(['add', c]), remove: (c) => calls.push(['remove', c]) }, style: { setProperty: (k, v) => calls.push([k, v]) } };
    assert.equal(acceptBackground(bad, root), false, String(bad));
    assert.deepEqual(calls, [], `${String(bad)} changed the page`);
  }
});

test('whatever the document\'s colour, the ink on it keeps 4.5:1 or more, as do the quieter ink and the accent, warning, error and ok text', () => {
  const colours = Object.values(CHROME).concat(['rgb(128, 128, 128)', 'rgb(120, 120, 120)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(200, 60, 60)']);
  for (const c of colours) {
    const s = surround(parseRgb(c));
    assert.ok(contrast(parseRgb(c), parseRgb(s.ink)) >= 4.5, `${c} ink`);
    assert.ok(contrast(parseRgb(c), parseRgb(s.muted)) >= 4.5, `${c} muted`);
    assert.ok(contrast(parseRgb(s.panel), parseRgb(s.ink)) >= 4.5, `${c} panel`);
    for (const k of ['accT', 'warn', 'bad', 'ok']) for (const on of [c, s.panel]) assert.ok(contrast(parseRgb(on), parseRgb(s[k])) >= 4.5, `${c} ${k} on ${on}`);
  }
});
