import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import { migrateLegacy } from '../src/migrate.js';
import { sha256, ingest, applyOps } from '../src/ops.js';

const HTML = `<h1>Report</h1>
<section><h2>Intro</h2><p>Alpha beta.</p><p>Gamma delta.</p></section>
<section><h2>Method</h2><ul><li>One</li><li>Two</li></ul><p>Epsilon beta.</p></section>
<style>.x { color: red; }</style>`;

function setup(opts = {}) {
  const e = new Engine(opts);
  const d = e.createDoc({ title: 'T', html: HTML, owner: 'thomas' });
  e.addMember(d.id, 'marie', 'commenter');
  e.addMember(d.id, 'paul', 'editor');
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  return { e, id: d.id };
}
const idOf = (e, id, text) => {
  const m = new RegExp(`<[a-z0-9]+ data-b="(b\\d+)"[^>]*>${text}`).exec(e.doc(id).html);
  assert.ok(m, `block "${text}" not found in ${e.doc(id).html}`);
  return m[1];
};
const edit = (e, id, ops, user = 'thomas') => { const r = e.directEdit({ docId: id, user, ops }); assert.ok(r.ok, JSON.stringify(r)); return r.revision; };

test('history is ops + keyframes, and every revision replays to its recorded hash', () => {
  const { e, id } = setup({ keyframeEvery: 5 });
  const p = idOf(e, id, 'Alpha');
  const snaps = {};
  for (let i = 0; i < 12; i++) { const r = edit(e, id, [{ op: 'replace', block: p, html: `Alpha ${i}.` }]); snaps[r] = e.doc(id).html; }
  const h = e.history(id);
  assert.equal(h.length, 13);
  assert.deepEqual(h.filter((x) => x.keyframe).map((x) => x.rev), [1, 5, 10]);
  for (const [rev, html] of Object.entries(snaps)) assert.equal(e.at(id, Number(rev)), html);
  assert.ok(e.verify(id).ok);
});

// Source: every revision replays to the hash recorded for it (stateAt and verify refuse a history that does not). A rewrite recorded
// before rewrites kept the whole doctype has no `doctype` field. Each stored text below is what the code before that change stored for
// the push before it: the doctype's name only, and a byte-order mark read as the page's first text.
test('a rewrite recorded before rewrites kept the whole doctype still replays to the text it stored', () => {
  const recorded = [
    ['<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Reading list</title></head>\n<body>\n<h1>Reading list</h1>\n<p>Three books for March.</p>\n</body>\n</html>\n',
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Reading list</title></head>\n<body>\n<h1 data-b="b1">Reading list</h1>\n<p data-b="b2">Three books for March.</p>\n\n\n</body></html>'],
    ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">\n<HTML>\n<HEAD><TITLE>Reading list</TITLE></HEAD>\n<BODY>\n<H1>Reading list</H1>\n<P>Three books for March, and one for April.\n</BODY>\n</HTML>\n',
      '<!DOCTYPE html><html><head><title>Reading list</title></head>\n<body>\n<h1 data-b="b1">Reading list</h1>\n<p data-b="b2">Three books for March, and one for April.\n\n\n</p></body></html>'],
    ['\uFEFF<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Reading list</title></head>\n<body>\n<h1>Reading list</h1>\n<p>Four books for April.</p>\n</body>\n</html>\n',
      '<html lang="en"><head></head><body>\uFEFF\n\n<meta charset="utf-8"><title>Reading list</title>\n\n<h1 data-b="b1">Reading list</h1>\n<p data-b="b3">Four books for April.</p>\n\n\n</body></html>'],
  ];
  let state = ingest('<h1>Reading list</h1>\n<p>Three books for March.</p>\n');
  for (const [html, stored] of recorded) {
    state = applyOps(state, [{ op: 'rewrite', html }], { checkExpect: false, trusted: true }).state;
    assert.equal(state.html, stored);
  }
});

test('cost: a small edit on a big document costs about the size of the edit, not the document', () => {
  const big = `<h1>Big</h1>${Array.from({ length: 400 }, (_, i) => `<p>Paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(8)}</p>`).join('')}`;
  const e = new Engine({ keyframeEvery: 1000 });
  const d = e.createDoc({ title: 'big', html: big, owner: 'o' });
  const before = e.store.sizes(d.id);
  for (let i = 0; i < 50; i++) edit(e, d.id, [{ op: 'replace', block: 'b5', html: `edited ${i}` }], 'o');
  const after = e.store.sizes(d.id);
  const perRev = (after.opsBytes - before.opsBytes) / 50;
  assert.ok(perRev < 1500, `bytes per revision ${perRev} should be near the edit size, not the ${d.html.length}-byte document`);
  assert.equal(after.keyframes, 1, 'no per-edit snapshots');
});

test('persistence: reopening the database restores heads, proposals, comments and history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-'));
  const file = path.join(dir, 'h.db');
  const e = new Engine({ store: new SqliteStore(file) });
  const d = e.createDoc({ title: 'T', html: HTML, owner: 'thomas' });
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  const p = idOf(e, d.id, 'Alpha');
  e.addComment({ docId: d.id, user: 'thomas', body: 'check this', blockId: p });
  e.propose({ docId: d.id, author: 'claude', intent: 'shorter', ops: [{ op: 'replace', block: p, html: 'Alpha.' }] });
  edit(e, d.id, [{ op: 'replace', block: idOf(e, d.id, 'Gamma'), html: 'Gamma changed.' }]);
  const html = e.doc(d.id).html;
  e.store.db.close();
  const e2 = new Engine({ store: new SqliteStore(file) });
  assert.equal(e2.doc(d.id).html, html);
  assert.equal(e2.listProposals(d.id).length, 1);
  assert.equal(e2.listComments(d.id).length, 1);
  assert.equal(e2.history(d.id).length, 2);
  assert.ok(e2.verify(d.id).ok);
  assert.equal(e2.createDoc({ title: 'N', html: '<p>x</p>', owner: 'o' }).id, 'd2', 'counters survive restart');
});

test('audit trail is hash-chained and append-only; tampering is detected', () => {
  const { e, id } = setup();
  edit(e, id, [{ op: 'replace', block: idOf(e, id, 'Alpha'), html: 'x' }]);
  assert.throws(() => e.store.db.exec("UPDATE audit SET actor = 'mallory' WHERE seq = 1"), /append-only/);
  assert.throws(() => e.store.db.exec('DELETE FROM revisions'), /append-only/);
  assert.ok(e.verify(id).ok);
  e.store.db.exec('DROP TRIGGER audit_no_update');
  e.store.db.exec("UPDATE audit SET actor = 'mallory' WHERE seq = 2");
  const v = e.verify(id);
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((p) => p.kind === 'audit'));
});

test('restore makes an old revision current as a new revision; old proposals cannot match it by accident', () => {
  const { e, id } = setup();
  const p = idOf(e, id, 'Alpha');
  edit(e, id, [{ op: 'replace', block: p, html: 'first' }]);
  const prop = e.propose({ docId: id, author: 'claude', intent: 'tweak', ops: [{ op: 'replace', block: p, html: 'tweak' }] }).proposal;
  edit(e, id, [{ op: 'replace', block: p, html: 'second' }]);
  assert.equal(e.restoreRevision(id, 2, 'paul').ok, false, 'editors cannot restore');
  const r = e.restoreRevision(id, 2, 'thomas');
  assert.ok(r.ok);
  assert.match(e.doc(id).html, /first/);
  assert.equal(e.history(id).length, 4, 'restore is a new revision, nothing is erased');
  assert.equal(e.accept(prop.id, 'thomas').reason, 'stale');
  assert.equal(e.at(id, 3).includes('second'), true, 'the superseded version is still readable');
  assert.ok(e.verify(id).ok);
});

test('revert one revision: untouched blocks revert, re-edited ones are reported, deleted blocks come back with their id', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const g = idOf(e, id, 'Gamma');
  const rev = edit(e, id, [{ op: 'replace', block: a, html: 'A2' }, { op: 'delete', block: g }]);
  edit(e, id, [{ op: 'replace', block: a, html: 'A3' }]);
  const out = e.revertRevision(id, rev, 'thomas');
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(out.partial, true);
  assert.equal(out.skipped.length, 1, 'the re-edited block is reported');
  assert.equal(e.accept(out.proposal.id, 'thomas').ok, true);
  assert.match(e.doc(id).html, new RegExp(`data-b="${g}"[^>]*>Gamma delta`), 'deleted block is back under its old id');
  assert.match(e.doc(id).html, /A3/, 'the later edit was left alone');
  assert.equal(e.revertRevision(id, 1, 'thomas').ok, false);
});

test('tombstones, split/merge lineage and comment re-anchoring', () => {
  const { e, id } = setup();
  const g = idOf(e, id, 'Gamma');
  const c1 = e.addComment({ docId: id, user: 'marie', body: 'why gamma?', blockId: g, quote: 'delta' }).comment;
  edit(e, id, [{ op: 'split', block: g, html: ['Gamma', 'delta.'] }]);
  let t = e.listComments(id).find((x) => x.id === c1.id);
  assert.equal(t.anchorState.state, 'moved', 'the quoted passage moved to the new block');
  assert.notEqual(t.anchorState.blockId, g);
  edit(e, id, [{ op: 'delete', block: t.anchorState.blockId }]);
  const g2 = e.listComments(id).find((x) => x.id === c1.id);
  assert.equal(g2.anchorState.state, 'edited', 'the first half still exists but the quote is gone');
  const a = idOf(e, id, 'Alpha');
  const c2 = e.addComment({ docId: id, user: 'marie', body: 'alpha?', blockId: a }).comment;
  edit(e, id, [{ op: 'delete', block: a }]);
  t = e.listComments(id).find((x) => x.id === c2.id);
  assert.equal(t.anchorState.state, 'orphaned');
  assert.match(t.anchorState.lastText, /Alpha beta/);
  assert.ok(e.tombstones(id).some((x) => x.blockId === a));
  assert.equal(e.listComments(id).length, 2, 'orphaned comments are kept');
});

test('comments: roles, replies, edits with history, soft delete, resolve', () => {
  const { e, id } = setup();
  e.addMember(id, 'eve', 'viewer');
  const a = idOf(e, id, 'Alpha');
  assert.equal(e.addComment({ docId: id, user: 'eve', body: 'hi', blockId: a }).reason, 'forbidden');
  assert.equal(e.addComment({ docId: id, user: 'marie', body: 'x', blockId: 'b999' }).reason, 'invalid');
  assert.equal(e.addComment({ docId: id, user: 'marie', body: 'x', blockId: a, quote: 'nope' }).reason, 'invalid');
  const root = e.addComment({ docId: id, user: 'marie', body: 'first', blockId: a }).comment;
  const rep = e.addComment({ docId: id, user: 'thomas', body: 'reply', threadId: root.id }).comment;
  assert.equal(rep.threadId, root.id);
  assert.equal(e.editComment(root.id, 'thomas', 'hijack').reason, 'forbidden');
  e.editComment(root.id, 'marie', 'first v2');
  assert.equal(e.store.getComment(root.id).edits.length, 1);
  assert.ok(e.resolveThread(root.id, 'paul').ok);
  assert.equal(e.listComments(id, { includeResolved: false }).length, 0);
  e.deleteComment(rep.id, 'thomas');
  assert.equal(e.listComments(id)[0].replies[0].body, null);
  assert.ok(e.auditLog(id).some((x) => x.type === 'comment.delete'));
});

test('an @mention makes the agent answer in the thread and propose an edit linked to it; agents never trigger agents', async () => {
  const seen = [];
  const commentResponder = async ({ comment, block }) => {
    seen.push(comment.author);
    return { reply: 'On it', intent: 'tighten', ops: [{ op: 'replace', block: block.id, html: 'Alpha.' }] };
  };
  const { e, id } = setup({ commentResponder });
  const a = idOf(e, id, 'Alpha');
  const root = e.addComment({ docId: id, user: 'marie', body: '@claude tighten this', blockId: a }).comment;
  await e.settle();
  assert.deepEqual(seen, ['marie'], "the agent's own reply did not trigger it again");
  const prop = e.listProposals(id)[0];
  assert.equal(prop.threadId, root.id);
  assert.equal(prop.author, 'claude');
  assert.equal(e.store.getComment(root.id).proposalIds[0], prop.id);
  assert.equal(e.listComments(id)[0].replies[0].author, 'claude');
  assert.equal(e.accept(prop.id, 'claude').reason, 'forbidden');
  assert.ok(e.accept(prop.id, 'thomas').ok);
});

test('attr, patch, move, merge ops; a style change does not stale a wording proposal', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const wording = e.propose({ docId: id, author: 'claude', intent: 'reword', ops: [{ op: 'replace', block: a, html: 'Alpha reworded.' }] }).proposal;
  edit(e, id, [{ op: 'attr', block: a, set: { class: 'lead' } }]);
  assert.match(e.doc(id).html, new RegExp(`data-b="${a}"[^>]*class="lead"|class="lead"[^>]*data-b="${a}"`));
  assert.equal(e.freshness(wording.id).clean, true, 'format change leaves the text proposal fresh');
  assert.ok(e.accept(wording.id, 'thomas').ok);
  const style = [...e.doc(id).html.matchAll(/<style data-b="(b\d+)"/g)][0][1];
  edit(e, id, [{ op: 'patch', block: style, find: 'color: red', replace: 'color: blue' }]);
  assert.match(e.doc(id).html, /color: blue/);
  assert.equal(e.directEdit({ docId: id, user: 'thomas', ops: [{ op: 'patch', block: style, find: 'color: red', replace: 'x' }] }).ok, false);
  const g = idOf(e, id, 'Gamma');
  edit(e, id, [{ op: 'move', block: g, after: a }]);
  assert.ok(e.doc(id).html.indexOf(`data-b="${g}"`) < e.doc(id).html.indexOf('Method'));
  edit(e, id, [{ op: 'merge', block: a, absorb: [g], html: 'Alpha and Gamma.' }]);
  assert.doesNotMatch(e.doc(id).html, /Gamma delta/);
  assert.ok(e.verify(id).ok);
});

test('transform: one wording rule, expanded at apply time; re-approval if its expansion changes', () => {
  const { e, id } = setup();
  const p = e.propose({ docId: id, author: 'claude', requester: 'thomas', intent: 'beta → BETA', ops: [{ op: 'transform', find: 'beta', replace: 'BETA' }] }).proposal;
  assert.equal(e.diff(p.id).changes.length, 2);
  edit(e, id, [{ op: 'replace', block: idOf(e, id, 'Epsilon'), html: 'Epsilon beta beta.' }]);
  const r = e.accept(p.id, 'thomas');
  assert.ok(!r.ok);
  assert.ok(['expansion-changed', 'stale'].includes(r.reason), r.reason);
  const p2 = e.propose({ docId: id, author: 'claude', intent: 'again', ops: [{ op: 'transform', find: 'beta', replace: 'BETA' }] }).proposal;
  assert.ok(e.accept(p2.id, 'thomas').ok);
  assert.doesNotMatch(e.doc(id).html, /beta/);
});

test('restyle proposals may only contain in-place ops; partial accept leaves the rest open', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha'); const g = idOf(e, id, 'Gamma');
  const bad = e.propose({ docId: id, author: 'claude', kind: 'restyle', intent: 'tone', ops: [{ op: 'delete', block: a }] });
  assert.equal(bad.ok, false);
  const p = e.propose({ docId: id, author: 'claude', kind: 'restyle', intent: 'tone', ops: [{ op: 'replace', block: a, html: 'A!' }, { op: 'replace', block: g, html: 'G!' }] }).proposal;
  const r = e.accept(p.id, 'thomas', { items: [1] });
  assert.ok(r.ok);
  assert.match(e.doc(id).html, /G!/);
  assert.doesNotMatch(e.doc(id).html, /A!/);
  assert.equal(e.proposal(p.id).status, 'open');
  assert.equal(e.proposal(p.id).ops.length, 1);
  assert.ok(e.accept(p.id, 'thomas').ok);
  assert.equal(e.proposal(p.id).status, 'accepted');
});

test('a stale proposal is refreshed per item, and lineage tells the regenerator where content went', async () => {
  let ctx;
  const regenerator = async (c) => { ctx = c; return { items: { 0: [{ op: 'replace', block: c.proposal.ops[0].block, html: 'regenerated' }] } }; };
  const { e, id } = setup({ regenerator });
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', intent: 'x', ops: [{ op: 'replace', block: a, html: 'mine' }, { op: 'replace', block: idOf(e, id, 'Gamma'), html: 'G2' }] }).proposal;
  edit(e, id, [{ op: 'replace', block: a, html: 'someone else' }]);
  await e.settle();
  assert.deepEqual(ctx.staleItems, [0]);
  assert.equal(e.proposal(p.id).version, 2);
  assert.ok(e.freshness(p.id).clean);
  assert.equal(e.proposal(p.id).ops.length, 2);
});

test('rewrite keeps ids and comments for unchanged and lightly edited blocks', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha'); const g = idOf(e, id, 'Gamma');
  const c = e.addComment({ docId: id, user: 'marie', body: 'note', blockId: g }).comment;
  const next = HTML.replace('Alpha beta.', 'Alpha beta, slightly longer.').replace('<h1>Report</h1>', '<h1>Report</h1><p>New first paragraph.</p>');
  const r = e.directEdit({ docId: id, user: 'thomas', ops: [{ op: 'rewrite', html: next }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(e.doc(id).html, new RegExp(`data-b="${a}"[^>]*>Alpha beta, slightly longer`));
  assert.equal(e.listComments(id).find((x) => x.id === c.id).anchorState.state, 'ok');
  assert.equal(e.directEdit({ docId: id, user: 'paul', ops: [{ op: 'rewrite', html: next }] }).reason, 'forbidden');
  assert.ok(e.verify(id).ok);
});

test('a failed transaction leaves memory and storage consistent', () => {
  const { e, id } = setup();
  const before = e.doc(id).html;
  const orig = e.store.appendAudit.bind(e.store);
  e.store.appendAudit = () => { throw new Error('disk full'); };
  assert.throws(() => e.directEdit({ docId: id, user: 'thomas', ops: [{ op: 'replace', block: idOf(e, id, 'Alpha'), html: 'x' }] }), /disk full/);
  e.store.appendAudit = orig;
  assert.equal(e.doc(id).html, before);
  assert.equal(e.history(id).length, 1);
  assert.ok(e.verify(id).ok);
});

test('user erasure pseudonymizes the display name; the audit hash chain stays valid', () => {
  const { e, id } = setup();
  edit(e, id, [{ op: 'replace', block: idOf(e, id, 'Alpha'), html: 'x' }], 'paul');
  const alias = e.store.eraseUser('paul');
  assert.match(alias, /^erased-/);
  assert.equal(e.store.getUser("paul").display_name, alias);
  assert.ok(e.verify(id).ok);
});

test('migration from the old JSON state keeps documents, history and proposals, and verifies', () => {
  const old = new Engine();
  const d = old.createDoc({ title: 'Legacy', html: HTML, owner: 'thomas' });
  const html1 = d.html;
  const legacy = {
    docs: { d1: { ...d, members: d.members, revisions: [
      { rev: 1, at: 1, author: 'thomas', source: 'create', ops: [], html: html1 },
      { rev: 2, at: 2, author: 'thomas', source: 'direct', ops: [{ op: 'replace', block: 'b4', html: 'Alpha v2.' }], changes: [], html: html1.replace('Alpha beta.', 'Alpha v2.') },
    ] } },
    proposals: { p1: { id: 'p1', docId: 'd1', author: 'claude', requester: 'thomas', intent: 'x', ops: [{ op: 'replace', block: 'b5', html: 'z', expect: 1 }], baseRev: 2, version: 1, status: 'open', history: [], createdAt: 3 } },
    counters: { doc: 1, proposal: 1 },
  };
  legacy.docs.d1.html = html1.replace('Alpha beta.', 'Alpha v2.');
  legacy.docs.d1.rev = 2;
  const store = new SqliteStore(':memory:');
  assert.deepEqual(migrateLegacy(store, legacy), { docs: 1, proposals: 1, revisions: 2 });
  assert.deepEqual(migrateLegacy(store, legacy), { docs: 0, proposals: 0, revisions: 0 }, 'idempotent');
  const e = new Engine({ store });
  assert.equal(e.history('d1').length, 2);
  assert.equal(e.at('d1', 1), html1);
  assert.ok(e.verify('d1').ok, JSON.stringify(e.verify('d1')));
  assert.equal(e.listProposals('d1').length, 1);
  assert.equal(e.createDoc({ title: 'n', html: '<p>x</p>', owner: 'o' }).id, 'd2');
});

test('preview shows the document as it would be, without applying it', () => {
  const { e, id } = setup();
  const a = idOf(e, id, 'Alpha');
  const p = e.propose({ docId: id, author: 'claude', intent: 'x', ops: [{ op: 'replace', block: a, html: 'previewed' }] }).proposal;
  const pv = e.preview(p.id);
  assert.ok(pv.ok);
  assert.match(pv.html, /previewed/);
  assert.deepEqual(pv.changed, [a]);
  assert.doesNotMatch(e.doc(id).html, /previewed/);
});
