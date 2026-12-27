// The viewer takes the open document's background (React move, document colour): the server's reading of the document's text,
// and the colours the browser's own frame may report. The expected colours are what Google Chrome computed for <html>, else <body>,
// when each benchmark page was loaded with the network blocked (13 of the 29 pages set their own).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { docBackground, headBackground } from '../src/docbg.js';
import { parseRgb, acceptBackground, surround } from '../app/colour.js';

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

// WCAG 2.x contrast written out here, so a mistake in the code's own contrast() cannot hide behind itself.
const channel = (n) => { const x = n / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('on every document colour of a coarse grid, each text colour reads at 4.5:1 on the page and on the panel it sits on', () => {
  const steps = [0, 51, 102, 128, 147, 153, 204, 255];
  const extra = Object.values(CHROME).map(parseRgb);
  const colours = extra.concat(steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => [r, g, b]))));
  for (const c of colours) {
    const s = surround(c), panel = parseRgb(s.panel);
    const on = { page: c, panel };
    assert.ok(ratio(c, parseRgb(s.ink)) >= 4.5, `${c} ink on page`);
    assert.ok(ratio(panel, parseRgb(s.ink)) >= 4.5, `${c} ink on panel`);
    for (const k of ['muted', 'accT', 'warn', 'bad', 'ok']) for (const [where, bg] of Object.entries(on)) assert.ok(ratio(bg, parseRgb(s[k])) >= 4.5, `${c} ${k} on ${where}`);
  }
});

// A document is text anyone can upload and the server reads it on every request for its page, on its one thread: no shape of text may take long.
test('crafted pages are read in bounded time, whatever they repeat', () => {
  const big = 5_000_000, n = 390_000;
  const crafted = {
    semicolons: `<style>body{${';'.repeat(n)}}</style>`,
    unclosedComments: `<style>${'/*'.repeat(n / 2)}body{background:#fff}</style>`,
    atRulesWithoutBlocks: `<style>${'@a;'.repeat(n / 3)}</style>`,
    braces: `<style>${'a{'.repeat(n / 2)}</style>`,
    nestedMedia: `<style>${'@media screen{'.repeat(n / 14)}</style>`,
    commas: `<style>body{background:${'red,'.repeat(450)}}</style>`.repeat(800),
    inlineStyle: `<body style="${';'.repeat(big)}">`,
    inlineParens: `<body style="background:${'('.repeat(big)}">`,
    spaces: `<style>${' '.repeat(n)}body{background:red}</style>`,
    deepNesting: '<div>'.repeat(big / 5),
    plainBig: 'x'.repeat(big),
  };
  for (const [name, html] of Object.entries(crafted)) {
    const t = performance.now(); docBackground(html); const took = performance.now() - t;
    assert.ok(took < 1500, `${name} took ${Math.round(took)} ms`);
  }
});

test('a revision is read once: the second request for the same document and revision does not read the text again', () => {
  const d = { id: 'dcache', rev: 3, html: '<body style="background:#123456">' };
  assert.equal(headBackground(d), 'rgb(18, 52, 86)');
  d.html = '<body style="background:#fedcba">'; // the cache is keyed by revision: a changed text at the same revision is not read again
  assert.equal(headBackground(d), 'rgb(18, 52, 86)');
  assert.equal(headBackground({ ...d, rev: 4 }), 'rgb(254, 220, 186)');
});
