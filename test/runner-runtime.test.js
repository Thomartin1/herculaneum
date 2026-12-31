// The runner's runtime (runner/runtime.js) mirrors the document's tree to the page as differences. A document that redraws its page keeps replacing nodes:
// the contained engine must forget the ones it no longer reaches, or they fill its 256 MiB memory and the page's animation stops (a long-running animated page in Firefox).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../runner/runtime.js';

/** The runtime over a one-paragraph page, as the host starts it, with the patches it posts collected. */
function setup() {
  const posts = [];
  const rt = start({ post: (m) => posts.push(m) });
  rt.run({ tree: { i: 1, a: [], c: [{ i: 2, g: 'head', a: [], c: [] }, { i: 3, g: 'body', a: [], c: [{ i: 4, g: 'ul', a: [], c: [] }] }] }, scripts: [] });
  rt.flush();
  posts.length = 0;
  return { rt, posts, list: rt.document.querySelector('ul') };
}
const opsOf = (posts, kind) => posts.filter((m) => m.t === 'patch').flatMap((m) => m.ops).filter((o) => o[0] === kind);

test('a list redrawn with innerHTML on every frame keeps only the nodes it holds now, and tells the page which ids to forget', () => {
  const { rt, posts, list } = setup();
  const made = [];
  for (let frame = 0; frame < 200; frame++) {
    list.innerHTML = '<li>one</li><li>two</li><li>three</li>';
    rt.flush();
    for (const li of list.children) if (!made.includes(li)) made.push(li);
  }
  assert.ok(made.length >= 200, 'the page replaced its nodes on every frame');
  // html, head, body, ul, the document, and 3 items with a text node each.
  assert.ok(rt.byId.size <= 5 + 6 + 3, `the runtime holds ${rt.byId.size} nodes`);
  const dropped = opsOf(posts, 'drop').flatMap((o) => o[1]);
  const created = opsOf(posts, 'create').length + opsOf(posts, 'text').length;
  assert.equal(dropped.length, created - 6, 'every id the page was given and the runtime no longer reaches was dropped, the six current ones kept');
  assert.ok(![1, 2, 3, 4, -1].some((id) => dropped.includes(id)), 'the page\'s own nodes stay');
});

test('a node taken out and put back gets a new id, and the page is told to make it again', () => {
  const { rt, posts, list } = setup();
  const item = rt.document.createElement('li');
  list.appendChild(item); rt.flush();
  const first = rt.idOf.get(item);
  item.remove(); rt.flush();
  assert.equal(rt.idOf.has(item), false);
  list.appendChild(item); rt.flush();
  assert.notEqual(rt.idOf.get(item), first);
  assert.equal(opsOf(posts, 'create').filter((o) => o[3] === 'li').length, 2);
});
