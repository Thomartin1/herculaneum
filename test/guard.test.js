// The runner's guard (runner/guard.js) is the only code that changes a sealed frame's real page for a document's scripts.
// The rules come from the brief of the script runner (decision 0036): an allowlist of elements, attributes and addresses, and no markup parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { makeGuard } from '../runner/guard.js';

/** A frame page with one mirrored body (id 2) and the guard over it, as the runner builds them before the document's code runs. */
function setup(markup = '<p id="kept">kept</p>') {
  const { document } = parseHTML(`<!doctype html><html><head></head><body>${markup}</body></html>`);
  const log = [];
  const g = makeGuard(document, { foreign: () => false, log: (what, why) => log.push(`${what}: ${why}`) });
  g.snapshot();
  const body = document.body;
  return { document, g, log, bodyId: g.ids.get(body) };
}
const NS = { html: 0, svg: 1, math: 2 };
const make = (g, bodyId, ns, tag, id = 100) => { g.apply([['create', id, NS[ns], tag], ['children', bodyId, [...[...g.nodes.entries()].filter(([k, n]) => n && n.parentNode === g.nodes.get(bodyId)).map(([k]) => k), id]]]); return g.nodes.get(id); };

const REFUSED_ELEMENTS = [
  ['html', 'script'], ['html', 'link'], ['html', 'meta'], ['html', 'base'], ['html', 'iframe'], ['html', 'frame'], ['html', 'frameset'], ['html', 'object'], ['html', 'embed'],
  ['html', 'form'], ['html', 'noscript'],
  ['svg', 'a'], ['svg', 'script'], ['svg', 'foreignObject'], ['svg', 'image'], ['svg', 'animate'], ['svg', 'feImage'],
  ['math', 'annotation-xml'], ['math', 'maction'],
];
for (const [ns, tag] of REFUSED_ELEMENTS) {
  test(`the guard never makes a <${tag}> in the ${ns} namespace`, () => {
    const { g, bodyId, document } = setup();
    g.apply([['create', 100, NS[ns], tag], ['children', bodyId, [100]]]);
    assert.equal(document.body.querySelector(tag), null, 'nothing of that name reaches the page');
    assert.equal([...document.querySelectorAll('*')].filter((e) => e.localName.toLowerCase() === tag.toLowerCase() && e.namespaceURI !== 'http://www.w3.org/1999/xhtml').length, 0);
    assert.match(g.refusals.join('\n'), /create/);
  });
}

test('the guard never parses markup: a tag name or a text that holds markup stays what it is', () => {
  const { g, bodyId, document } = setup();
  g.apply([['create', 100, 0, 'img src=x onerror=alert(1)'], ['text', 101, '<img src=x onerror=alert(1)>'], ['create', 102, 0, 'div'], ['children', 102, [101]], ['children', bodyId, [102]]]);
  assert.equal(document.querySelector('img'), null);
  assert.equal(document.querySelector('div').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(document.querySelector('div').children.length, 0);
});

const REFUSED_ATTRIBUTES = [
  ['div', 'onclick', 'x()'], ['img', 'onerror', 'x()'], ['body', 'onload', 'x()'], ['a', 'href', 'javascript:alert(1)'], ['a', 'href', ' JaVa\tScRiPt:alert(1)'], ['div', 'srcdoc', '<p>'],
  ['a', 'rel', 'noopener'], ['a', 'ping', 'https://example.test/'], ['button', 'formaction', 'https://example.test/'], ['button', 'action', 'https://example.test/'],
  ['a', 'target', '_top'], ['div', 'nonce', 'abc'], ['div', 'is', 'x-thing'], ['img', 'srcset', 'https://example.test/a.png 2x'],
  ['a', 'href', 'https://example.test/'], ['a', 'href', '//example.test/'], ['img', 'src', 'https://example.test/a.png'], ['img', 'src', '/frame/d1'],
  ['img', 'src', 'data:text/html,<script>alert(1)</script>'], ['div', 'style', 'background:url(https://example.test/a.png)'], ['div', 'style', 'background:u\\72l(//example.test/a.png)'],
  ['div', 'style', 'background:image-set("https://example.test/a.png" 1x)'], ['div', 'style', '@import "https://example.test/a.css"'], ['input', 'type', 'image'],
];
for (const [tag, name, value] of REFUSED_ATTRIBUTES) {
  test(`<${tag} ${name}="${value.slice(0, 40)}"> is refused`, () => {
    const { g, bodyId } = setup();
    const el = tag === 'body' ? g.nodes.get(bodyId) : make(g, bodyId, 'html', tag);
    g.apply([['attr', g.ids.get(el), name, value]]);
    assert.equal(el.getAttribute(name), null);
    assert.equal(g.refusals.length, 1, g.refusals.join('\n'));
  });
}

const ALLOWED_ATTRIBUTES = [
  ['a', 'href', '#section-2'], ['img', 'src', 'data:image/png;base64,iVBORw0KGgo='], ['div', 'class', 'card wide'], ['div', 'data-b', 'b4'], ['div', 'aria-label', 'x'],
  ['div', 'style', 'color:red;background:url(#grad)'], ['input', 'type', 'range'], ['input', 'value', '7'],
];
for (const [tag, name, value] of ALLOWED_ATTRIBUTES) {
  test(`<${tag} ${name}="${value.slice(0, 40)}"> is applied`, () => {
    const { g, bodyId } = setup();
    const el = make(g, bodyId, 'html', tag);
    g.apply([['attr', g.ids.get(el), name, value]]);
    assert.equal(el.getAttribute(name), value);
    assert.deepEqual(g.refusals, []);
  });
}

test('an SVG address is only a fragment, and url() in an SVG attribute only an id', () => {
  const { g, bodyId } = setup();
  const svg = make(g, bodyId, 'svg', 'svg', 100);
  const use = make(g, bodyId, 'svg', 'use', 101);
  g.apply([['children', 100, [101]], ['attr', 101, 'href', 'https://example.test/s.svg#a'], ['attr', 101, 'xlink:href', '//example.test/s.svg#a'], ['attr', 100, 'fill', 'url(https://example.test/a.png)'], ['attr', 100, 'filter', 'url(#a) url(//example.test/b)']]);
  assert.equal(use.getAttribute('href'), null);
  assert.equal(svg.getAttribute('fill'), null);
  assert.equal(svg.getAttribute('filter'), null);
  g.apply([['attr', 101, 'href', '#a'], ['attr', 100, 'fill', 'url(#grad)']]);
  assert.equal(use.getAttribute('href'), '#a');
  assert.equal(svg.getAttribute('fill'), 'url(#grad)');
});

test('static nodes of refused kinds stay pinned: no attributes, no children, no moving', () => {
  const { g, document } = setup('<form id="f" action="/x"><input name="a"></form><div id="d"></div>');
  const form = document.getElementById('f'), d = document.getElementById('d');
  const fid = g.ids.get(form), did = g.ids.get(d);
  g.apply([['attr', fid, 'action', 'https://example.test/'], ['attr', fid, 'class', 'x'], ['children', fid, []], ['children', did, [fid]]]);
  assert.equal(form.getAttribute('action'), '/x');
  assert.equal(form.hasAttribute('class'), false);
  assert.equal(form.children.length, 1, 'its child stays');
  assert.equal(form.parentNode, document.body, 'it is not moved under another element');
});

test('only an allowlisted call reaches a real element', () => {
  const { g, bodyId } = setup();
  let clicked = 0, focused = 0;
  const el = make(g, bodyId, 'html', 'button');
  el.click = () => { clicked++; };
  el.focus = () => { focused++; };
  g.call(g.ids.get(el), 'click', []);
  g.call(g.ids.get(el), 'submit', []);
  g.call(g.ids.get(el), 'focus', []);
  assert.deepEqual([clicked, focused], [0, 1]);
});

test('location may change only the fragment', () => {
  const { g } = setup();
  globalThis.location = { hash: '' };
  try {
    g.hash('#part-3');
    assert.equal(location.hash, '#part-3');
    g.hash('https://example.test/');
    g.hash('/frame/other');
    assert.equal(location.hash, '#part-3');
    assert.equal(g.refusals.length, 2);
  } finally { delete globalThis.location; }
});
