// Pages are untrusted text of up to 5 MB, and their elements may nest far deeper than the call stack reaches: the checks on a proposal
// threw a RangeError for a page of 6,000 nested divs, and uploading one of 3,000 failed, so a page's author could make every review of
// the page fail. Each walk over a parsed page keeps its own stack: these tests read pages nested 50,000 levels deep (550 KB) with what
// the walk must find at the bottom. A page stored from now on nests no deeper than browsers build pages (MAX_NESTING).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import { migrateLegacy } from '../src/migrate.js';
import { activeParts, activeChanges, touchesActive } from '../src/active.js';
import { refusal, scriptCount, opsAddScript } from '../src/scan.js';
import { parseDoc, assignIds, indexBlocks, textOf, blockAncestors, isLeaf, blocksIn } from '../src/blocks.js';
import { inspect } from '../src/upload.js';
import { stripHintLinks, hasScripts } from '../src/ui.js';
import { pageText } from '../src/varro/visuals/datacheck.js';
import { htmlTexts } from '../src/varro/visuals/index.js';
import { figuresIn } from '../src/varro/visuals/guard.js';
import { scriptProblem } from '../src/varro/validator.js';

const DEPTH = 50_000;
const nest = (inner, depth = DEPTH) => '<div>'.repeat(depth) + inner + '</div>'.repeat(depth);
const HTML_NS = 'http://www.w3.org/1999/xhtml';

test('the active-part checks read a page nested 50,000 levels deep down to its bottom, and shadow-root templates or SVG scripts nested 25,000 deep', () => {
  const before = nest('<p>Plain text.</p>');
  const after = nest('<p>Plain text. <a href="/x">More</a></p>');
  assert.deepEqual(activeParts(after), [JSON.stringify([null, HTML_NS, 'a', '', 'href', '/x'])]);
  assert.equal(touchesActive(before, after), true);
  assert.equal(touchesActive(before, before), false);
  assert.deepEqual(activeChanges(before, nest('<p>Plain text.</p><script>count = 1</script>')), { colours: false, styles: false, script: true, links: false });
  const shadows = (href) => '<div><template shadowrootmode="open">'.repeat(25_000) + `<a href="${href}">More</a>` + '</template></div>'.repeat(25_000);
  const started = Date.now();
  assert.equal(activeParts(shadows('/x')).length, 1);
  assert.equal(touchesActive(shadows('/x'), shadows('/y')), true);
  assert.ok(Date.now() - started < 5000, `nested shadow-root templates took ${Date.now() - started} ms`);
  // Inside <svg> a script may hold another script: each is one part, keyed without copying the markup of the scripts inside it.
  const scripts = (last) => `<svg>${'<script>count++;'.repeat(25_000)}${last}${'</script>'.repeat(25_000)}</svg>`;
  const from = Date.now();
  assert.equal(activeParts(scripts('count = 0;')).length, 25_000);
  assert.equal(touchesActive(scripts('count = 0;'), scripts('count = 1;')), true);
  assert.ok(Date.now() - from < 5000, `nested SVG scripts took ${Date.now() - from} ms`);
});

test('the refusal and the script count read a page nested 50,000 levels deep', () => {
  assert.equal(refusal(nest('<p>Text.</p>'), nest('<p>Text.</p><iframe></iframe>')), 'the edit adds a <iframe> element; a proposal may never add one');
  assert.equal(scriptCount(nest('<script>count = 1</script>')), 1);
  assert.equal(opsAddScript([{ op: 'replace', block: 'b1', html: nest('<script>count = 1</script>') }]), true);
});

test('the block walks read a page nested 50,000 levels deep', () => {
  const doc = parseDoc(`<p>Top.</p>${nest('<p>Bottom line.</p>')}`);
  // The top paragraph is b1, the divs b2 to b50001 and the bottom paragraph b50002, numbered in document order.
  assert.equal(assignIds(doc.root, 1).nextId, DEPTH + 3);
  const index = indexBlocks(doc.root);
  const bottom = index.get(`b${DEPTH + 2}`);
  assert.equal(textOf(bottom), 'Bottom line.');
  assert.equal(textOf(doc.root), 'Top.Bottom line.');
  assert.equal(blockAncestors(bottom).length, DEPTH);
  assert.equal(blockAncestors(bottom)[0], index.get(`b${DEPTH + 1}`), 'nearest first');
  assert.equal(isLeaf(bottom), true);
  assert.equal(isLeaf(index.get('b2')), false);
  assert.equal(blocksIn(index.get('b2')).length, DEPTH);
});

test('the upload check reads a page nested 50,000 levels deep: its title and outside script at the bottom', () => {
  assert.deepEqual(inspect(nest('<title>Deep report</title><script src="https://cdn.example/app.js"></script>'), 'deep.html'),
    { title: 'Deep report', external: { script: ['https://cdn.example/app.js'], style: [], image: [], other: [] }, more: 0 });
});

test('the frame\'s hint-link strip and script check read a page nested 50,000 levels deep', () => {
  const out = stripHintLinks(nest('<link rel="preload" href="https://cdn.example/font.woff2"><p>Text.</p>'));
  assert.equal(out.includes('<link'), false);
  assert.equal(out.includes('<div><p>Text.</p></div>'), true);
  assert.equal(hasScripts(nest('<p onclick="go()">Text.</p>')), true);
  assert.equal(hasScripts(nest("<p>Set the page's onload = handler last.</p>")), false, 'text that reads like a handler is not one');
});

test('the editor\'s checks read a page nested 50,000 levels deep: its text, its figures and its scripts', async () => {
  assert.equal(pageText(nest('<p>Revenue was 12 million.</p>')).includes('Revenue was 12 million.'), true);
  assert.equal(htmlTexts(nest('<p>Shown text.</p>')), 'Shown text.');
  assert.deepEqual(figuresIn(nest('<figure data-herc-visual="sales"></figure>')).map((f) => f.ref), ['sales']);
  assert.match(await scriptProblem(nest('<p>x</p>'), nest('<p>x</p><script>var total = ;</script>')), /^the script n0 no longer parses: /);
});

test('a page may nest elements as deep as browsers build them, 512 levels, and no deeper', () => {
  const e = new Engine({ store: new SqliteStore(':memory:') });
  const create = (html) => e.createDoc({ title: 'Deep', html, owner: 'ana' });
  // Written without <html>, a page's top elements sit inside <html> and <body>, at level 3: 509 divs put the paragraph at 512.
  assert.ok(create(nest('<p>Deepest.</p>', 509)).id);
  assert.throws(() => create(nest('<p>Deepest.</p>', 510)),
    { code: 'invalid', message: 'this page nests elements 513 levels deep; a page may nest them at most 512 levels deep, as deep as browsers build them' });
  assert.ok(create(`<!doctype html><html><body>${nest('<p>Deepest.</p>', 509)}</body></html>`).id);
  assert.throws(() => create(`<!doctype html><html><body>${nest('<p>Deepest.</p>', 510)}</body></html>`), { code: 'invalid', message: /513 levels deep/ });
  // A template's content counts on from its template, as the parser builds it.
  assert.ok(create(`<template>${nest('<p>Deepest.</p>', 508)}</template>`).id);
  assert.throws(() => create(`<template>${nest('<p>Deepest.</p>', 509)}</template>`), { code: 'invalid', message: /513 levels deep/ });
  assert.throws(() => create(nest('<p>Deepest.</p>')), { code: 'invalid', message: /50003 levels deep/ });
});

test('an edit may not nest a page deeper than 512 levels', () => {
  const e = new Engine({ store: new SqliteStore(':memory:') });
  const d = e.createDoc({ title: 'Report', html: '<p>Top.</p>', owner: 'ana' });
  const insert = (depth) => e.directEdit({ docId: d.id, user: 'ana', ops: [{ op: 'insert', after: 'b1', html: nest('x', depth) }] });
  assert.deepEqual(insert(511), { ok: false, reason: 'invalid', block: undefined,
    message: 'this page nests elements 513 levels deep; a page may nest them at most 512 levels deep, as deep as browsers build them' });
  assert.equal(insert(510).ok, true);
  // The inserted divs are b2 to b511; the deepest, b511, sits at level 512.
  assert.equal(e.directEdit({ docId: d.id, user: 'ana', ops: [{ op: 'replace', block: 'b511', html: '<b><i>x</i></b>' }] }).message,
    'this page nests elements 514 levels deep; a page may nest them at most 512 levels deep, as deep as browsers build them', 'inline markup counts too');
});

test('a page stored nested deeper than 512 levels before the limit keeps its history and stays editable, no deeper than it is', () => {
  // Before the limit a page nested 3,000 levels could be created and edited; one nested 6,000 could not.
  const deepDivs = Array.from({ length: 3000 }, (_, i) => `<div data-b="b${i + 2}">`).join('') + 'Deep.' + '</div>'.repeat(3000);
  const html2 = `<p data-b="b1">Top.</p>${deepDivs}`, html3 = `<p data-b="b1">Top, revised.</p>${deepDivs}`;
  const meta = Object.fromEntries(Array.from({ length: 3001 }, (_, i) => [`b${i + 1}`, { v: 1, sv: 1, f: 1 }]));
  const store = new SqliteStore(':memory:');
  migrateLegacy(store, { docs: { d1: { id: 'd1', title: 'Legacy', html: html3, meta, nextId: 3002, members: { ana: { role: 'owner' } }, revisions: [
    { rev: 1, at: 1, author: 'ana', source: 'create', ops: [], html: '<p data-b="b1">Top.</p>' },
    { rev: 2, at: 2, author: 'ana', source: 'direct', ops: [{ op: 'insert', after: 'b1', html: nest('Deep.', 3000) }], changes: [], html: html2 },
    { rev: 3, at: 3, author: 'ana', source: 'direct', ops: [{ op: 'replace', block: 'b1', html: 'Top, revised.' }], changes: [], html: html3 },
  ] } }, counters: { doc: 1 } });
  const e = new Engine({ store });
  assert.equal(e.at('d1', 2), html2);
  assert.deepEqual(e.verify('d1').problems, [], 'the revision that nested it 3,002 levels deep still replays');
  assert.equal(e.directEdit({ docId: 'd1', user: 'ana', ops: [{ op: 'replace', block: 'b1', html: 'Top, once more.' }] }).ok, true);
  assert.equal(e.directEdit({ docId: 'd1', user: 'ana', ops: [{ op: 'insert', after: 'b1', html: nest('x', 3000) }] }).ok, true, 'as deep as it is');
  assert.equal(e.directEdit({ docId: 'd1', user: 'ana', ops: [{ op: 'insert', after: 'b1', html: nest('x', 3001) }] }).message,
    'this change nests elements 3003 levels deep, deeper than the page already does (3002)');
});
