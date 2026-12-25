import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine.js';

const CARDS = `<div class="grid"><div class="card" id="c1"><h3>One</h3><p>Hello <b>bold</b> <a href="/x">link</a></p><img src="a.png" alt=""><button class="buy">Buy</button></div>
<div class="card" id="c2"><h3>Two</h3><p>World</p></div></div>
<my-widget data-x="1">custom</my-widget><svg viewBox="0 0 10 10"><circle r="3"/></svg>`;

function setup(html = CARDS) {
  const e = new Engine();
  const d = e.createDoc({ title: 'T', html, owner: 'o' });
  e.addMember(d.id, 'ed', 'editor');
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  return { e, id: d.id, h: () => e.doc(d.id).html };
}
const idOf = (h, re) => { const m = re.exec(h); assert.ok(m, `no match ${re} in ${h}`); return m[1]; };

test('any element is addressable: divs, custom elements, images, buttons, svg; inline tags and svg internals are not', () => {
  const { h } = setup();
  for (const re of [/<div class="grid" data-b="b\d+">/, /<div class="card" id="c1" data-b="b\d+">/, /<my-widget data-x="1" data-b="b\d+">/,
    /<img src="a.png" alt="" data-b="b\d+">/, /<button class="buy" data-b="b\d+">/, /<svg viewBox="0 0 10 10" data-b="b\d+">/]) assert.match(h(), re);
  assert.doesNotMatch(h(), /<b data-b|<a href="\/x" data-b|<circle[^>]*data-b/);
});

test('a card can be edited, duplicated and deleted as a whole, and its inner text patched', () => {
  const { e, id, h } = setup();
  const card2 = idOf(h(), /<div class="card" id="c2" data-b="(b\d+)">/);
  const p1 = idOf(h(), /<p data-b="(b\d+)">Hello/);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'replace', block: p1, html: 'Hello <i>there</i>' }] }).ok);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'insert', after: card2, html: '<div class="card"><h3>Three</h3><p>New</p></div>' }] }).ok);
  assert.match(h(), /<h3 data-b="b\d+">Three<\/h3>/);
  const btn = idOf(h(), /<button class="buy" data-b="(b\d+)">/);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'patch', block: btn, find: 'Buy', replace: 'Buy now' }] }).ok);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'delete', block: card2 }] }).ok);
  assert.doesNotMatch(h(), /id="c2"/);
  assert.match(h(), /Buy now/);
});

test('formatting a div (attr) does not stale a wording proposal on the same div', () => {
  const { e, id, h } = setup();
  const btn = idOf(h(), /<button class="buy" data-b="(b\d+)">/);
  const word = e.propose({ docId: id, author: 'claude', requester: 'ed', intent: 'reword', ops: [{ op: 'replace', block: btn, html: 'Add to cart' }] }).proposal;
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'attr', block: btn, set: { class: 'buy big' } }] }).ok);
  assert.ok(e.freshness(word.id).clean);
  assert.ok(e.accept(word.id, 'o').ok);
  assert.match(h(), /<button class="buy big" data-b="b\d+">Add to cart<\/button>/);
});

test('replace on a void element is refused; use attr', () => {
  const { e, id, h } = setup();
  const img = idOf(h(), /<img src="a.png" alt="" data-b="(b\d+)">/);
  assert.equal(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'replace', block: img, html: 'x' }] }).reason, 'invalid');
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'attr', block: img, set: { alt: 'A picture' } }] }).ok);
  assert.match(h(), /alt="A picture"/);
});

test('svg: the element is addressable and its markup can be replaced; style and script parts stay addressable', () => {
  const { e, id, h } = setup('<style>p{color:red}</style><svg viewBox="0 0 4 4"><circle r="1"/></svg><script>var a = 1;</script>');
  const svg = idOf(h(), /<svg viewBox="0 0 4 4" data-b="(b\d+)">/);
  const style = idOf(h(), /<style data-b="(b\d+)">/);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'replace', block: svg, html: '<circle r="2"/><rect width="1" height="1"/>' }] }).ok);
  assert.match(h(), /<rect width="1" height="1">/);
  assert.ok(e.directEdit({ docId: id, user: 'ed', ops: [{ op: 'patch', block: style, find: 'red', replace: 'blue' }] }).ok);
});

test('a full HTML page: head stays untouched (style is still a part), body content is addressed', () => {
  const { h } = setup('<!doctype html><html><head><title>T</title><style>p{color:red}</style></head><body><main><p>Hi</p></main></body></html>');
  assert.match(h(), /<main data-b="b\d+"><p data-b="b\d+">Hi<\/p><\/main>/);
  assert.match(h(), /<style data-b="b\d+">/);
  assert.doesNotMatch(h(), /<(title|head|body|html)[^>]* data-b/);
});

test('a document saved under the old addressing rules is reindexed as one audited revision, and history still verifies', () => {
  const { e, id } = setup('<div class="x"><p>one</p></div>');
  const before = e.doc(id).rev;
  // Emulate an old save: the div had no id.
  e.doc(id).html = e.doc(id).html.replace(/<div class="x" data-b="b\d+">/, '<div class="x">');
  delete e.doc(id).meta.b1;
  const r = e.reindexDoc(id);
  assert.equal(r.added, 1);
  assert.equal(e.doc(id).rev, before + 1);
  assert.match(e.doc(id).html, /<div class="x" data-b="b\d+"><p data-b="b2">one<\/p><\/div>/);
  assert.equal(e.reindexDoc(id).added, 0, 'idempotent');
  assert.equal(e.doc(id).rev, before + 1, 'no second revision');
  assert.equal(e.history(id).at(-1).source, 'reindex');
  assert.equal(e.verify(id).ok, true);
});

test('default policy lets editors approve structural changes', () => {
  const { e, id, h } = setup();
  const card = idOf(h(), /<div class="card" id="c2" data-b="(b\d+)">/);
  const p = e.propose({ docId: id, author: 'claude', intent: 'drop card two', ops: [{ op: 'delete', block: card }] }).proposal;
  assert.ok(e.accept(p.id, 'ed').ok);
});
