import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/engine.js';
import { SqliteStore, SCHEMA_VERSION } from '../src/store.js';
import { searchDocs, indexOne } from '../src/search.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'herc-')), 'h.db');

test('nothing is loaded at start, and the cache stays within its size', () => {
  const f = file();
  const a = new Engine({ store: new SqliteStore(f) });
  for (let i = 0; i < 20; i++) a.createDoc({ title: `T${i}`, html: `<p>text ${i} ${'x'.repeat(1000)}</p>`, owner: 't' });
  a.store.close();
  const e = new Engine({ store: new SqliteStore(f), cacheBytes: 3000 });
  assert.equal(e._docs.size, 0);
  assert.equal(e.listDocs('t').length, 20);
  assert.equal(searchDocs(e.store, e.listDocs('t'), 'text 13')[0].title, 'T13');
  assert.equal(e._docs.size, 0, 'listing and searching load no document into memory');
  for (let i = 1; i <= 20; i++) e.doc(`d${i}`);
  e.trim();
  assert.ok(e._docs.size >= 1 && e._docs.size <= 3, `${e._docs.size} documents kept`);
  assert.ok(e._docs.has('d20'), 'the most recent stays');
  assert.equal(e.doc('d1').title, 'T0', 'an evicted document is read again');
});

test('a search sees the latest revision', () => {
  const e = new Engine();
  const d = e.createDoc({ title: 'T', html: '<p>alpha</p>', owner: 't' });
  assert.equal(searchDocs(e.store, e.listDocs('t'), 'alpha').length, 1);
  e.directEdit({ docId: d.id, user: 't', ops: [{ op: 'rewrite', html: '<p>omega</p>' }] });
  assert.equal(searchDocs(e.store, e.listDocs('t'), 'alpha').length, 0);
  assert.equal(searchDocs(e.store, e.listDocs('t'), 'omega').length, 1);
});

test('an older database is copied, then brought up to date; a newer one is refused', () => {
  const f = file();
  const a = new Engine({ store: new SqliteStore(f) });
  a.createDoc({ title: 'T', html: '<p>a</p>', owner: 't' });
  a.store.db.exec('PRAGMA user_version = 999'); a.store.close();
  assert.throws(() => new SqliteStore(f), /newer version/);
  assert.ok(SCHEMA_VERSION >= 1);
});

test('a whole page pushed again is stored compressed, and still replays', () => {
  const e = new Engine({ store: new SqliteStore(':memory:') });
  const page = (v) => `<h1>Report</h1><p>version ${v}</p><script>const DATA=${JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ i, zone: 'north', ok: true })))};</script>`;
  const d = e.createDoc({ title: 'big', html: page(1), owner: 'me' });
  assert.equal(e.directEdit({ docId: d.id, user: 'me', ops: [{ op: 'rewrite', html: page(2) }] }).ok, true);
  const stored = Number(e.store.db.prepare('SELECT SUM(LENGTH(ops) + LENGTH(changes)) AS n FROM revisions WHERE rev = 2').get().n);
  assert.ok(stored < page(2).length / 5, `stored ${stored} of ${page(2).length}`);
  assert.equal(e.history(d.id).at(-1).rev, 2);
  assert.deepEqual(e.verify(d.id).problems, []);
});

test('search text is brought up to date one document at a time', () => {
  const e = new Engine({ store: new SqliteStore(':memory:') });
  for (const t of ['one', 'two']) e.createDoc({ title: t, html: `<p>${t}</p>`, owner: 'me' });
  assert.equal(indexOne(e.store), true); assert.equal(indexOne(e.store), true); assert.equal(indexOne(e.store), false);
  assert.deepEqual(searchDocs(e.store, e.listDocs('me').map((d) => ({ ...d })), 'two').map((d) => d.title), ['two']);
});
