import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Engine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';

const image = () => `data:image/png;base64,${randomBytes(60_000).toString('base64')}`;
const page = (v, ...imgs) => `<h1>Report</h1><p>version ${v}</p>${imgs.map((s) => `<img src="${s}">`).join('')}`;
const make = () => new Engine({ store: new SqliteStore(':memory:') });
const count = (e, sql) => Number(e.store.db.prepare(sql).get().n);
const push = (e, id, html) => assert.equal(e.directEdit({ docId: id, user: 'me', ops: [{ op: 'rewrite', html }] }).ok, true);
/** Everything saved as text or compressed text, apart from the files themselves. */
const stored = (e) => count(e, 'SELECT (SELECT SUM(LENGTH(html)) FROM documents) + (SELECT SUM(LENGTH(ops) + LENGTH(changes)) FROM revisions) + (SELECT COALESCE(SUM(LENGTH(data)), 0) FROM blobs) AS n');

test('an embedded file is stored once, whatever the number of versions and documents', () => {
  const e = make(); const a = image();
  const d = e.createDoc({ title: 'one', html: page(1, a, a), owner: 'me' });
  e.createDoc({ title: 'two', html: page(1, a), owner: 'me' });
  for (let v = 2; v <= 25; v++) push(e, d.id, page(v, a, a));
  assert.equal(count(e, 'SELECT COUNT(*) AS n FROM assets'), 1);
  assert.ok(stored(e) < a.length / 2, `${stored(e)} bytes of text for a ${a.length} byte image`);
  assert.ok(e.doc(d.id).html.includes(a));
  e.trim(); e.store.db.prepare('SELECT 1').get();
  assert.ok(e.store.loadDoc(d.id).html.includes(a), 'read back from the database');
  assert.ok(e.stateAt(d.id, 3).html.includes(a));
  assert.deepEqual(e.verify(d.id).problems, []);
  // Counted once per document that uses it, at its real size.
  assert.ok(e.store.usage('w1').bytes < 3 * 60_000);
  assert.ok(e.store.usage('w1').bytes > 2 * 60_000);
});

test('new files are stored, old versions keep theirs, and typed references are only text', () => {
  const e = make(); const a = image(); const b = image();
  const d = e.createDoc({ title: 'one', html: page(1, a), owner: 'me' });
  push(e, d.id, page(2, b));
  assert.equal(count(e, 'SELECT COUNT(*) AS n FROM assets'), 2);
  assert.ok(e.stateAt(d.id, 1).html.includes(a) && !e.stateAt(d.id, 1).html.includes(b));
  const fake = `~asset:AAAAAAAAAAAAAAAAAAAAAA:${'0'.repeat(64)}~`;
  push(e, d.id, `<p>${fake}</p>`);
  assert.ok(e.store.loadDoc(d.id).html.includes(fake));
  assert.deepEqual(e.verify(d.id).problems, []);
});

test('a file written in an unusual way is left where it is, exactly', () => {
  const e = make();
  const odd = `data:image/png;base64,${'A'.repeat(3000)}B=`; // does not survive decoding and encoding again
  const d = e.createDoc({ title: 'odd', html: page(1, odd), owner: 'me' });
  assert.ok(e.store.loadDoc(d.id).html.includes(odd));
  assert.equal(count(e, 'SELECT COUNT(*) AS n FROM assets'), 0);
});

test('a proposal with an embedded file keeps it, and applies', () => {
  const e = make(); const a = image();
  const d = e.createDoc({ title: 'one', html: page(1), owner: 'me' });
  const r = e.propose({ docId: d.id, author: 'me', intent: 'add a picture', ops: [{ op: 'rewrite', html: page(2, a) }] });
  assert.equal(r.ok, true, r.message);
  const id = r.proposal.id;
  assert.ok(Number(count(e, 'SELECT LENGTH(data) AS n FROM proposals')) < a.length / 2);
  assert.ok(e.store.loadProposal(id).ops[0].html.includes(a));
  assert.equal(e.accept(id, 'me', { seenVersion: 1 }).ok, true);
  assert.ok(e.doc(d.id).html.includes(a));
  assert.deepEqual(e.verify(d.id).problems, []);
});
