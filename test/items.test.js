// Review by comment (backlog F38): a revision covers one part of the page and holds one item per comment it answers.
// Every test runs on the orbit page of the bench corpus with the two comments of the captain's review of that page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { activeChanges } from '../src/active.js';
import { boot } from './helpers.js';
import { orbit, ORBIT, orbitIds, orbitItems, COMMENT_COLOURS, COMMENT_OPTIONS } from './helpers-orbit.js';

const unit = 'The simulation';
const propose = (o, extra = {}) => o.e.propose({ docId: o.id, author: 'atlas', requester: 'thomas', intent: 'Answer the review', unit, items: [o.colourItem, o.optionItem], ...extra });
const state = (o, thread) => o.e.listComments(o.id).find((t) => t.id === thread);

test('two comments on one part become one revision with two items, each written in plain words', () => {
  const o = orbit();
  const r = propose(o);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.proposal.unit, unit);
  const [colours, options] = o.e.itemViews(r.proposal.id);
  assert.equal(colours.comment.body, 'Change the colors to yellow and green');
  assert.equal(options.comment.body, 'We should enable more options beyond the default two');
  assert.equal(colours.title, 'Yellow and green orbits');
  // The server writes the Changes line from the page: where, and what kind of thing changes, never a block id.
  assert.match(colours.changes, /page colours/);
  assert.match(colours.changes, /the page’s script/);
  assert.match(options.changes, /^section “Why orbits are ellipses”/);
  for (const v of [colours, options]) assert.doesNotMatch(v.changes, /\bb\d+\b/);
  assert.equal(colours.warn.length, 1);
  assert.match(colours.warn[0], /script/);
});

test('ticking one item accepts that edit alone and addresses only its comment', () => {
  const o = orbit();
  const p = propose(o).proposal;
  const a = o.e.accept(p.id, 'thomas', { items: [1] });
  assert.ok(a.ok, JSON.stringify(a));
  const html = o.e.doc(o.id).html;
  assert.match(html, /Add a comet/);
  assert.match(html, /--a: #4cc9f0/, 'the colours were not accepted');
  assert.equal(state(o, o.options).addressed.rev, a.revision);
  assert.equal(state(o, o.colours).addressed, undefined);
  assert.equal(state(o, o.colours).status, 'open');
  const left = o.e.proposal(p.id);
  assert.equal(left.status, 'open');
  assert.deepEqual(left.items.map((i) => i.title), ['Yellow and green orbits']);
  assert.ok(o.e.accept(p.id, 'thomas', { items: [0] }).ok);
  assert.match(o.e.doc(o.id).html, /--a: #ffd400/);
  assert.equal(o.e.proposal(p.id).status, 'accepted');
});

test('the preview follows the chosen items', () => {
  const o = orbit();
  const p = propose(o).proposal;
  const only = o.e.preview(p.id, { items: [0] });
  assert.match(only.html, /#ffd400/);
  assert.doesNotMatch(only.html, /Add a comet/);
});

test('an agent\'s revision reads AI-addressed and a person\'s reads Addressed', () => {
  const o = orbit();
  const p = propose(o).proposal;
  const a = o.e.accept(p.id, 'thomas');
  assert.ok(a.ok);
  for (const t of [o.colours, o.options]) assert.deepEqual({ ...state(o, t).addressed, at: 0 }, { proposal: p.id, rev: a.revision, by: 'thomas', agent: true, at: 0 });
  const mine = orbit();
  const q = mine.e.propose({ docId: mine.id, author: 'ines', requester: 'thomas', unit, intent: 'x', items: [mine.optionItem] });
  assert.ok(mine.e.accept(q.proposal.id, 'thomas').ok);
  assert.equal(state(mine, mine.options).addressed.agent, false);
});

test('only a resolve closes a comment; resolved comments leave the open list; a reply reopens', () => {
  const o = orbit();
  assert.ok(o.e.accept(propose(o).proposal.id, 'thomas').ok);
  assert.equal(state(o, o.colours).status, 'open');
  assert.ok(o.e.resolveThread(o.colours, 'thomas').ok);
  const open = o.e.listComments(o.id, { includeResolved: false });
  assert.deepEqual(open.map((t) => t.id), [o.options]);
  assert.ok(o.e.addComment({ docId: o.id, user: 'thomas', body: 'Still too dark', threadId: o.colours }).ok);
  assert.equal(state(o, o.colours).status, 'open');
  assert.equal(state(o, o.colours).addressed, undefined);
  // A reply on an addressed thread reopens it too; an agent's reply does not.
  assert.ok(o.e.addComment({ docId: o.id, user: 'atlas', body: 'Noted', threadId: o.options }).ok);
  assert.ok(state(o, o.options).addressed);
  assert.ok(o.e.addComment({ docId: o.id, user: 'thomas', body: 'Not quite', threadId: o.options }).ok);
  assert.equal(state(o, o.options).addressed, undefined);
});

test('a revision is refused beyond six items, for a comment already in another open revision, and when items cannot apply alone', () => {
  const o = orbit();
  const more = Array.from({ length: 5 }, (_, i) => ({ ...o.optionItem, threadId: o.e.addComment({ docId: o.id, user: 'thomas', body: `More ${i}`, blockId: o.ids.controls }).comment.id, ops: [{ op: 'insert', after: o.ids.legend, html: `<p>Note ${i}</p>` }] }));
  assert.throws(() => propose(o, { items: [o.colourItem, o.optionItem, ...more] }), /at most 6 items: split it into several revisions/);
  assert.ok(propose(o, { items: [o.colourItem] }).ok);
  const dup = o.e.propose({ docId: o.id, author: 'ines', requester: 'thomas', unit: 'Elsewhere', intent: 'x', items: [{ ...o.colourItem, title: 'Again' }] });
  assert.equal(dup.reason, 'duplicate');
  const clash = orbit();
  const same = { op: 'patch', block: clash.ids.legend, find: 'yours', replace: 'one' };
  const r = clash.e.propose({ docId: clash.id, author: 'atlas', requester: 'thomas', unit, intent: 'x', items: [{ ...clash.colourItem, ops: [same] }, { ...clash.optionItem, ops: [{ ...same, replace: 'two' }] }] });
  assert.equal(r.reason, 'invalid');
  assert.match(r.message, /do not apply together/);
});

test('a new comment on a part with an open revision is added to it, and the same comment again replaces its item', () => {
  const o = orbit();
  const first = propose(o, { items: [o.colourItem] }).proposal;
  const added = o.e.propose({ docId: o.id, author: 'atlas', requester: 'thomas', unit: 'the simulation', intent: 'x', items: [o.optionItem] });
  assert.equal(added.proposal.id, first.id);
  assert.deepEqual(o.e.proposal(first.id).items.map((i) => i.threadId), [o.colours, o.options]);
  const again = o.e.propose({ docId: o.id, author: 'atlas', requester: 'thomas', unit, intent: 'x', items: [{ ...o.colourItem, title: 'Warmer yellow' }] });
  assert.equal(again.proposal.id, first.id);
  assert.deepEqual(o.e.proposal(first.id).items.map((i) => i.title), ['A button for a comet', 'Warmer yellow']);
});

test('a refresh keeps each edit in its item', async () => {
  const colourOps = (o) => [{ op: 'patch', block: o.ids.script, find: "a: '#4cc9f0', b: '#ff0000'", replace: "a: '#ffd400', b: '#2ecc71'" }];
  const o = orbit({ regenerator: async () => ({ itemOps: { 0: colourOps(o) } }) });
  const p = propose(o).proposal;
  // Someone changes the script's colours directly, so the first item's edit no longer finds its text.
  assert.ok(o.e.directEdit({ docId: o.id, user: 'thomas', ops: [{ op: 'patch', block: o.ids.script, find: "b: '#f72585'", replace: "b: '#ff0000'" }] }).ok);
  await o.e.settle();
  const r = o.e.proposal(p.id);
  assert.equal(r.version, 2);
  assert.deepEqual(r.items.map((i) => [i.title, i.n]), [['Yellow and green orbits', 1], ['A button for a comet', 2]]);
  assert.equal(r.ops.length, 3);
  assert.equal(r.ops[0].find, "a: '#4cc9f0', b: '#ff0000'");
});

test('a proposal without items reads as one item and its accept addresses its thread', () => {
  const o = orbit();
  const p = o.e.propose({ docId: o.id, author: 'atlas', requester: 'thomas', threadId: o.colours, intent: 'Make the orbits yellow and green', ops: o.colourItem.ops }).proposal;
  const [only] = o.e.itemViews(p.id);
  assert.equal(only.comment.body, 'Change the colors to yellow and green');
  assert.equal(only.summary, 'Make the orbits yellow and green');
  const a = o.e.accept(p.id, 'thomas');
  assert.equal(state(o, o.colours).addressed.rev, a.revision);
});

test('what a change touches: colours, other styles, script and links', () => {
  const page = (style, body = '<p>x</p>') => `<style>${style}</style>${body}`;
  assert.deepEqual(activeChanges(page('a { color: red; }'), page('a { color: green; }')), { colours: true, styles: false, script: false, links: false });
  assert.deepEqual(activeChanges(page('a { margin: 0; }'), page('a { margin: 4px; }')), { colours: false, styles: true, script: false, links: false });
  assert.deepEqual(activeChanges('<p>x</p>', '<p>x</p><script>go()</script>'), { colours: false, styles: false, script: true, links: false });
  // A colour and a layout change in one item are both named (review finding: only colours used to show).
  assert.deepEqual(activeChanges(page('a { color: red; }'), page('a { color: green; display: none; }')), { colours: true, styles: true, script: false, links: false });
  assert.equal(activeChanges('<a href="/a">x</a>', '<a href="https://example.com">x</a>').links, true);
  assert.equal(activeChanges('<p>x</p>', '<p>y</p>').links, false);
  // A handler on a custom element runs like any other (a hyphen in the element's name used to make it read as links).
  assert.deepEqual(activeChanges('<p>x</p>', '<p>x<my-widget onclick="go()">y</my-widget></p>'), { colours: false, styles: false, script: true, links: false });
  assert.deepEqual(activeChanges('<map-widget onclick="a()">m</map-widget>', '<map-widget onclick="b()">m</map-widget>'), { colours: false, styles: false, script: true, links: false });
  // An element read whole that sends the page to an address or fetches one carries the links warning, not the script one.
  const links = { colours: false, styles: false, script: false, links: true };
  assert.deepEqual(activeChanges('<p>x</p>', '<meta http-equiv="refresh" content="0;url=https://pixel.example/"><p>x</p>'), links, 'meta refresh');
  assert.deepEqual(activeChanges('<link rel="author" href="https://pixel.example/s.css">', '<link rel="stylesheet" href="https://pixel.example/s.css">'), links, 'link rel');
  assert.deepEqual(activeChanges('<svg><image></image></svg>', '<svg><image><set attributeName="href" to="https://pixel.example/p.gif"/></image></svg>'), links, 'SVG set of href');
});

test('over HTTP: the list leaves the code out, one item\'s code is asked for alone, and a second author\'s item for a comment already in an open revision is refused with 409', async () => {
  const app = await boot();
  try {
    const owner = await app.signIn('owner@acme.test');
    const doc = (await owner.post('/api/docs', { title: 'Orbits', html: ORBIT })).body.id;
    const ids = orbitIds((await owner.get(`/api/docs/${doc}`)).body.html);
    const colours = (await owner.post(`/api/docs/${doc}/comments`, { body: COMMENT_COLOURS, blockId: ids.canvas })).body.comment.id;
    const options = (await owner.post(`/api/docs/${doc}/comments`, { body: COMMENT_OPTIONS, blockId: ids.controls })).body.comment.id;
    const { colourItem, optionItem } = orbitItems(ids, colours, options);
    const made = await owner.post(`/api/docs/${doc}/proposals`, { unit, intent: 'Answer the review', items: [colourItem, optionItem] });
    assert.equal(made.status, 201);
    const [listed] = (await owner.get(`/api/docs/${doc}/proposals`)).body;
    assert.deepEqual(listed.diff, { ok: true });
    assert.equal(listed.itemViews.length, 2);
    const code = (await owner.get(`/api/proposals/${listed.id}/code?item=1`)).body;
    assert.ok(code.ok && code.changes.some((c) => c.after?.includes('comet')));
    assert.equal((await owner.get(`/api/proposals/${listed.id}/code?item=9`)).status, 409);
    const editor = await app.signIn('editor@acme.test');
    await owner.post(`/api/docs/${doc}/members`, { user: 'editor@acme.test', role: 'editor' });
    const dup = await editor.post(`/api/docs/${doc}/proposals`, { unit: 'Elsewhere', intent: 'again', items: [{ ...colourItem, title: 'Again' }] });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.proposal, listed.id);
    const seven = await owner.post(`/api/docs/${doc}/proposals`, { unit, intent: 'x', items: Array.from({ length: 7 }, () => colourItem) });
    assert.equal(seven.status, 400);
    assert.match(seven.body.error, /split it into several revisions/);
  } finally { app.close(); }
});

test('the in-app agent sees its own open revisions, with their unit and items, when it answers a new comment', async () => {
  const seen = [];
  const o = orbit({ commentResponder: async (x) => { seen.push(x.openRevisions); return {}; } });
  const first = o.e.propose({ docId: o.id, author: 'atlas', requester: 'thomas', intent: 'x', unit, items: [o.colourItem] }).proposal;
  o.e.addComment({ docId: o.id, user: 'thomas', body: '@atlas and the options?', threadId: o.options });
  await o.e.settle();
  assert.deepEqual(seen, [[{ id: first.id, unit, intent: 'x', items: [{ title: 'Yellow and green orbits', summary: o.colourItem.summary }] }]]);
});

test('the regenerator is given each item with its own edits and which items are stale', async () => {
  const seen = [];
  const o = orbit({ regenerator: async (x) => { seen.push([x.staleItemNumbers, x.proposal.items.map((i) => i.ops.length)]); return { obsolete: 'test' }; } });
  propose(o);
  o.e.directEdit({ docId: o.id, user: 'thomas', ops: [{ op: 'patch', block: o.ids.script, find: "b: '#f72585'", replace: "b: '#ff0000'" }] });
  await o.e.settle();
  assert.deepEqual(seen[0], [[0], [3, 2]]);
});

// HERC-91 option s: Undo after Resolve clears only the resolution; Reopen as a person presses it still clears Addressed too.
test('undoing a resolve keeps the Addressed record and its revision; reopening does not', () => {
  const o = orbit();
  const a = o.e.accept(propose(o).proposal.id, 'thomas', { items: [1] });
  assert.ok(a.ok);
  assert.ok(o.e.resolveThread(o.options, 'thomas', true).ok);
  assert.ok(o.e.resolveThread(o.options, 'thomas', false, { undo: true }).ok);
  assert.equal(state(o, o.options).status, 'open');
  assert.equal(state(o, o.options).addressed.rev, a.revision, 'still addressed by that revision');
  o.e.resolveThread(o.options, 'thomas', true); o.e.resolveThread(o.options, 'thomas', false);
  assert.equal(state(o, o.options).addressed, undefined, 'a plain reopen clears it');
});
