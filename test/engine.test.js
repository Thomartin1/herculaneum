import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine.js';

const HTML = `<h1>Report</h1>
<section><h2>Intro</h2><p>Alpha beta.</p><p>Gamma delta.</p></section>
<section><h2>Method</h2><ul><li>One</li><li>Two</li></ul><p>Epsilon.</p></section>`;

function setup(opts = {}) {
  const e = new Engine(opts);
  const d = e.createDoc({ title: 'T', html: HTML, owner: 'thomas' });
  e.addMember(d.id, 'marie', 'commenter');
  e.addMember(d.id, 'paul', 'editor');
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  return { e, id: d.id };
}
const idOf = (e, id, text) => {
  const m = new RegExp(`<[a-z0-9]+ data-b="(b\\d+)">${text}`).exec(e.doc(id).html);
  assert.ok(m, `block with text "${text}" not found in ${e.doc(id).html}`);
  return m[1];
};

test('ingest assigns stable ids to every block and keeps them across edits', () => {
  const { e, id } = setup();
  const before = e.doc(id).html;
  assert.match(before, /<h1 data-b="b1">Report<\/h1>/);
  const p = idOf(e, id, 'Alpha');
  const r = e.directEdit({ docId: id, user: 'thomas', ops: [{ op: 'replace', block: p, html: 'Alpha beta changed.' }] });
  assert.ok(r.ok);
  assert.equal(idOf(e, id, 'Alpha beta changed'), p);
});

test('proposals on different blocks never conflict, in any acceptance order', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha'); const g = idOf(e, id, 'Gamma');
  const p1 = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'shorten', ops: [{ op: 'replace', block: a, html: 'Alpha.' }] }).proposal;
  const p2 = e.propose({ docId: id, author: 'claude', requester: 'paul', intent: 'expand', ops: [{ op: 'replace', block: g, html: 'Gamma delta epsilon.' }] }).proposal;
  assert.deepEqual(e.overlaps(p1.id), []);
  assert.ok(e.accept(p2.id, 'thomas').ok);
  assert.ok(e.freshness(p1.id).clean, 'p1 is unaffected by p2');
  assert.ok(e.accept(p1.id, 'thomas').ok);
  assert.match(e.doc(id).html, /Alpha\.<\/p>/);
  assert.match(e.doc(id).html, /Gamma delta epsilon\./);
});

test('same-block proposals are flagged at creation, not at merge time', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const p1 = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'shorten', ops: [{ op: 'replace', block: a, html: 'Alpha.' }] });
  const p2 = e.propose({ docId: id, author: 'claude', requester: 'paul', intent: 'expand', ops: [{ op: 'replace', block: a, html: 'Alpha beta gamma.' }] });
  assert.equal(p1.warnings.length, 0);
  assert.equal(p2.warnings.length, 1);
  assert.equal(p2.warnings[0].requester, 'marie');
  assert.deepEqual(p2.blockedBy, [p1.proposal.id]);
  assert.deepEqual(e.claims(id)[a], [p1.proposal.id, p2.proposal.id]);
});

test('a follow-up comment in the same thread revises the proposal instead of forking', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const first = e.propose({ docId: id, author: 'claude', requester: 'marie', threadId: 't1', intent: 'shorten', ops: [{ op: 'replace', block: a, html: 'Alpha.' }] });
  const second = e.propose({ docId: id, author: 'claude', requester: 'marie', threadId: 't1', intent: 'actually keep beta', ops: [{ op: 'replace', block: a, html: 'Alpha beta.' }] });
  assert.ok(second.revised);
  assert.equal(second.proposal.id, first.proposal.id);
  assert.equal(second.proposal.version, 2);
  assert.equal(e.listProposals(id).length, 1);
  assert.equal(second.proposal.history.length, 1);
});

test('a competing edit triggers regeneration from intent; the reviewer must approve the refreshed diff', async () => {
  const calls = [];
  const regenerator = async ({ proposal, blocks, headRev }) => {
    calls.push({ headRev, intent: proposal.intent });
    const b = Object.values(blocks)[0];
    return { ops: [{ op: 'replace', block: b.id, html: `${b.inner} [rewritten]` }] };
  };
  const { e, id } = setup({ regenerator });
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'tighten', ops: [{ op: 'replace', block: a, html: 'Alpha.' }] }).proposal;
  // Someone edits the same block directly first.
  assert.ok(e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'Alpha beta, edited by Paul.' }] }).ok);

  await e.settle(); // the direct edit staled the proposal; the engine refreshed it straight away
  assert.equal(calls.length, 1);
  assert.equal(e.proposal(p.id).version, 2);
  assert.ok(e.freshness(p.id).clean);
  // The reviewer's earlier view (v1) can no longer be approved by accident.
  const r = e.accept(p.id, 'thomas', { seenVersion: 1 });
  assert.equal(r.reason, 'changed');
  assert.ok(e.accept(p.id, 'thomas', { seenVersion: 2 }).ok);
  assert.match(e.doc(id).html, /edited by Paul\. \[rewritten\]/);
});

test('accepting one proposal auto-refreshes overlapping peers so reviewers never see a dead diff', async () => {
  const regenerator = async ({ blocks }) => {
    const b = Object.values(blocks)[0];
    return { ops: [{ op: 'replace', block: b.id, html: `${b.inner} +peer` }] };
  };
  const { e, id } = setup({ regenerator });
  const a = idOf(e, id, 'Alpha');
  const p1 = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'A', ops: [{ op: 'replace', block: a, html: 'one' }] }).proposal;
  const p2 = e.propose({ docId: id, author: 'claude', requester: 'paul', intent: 'B', ops: [{ op: 'replace', block: a, html: 'two' }] }).proposal;
  assert.ok(e.accept(p1.id, 'thomas').ok);
  await e.settle();
  assert.equal(e.proposal(p2.id).version, 2);
  assert.ok(e.freshness(p2.id).clean);
  assert.ok(e.accept(p2.id, 'thomas', { seenVersion: 2 }).ok);
  assert.match(e.doc(id).html, /one \+peer/);
});

test('deleting a section conflicts with an edit inside it; sibling edits do not', () => {
  const { e, id } = setup();
  const sec = /<section data-b="(b\d+)"><h2 data-b="b\d+">Method/.exec(e.doc(id).html)[1];
  const eps = idOf(e, id, 'Epsilon');
  const del = e.propose({ docId: id, author: 'claude', requester: 'thomas', intent: 'drop method', ops: [{ op: 'delete', block: sec }] }).proposal;
  const sib = e.propose({ docId: id, author: 'claude', requester: 'paul', intent: 'tweak', ops: [{ op: 'replace', block: eps, html: 'Epsilon!' }] });
  assert.equal(sib.warnings.length, 1, 'overlap is visible up front');
  assert.ok(e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: eps, html: 'Epsilon edited.' }] }).ok);
  assert.equal(e.freshness(del.id).clean, false, 'subtree version moved');
  const g = idOf(e, id, 'Gamma');
  const del2 = e.propose({ docId: id, author: 'claude', requester: 'thomas', intent: 'x', ops: [{ op: 'delete', block: g }] }).proposal;
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: idOf(e, id, 'Alpha'), html: 'A2' }] });
  assert.ok(e.freshness(del2.id).clean, 'a sibling edit elsewhere does not disturb it');
});

test('insert survives unrelated edits and fails only if its anchor is deleted', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha'); const g = idOf(e, id, 'Gamma');
  const ins = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'add note', ops: [{ op: 'insert', after: a, html: '<p>Inserted.</p>' }] }).proposal;
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'Alpha rewritten' }] });
  assert.ok(e.freshness(ins.id).clean, 'editing the anchor text does not break an insert after it');
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'delete', block: g }] });
  assert.ok(e.freshness(ins.id).clean);
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'delete', block: a }] });
  const f = e.freshness(ins.id);
  assert.equal(f.clean, false);
  assert.equal(f.code, 'missing');
});

test('apply is atomic: a failing op leaves the document untouched', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const before = e.doc(id).html; const rev = e.doc(id).rev;
  const r = e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'ok' }, { op: 'replace', block: 'b999', html: 'nope' }] });
  assert.equal(r.ok, false);
  assert.equal(e.doc(id).html, before);
  assert.equal(e.doc(id).rev, rev);
});

test('soft locks stop proposals and direct edits from landing on a block someone has open', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'x', ops: [{ op: 'replace', block: a, html: 'Z' }] }).proposal;
  assert.ok(e.lock(id, a, 'paul').ok);
  assert.equal(e.lock(id, a, 'thomas').reason, 'locked');
  assert.equal(e.accept(p.id, 'thomas').reason, 'locked');
  assert.equal(e.directEdit({ docId: id, user: 'thomas', ops: [{ op: 'replace', block: a, html: 'Y' }] }).reason, 'locked');
  e.unlock(id, a, 'paul');
  assert.ok(e.accept(p.id, 'thomas').ok);
});

test('locks expire', () => {
  let t = 0;
  const { e, id } = setup({ now: () => t });
  const a = idOf(e, id, 'Alpha');
  e.lock(id, a, 'paul');
  t += 31_000;
  assert.equal(e.lockedBy(id, a), null);
});

test('approval policy: agents never approve; requesters approve small in-place edits; structure is owner only when configured', () => {
  const { e, id } = setup();
  e.setPolicy(id, { editorsCanStructure: false });
  const a = idOf(e, id, 'Alpha'); const g = idOf(e, id, 'Gamma');
  const small = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'x', ops: [{ op: 'replace', block: a, html: 'S' }] }).proposal;
  const struct = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'y', ops: [{ op: 'delete', block: g }] }).proposal;
  assert.equal(e.accept(small.id, 'claude').reason, 'forbidden');
  assert.equal(e.accept(struct.id, 'marie').reason, 'forbidden', 'requester cannot approve a deletion');
  assert.equal(e.accept(struct.id, 'paul').reason, 'forbidden', 'editors cannot approve structure when the policy says so');
  assert.ok(e.accept(small.id, 'marie').ok, 'requester approves their own small edit');
  assert.ok(e.accept(struct.id, 'thomas').ok);
});

test('viewers cannot propose; commenters cannot edit directly', () => {
  const { e, id } = setup();
  e.addMember(id, 'vic', 'viewer');
  const a = idOf(e, id, 'Alpha');
  assert.equal(e.propose({ docId: id, author: 'vic', intent: 'x', ops: [{ op: 'replace', block: a, html: 'Q' }] }).reason, 'forbidden');
  assert.equal(e.directEdit({ docId: id, user: 'marie', ops: [{ op: 'replace', block: a, html: 'Q' }] }).reason, 'forbidden');
});

test('auto-accept policy for a declared kind, only when nothing overlaps', () => {
  const e = new Engine();
  const d = e.createDoc({ title: 'T', html: HTML, owner: 'thomas', policy: { autoAcceptKinds: ['typo'] } });
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  const a = idOf(e, d.id, 'Alpha');
  const r = e.propose({ docId: d.id, author: 'claude', kind: 'typo', intent: 'typo', ops: [{ op: 'replace', block: a, html: 'Alpha beta!' }] });
  assert.ok(r.autoAccepted);
  assert.match(e.doc(d.id).html, /Alpha beta!/);
});

test('regenerator can declare an intent obsolete (e.g. its target was deleted)', async () => {
  const regenerator = async ({ conflict }) => (conflict.code === 'missing' ? { obsolete: 'target block was deleted' } : { ops: [] });
  const { e, id } = setup({ regenerator });
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'tweak', ops: [{ op: 'replace', block: a, html: 'T' }] }).proposal;
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'delete', block: a }] });
  await e.refresh(p.id);
  assert.equal(e.proposal(p.id).status, 'obsolete');
});

test('refresh retries when the head moves while the regenerator is thinking', async () => {
  let n = 0; let engine; let docId; let blockId;
  const regenerator = async ({ blocks }) => {
    n += 1;
    if (n === 1) engine.directEdit({ docId, user: 'paul', ops: [{ op: 'replace', block: blockId, html: 'moved again' }] });
    const b = Object.values(blocks)[0];
    return { ops: [{ op: 'replace', block: b.id, html: 'regenerated' }] };
  };
  const { e, id } = setup({ regenerator, autoRefresh: false });
  engine = e; docId = id; blockId = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'x', ops: [{ op: 'replace', block: blockId, html: 'one' }] }).proposal;
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: blockId, html: 'first move' }] });
  const r = await e.refresh(p.id);
  assert.ok(r.ok && r.refreshed);
  assert.equal(n, 2);
  assert.ok(e.freshness(p.id).clean);
});

test('history is a single linear log and every revision is recoverable', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'v2' }] });
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'v3' }] });
  assert.deepEqual(e.history(id).map((h) => h.rev), [1, 2, 3]);
  assert.match(e.at(id, 2), /v2/);
  assert.match(e.at(id, 1), /Alpha beta\./);
});

test('invalid ops are rejected up front', () => {
  const { e, id } = setup();
  const sec = /<section data-b="(b\d+)">/.exec(e.doc(id).html)[1];
  assert.equal(e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: sec, html: 'x' }] }).reason, 'invalid');
  const a = idOf(e, id, 'Alpha');
  assert.equal(e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: '<p>nested</p>' }] }).reason, 'invalid');
  assert.throws(() => e.propose({ docId: id, author: 'claude', intent: 'x', ops: [{ op: 'replace', block: a, html: 'a' }, { op: 'delete', block: a }] }), /twice/);
});

test('caller-supplied data-b ids on inserted html are ignored', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'insert', after: a, html: `<p data-b="${a}">Forged</p>` }] });
  const ids = [...e.doc(id).html.matchAll(/data-b="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
});

test('state survives a restart through the file store', async () => {
  const { SqliteStore } = await import('../src/store.js');
  const os = await import('node:os'); const path = await import('node:path');
  const file = path.join(os.tmpdir(), `herc-${Date.now()}.db`);
  const e1 = new Engine({ store: new SqliteStore(file) });
  const d = e1.createDoc({ title: 'T', html: HTML, owner: 'thomas' });
  e1.addMember(d.id, 'claude', 'commenter', { agent: true });
  const a = idOf(e1, d.id, 'Alpha');
  const p = e1.propose({ docId: d.id, author: 'claude', intent: 'x', ops: [{ op: 'replace', block: a, html: 'persisted' }] }).proposal;
  const e2 = new Engine({ store: new SqliteStore(file) });
  assert.equal(e2.proposal(p.id).intent, 'x');
  assert.ok(e2.accept(p.id, 'thomas').ok);
  assert.match(e2.doc(d.id).html, /persisted/);
});

test('without a regenerator, a stale proposal is refused and nothing is applied silently', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', requester: 'marie', intent: 'x', ops: [{ op: 'replace', block: a, html: 'mine' }] }).proposal;
  e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'replace', block: a, html: 'theirs' }] });
  const before = e.doc(id).html;
  const r = e.accept(p.id, 'thomas');
  assert.equal(r.reason, 'stale');
  assert.equal(r.block, a);
  assert.equal(e.doc(id).html, before);
  assert.equal(e.proposal(p.id).status, 'open');
});

test('active parts: swapping two handlers or links counts as a change; unrelated text does not', async () => {
  const { touchesActive } = await import('../src/active.js');
  const page = (a, b) => `<p onclick="${a}">one</p><p onclick="${b}">two</p>`;
  assert.equal(touchesActive(page('f()', 'g()'), page('g()', 'f()')), true);
  assert.equal(touchesActive(page('f()', 'g()'), page('f()', 'g()').replace('one', 'uno')), false);
});

// Each part is compared by its string, so two different parts sharing one let a commenter approve, alone, a change to what runs.
test('active parts: a part renamed, or moved into or out of SVG or MathML, counts as a change', async () => {
  const { touchesActive } = await import('../src/active.js');
  assert.equal(touchesActive('<svg><a b@onclick="go()//url(x)"></a></svg>', '<svg><a@b onclick="go()//url(x)"></a@b></svg>'), true, 'an @ moved out of the attribute name makes it a click handler');
  assert.equal(touchesActive('<svg><a href="/notes" xlink:href="https://example.com/">x</a></svg>', '<svg><a xlink:href="/notes" href="https://example.com/">x</a></svg>'), true, 'href and xlink:href swapped: an SVG link follows href');
  assert.equal(touchesActive('<math><script>go()</script></math>', '<math></math><script>go()</script>'), true, 'a script moved out of math, where it ran nothing');
  assert.equal(touchesActive('<math><a href="https://example.com/">x</a></math>', '<math></math><a href="https://example.com/">x</a>'), true, 'an href moved from a MathML a to an HTML link');
});

// A template's content runs and fetches nothing until the parser makes the template a shadow root (seen in Chrome 161, Firefox 162 and
// WebKit 27.2), so moving a part out of one, or turning one into a shadow root, lets a commenter approve, alone, a change to what runs.
test('active parts: a part moved out of a template, or a template turned into a shadow root, counts as a change', async () => {
  const { touchesActive } = await import('../src/active.js');
  const run = "<script>document.body.dataset.ran = 'yes';</script>";
  const shadow = (mode) => `<template shadowrootmode="${mode}">${run}</template>`;
  assert.equal(touchesActive(`<div><template>${run}</template></div>`, `<div><template></template>${run}</div>`), true, 'a script moved out of a template');
  assert.equal(touchesActive('<p><template><span onmouseover="go()">notes</span></template></p>', '<p><span onmouseover="go()">notes</span></p>'), true, 'a handler moved out of a template');
  assert.equal(touchesActive('<p><template><a href="https://pixel.example/notes">notes</a></template></p>', '<p><a href="https://pixel.example/notes">notes</a></p>'), true, 'a link moved out of a template');
  assert.equal(touchesActive(`<div><template>${run}</template></div>`, `<div>${shadow('open')}</div>`), true, 'shadowrootmode open given to the template');
  assert.equal(touchesActive(`<div><template>${run}</template></div>`, `<div>${shadow('CLOSED')}</div>`), true, 'shadowrootmode CLOSED, in capitals, given to the template');
  assert.equal(touchesActive(`<div>${shadow('opened')}</div>`, `<div>${shadow('open')}</div>`), true, 'a shadowrootmode the browser ignores made one it reads');
  assert.equal(touchesActive(`<div><template shadowrootmode="open"></template>${shadow('open')}</div>`, `<div>${shadow('open')}</div>`), true, 'the shadow root before it in the same element removed');
  assert.equal(touchesActive(`<p><em>${shadow('open')}</em></p>`, `<p><span>${shadow('open')}</span></p>`), true, 'moved from an em, which takes no shadow root, to a span');
  assert.equal(touchesActive(`<div><b>${shadow('open')}</b></div>`, `<b><div>${shadow('open')}</b></div>`), true, 'misnested: the div it opened in becomes its host, though parse5 then moves it into a new b');
  assert.equal(touchesActive(`<div><template><p>one</p>${run}</template></div>`, `<div><template><p>uno</p>${run}</template></div>`), false, 'text beside the script in the template');
});

// A downloaded copy runs without the viewer's seal, so a style that loads an address must go to someone other than its requester.
test('active parts: a style or SVG attribute that loads an address counts, added, changed or removed; a colour or an #id reference does not', async () => {
  const { touchesActive } = await import('../src/active.js');
  const p = (attrs) => `<h1>T</h1><p${attrs}>one</p>`;
  const pixel = ' style="background:url(https://pixel.example/p.gif)"';
  assert.equal(touchesActive(p(''), p(pixel)), true, 'added');
  assert.equal(touchesActive(p(pixel), p(pixel.replace('p.gif', 'q.gif'))), true, 'its address changed');
  assert.equal(touchesActive(p(pixel), p(pixel.replace('background', 'color:red;background'))), true, 'another declaration beside the address changed');
  assert.equal(touchesActive(p(pixel), p('')), true, 'removed');
  assert.equal(touchesActive(p(''), p(` style="background-image:image-set('https://pixel.example/p.gif' 1x)"`)), true, 'image-set() with a bare string');
  assert.equal(touchesActive('<svg><rect/></svg>', '<svg><rect filter="url(https://pixel.example/f.svg#f)"/></svg>'), true, 'an SVG presentation attribute');
  assert.equal(touchesActive(p(''), p(' style="color:#8b0000;font-weight:600"')), false, 'colour and weight load nothing');
  assert.equal(touchesActive('<svg><rect/></svg>', '<svg><rect style="fill:url(#g)" mask="url(#m)"/></svg>'), false, 'an #id names a part of the page itself');
  assert.equal(touchesActive(p(pixel), p(pixel).replace('one', 'uno')), false, 'text beside an unchanged style');
});

// Same reason for an attribute that makes a browser fetch an address: each of these fetched in Chrome, Firefox or WebKit when it was written.
test('active parts: poster, background, ping, object data and the other attributes a browser fetches count, added, changed or removed', async () => {
  const { touchesActive } = await import('../src/active.js');
  const page = (head, body) => `<!doctype html><html><head><title>Field trip</title>${head}</head><body><h1>Field trip</h1>${body}</body></html>`;
  const counts = {
    'video poster added': ['', '<video controls></video>', '<video controls poster="https://pixel.example/still.gif"></video>'],
    'video poster changed': ['', '<video controls poster="/files/still.gif"></video>', '<video controls poster="https://pixel.example/still.gif"></video>'],
    'video poster removed': ['', '<video controls poster="https://pixel.example/still.gif"></video>', '<video controls></video>'],
    'table background': ['', '<table><tr><td>41</td></tr></table>', '<table background="https://pixel.example/paper.png"><tr><td>41</td></tr></table>'],
    'cell background': ['', '<table><tr><td>41</td></tr></table>', '<table><tr><td background="https://pixel.example/paper.png">41</td></tr></table>'],
    'link ping': ['', '<p><a href="https://example.com/notes">notes</a></p>', '<p><a href="https://example.com/notes" ping="https://pixel.example/ping">notes</a></p>'],
    'object data changed': ['', '<object data="/files/tide.svg" type="image/svg+xml"></object>', '<object data="https://pixel.example/tide.svg" type="image/svg+xml"></object>'],
    'image attributionsrc': ['', '<img src="/files/a.png" alt="a">', '<img src="/files/a.png" alt="a" attributionsrc="https://pixel.example/register">'],
    'a link element turned into a stylesheet': ['<link rel="author" href="https://pixel.example/s.css">', '', '', '<link rel="stylesheet" href="https://pixel.example/s.css">'],
    'link imagesrcset': ['<link rel="preload" as="image" imagesrcset="/files/a.png 1x">', '', '', '<link rel="preload" as="image" imagesrcset="https://pixel.example/p.gif 1x">'],
    'meta refresh added': ['', '', '', '<meta http-equiv="refresh" content="0;url=https://pixel.example/">'],
    'meta refresh address changed': ['<meta http-equiv="refresh" content="60">', '', '', '<meta http-equiv="refresh" content="0;url=https://pixel.example/">'],
    'SVG set of href': ['', '<svg><image width="9" height="9"></image></svg>', '<svg><image width="9" height="9"><set attributeName="href" to="https://pixel.example/p.gif"/></image></svg>'],
    'SVG animate of xlink:href': ['', '<svg><image width="9" height="9"><animate attributeName="xlink:href" values="/files/a.png" dur="1s"/></image></svg>', '<svg><image width="9" height="9"><animate attributeName="xlink:href" values="https://pixel.example/p.gif" dur="1s"/></image></svg>'],
  };
  for (const [name, [head, before, after = before, headAfter = head]] of Object.entries(counts)) assert.equal(touchesActive(page(head, before), page(headAfter, after)), true, name);
  const body = (background) => `<!doctype html><html><head><title>Field trip</title></head><body background="${background}"><h1>Field trip</h1></body></html>`;
  assert.equal(touchesActive(body('/files/paper.png'), body('https://pixel.example/paper.png')), true, 'body background');
  const poster = '<video controls poster="https://pixel.example/still.gif"></video><p>The count</p>';
  assert.equal(touchesActive(page('', poster), page('', poster.replace('The count', 'The second count'))), false, 'text beside an unchanged poster');
  const fade = (to) => `<svg><image href="/files/a.png" width="9" height="9"><set attributeName="opacity" to="${to}"/></image></svg>`;
  assert.equal(touchesActive(page('', fade('0.5')), page('', fade('0.8'))), false, 'an animation of an attribute that loads nothing');
});

test('auto-accept leaves a change to a script for a person to approve', () => {
  const e = new Engine();
  const d = e.createDoc({ title: 'T', html: '<p>Alpha</p><script>var n = 1;</script>', owner: 'thomas', policy: { autoAcceptKinds: ['restyle'] } });
  e.addMember(d.id, 'marie', 'commenter');
  const script = /<script data-b="(b\d+)"/.exec(e.doc(d.id).html)[1];
  const r = e.propose({ docId: d.id, author: 'marie', requester: 'marie', kind: 'restyle', intent: 'x', ops: [{ op: 'patch', block: script, find: '1', replace: '2' }] });
  assert.ok(!r.autoAccepted);
  assert.equal(r.proposal.status, 'open');
});

test('auto-accept leaves an inline style that loads an address for a person to approve, and still takes a colour', () => {
  const e = new Engine();
  const d = e.createDoc({ title: 'T', html: '<p>Alpha</p><p>Beta</p>', owner: 'thomas', policy: { autoAcceptKinds: ['restyle'] } });
  e.addMember(d.id, 'marie', 'commenter');
  const [alpha, beta] = [...e.doc(d.id).html.matchAll(/<p data-b="(b\d+)"/g)].map((m) => m[1]);
  const loads = e.propose({ docId: d.id, author: 'marie', requester: 'marie', kind: 'restyle', intent: 'x', ops: [{ op: 'attr', block: alpha, set: { style: 'background:url(https://pixel.example/p.gif)' } }] });
  assert.ok(!loads.autoAccepted);
  assert.equal(loads.proposal.status, 'open');
  const colour = e.propose({ docId: d.id, author: 'marie', requester: 'marie', kind: 'restyle', intent: 'y', ops: [{ op: 'attr', block: beta, set: { style: 'color:#8b0000' } }] });
  assert.equal(colour.autoAccepted, true);
  assert.doesNotMatch(e.doc(d.id).html, /pixel\.example/);
});
