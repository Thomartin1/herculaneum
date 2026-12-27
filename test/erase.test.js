// Deleting a document and erasing an account, second half (F59): the cases around a running server, a CLI session,
// workspaces and older databases. A separate file because the sign-in route allows ten attempts a minute per process,
// and these servers sign people in with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/engine.js';
import { SqliteStore } from '../src/store.js';
import { eraseAccount } from '../src/erase.js';
import { passwordServer as setup } from './helpers.js';

test('a purge also clears copies left by a database used before secure_delete was on', async () => {
  const t = await setup(['ann']);
  try {
    const { ann } = t.people;
    const store = t.app.engine.store;
    store.db.exec('PRAGMA secure_delete = OFF'); // how an older database behaved when this text was written
    const id = (await ann.post('/api/docs', { title: 'OLD-TITLE-MARKER', html: '<p>OLD-BODY-MARKER and some more words to fill the page</p>' })).body.id;
    const block = Object.keys((await ann.get(`/api/docs/${id}`)).body.meta)[0];
    assert.equal((await ann.post(`/api/docs/${id}/edit`, { ops: [{ op: 'replace', block, html: 'new' }] })).status, 200);
    store.db.exec('PRAGMA secure_delete = ON; PRAGMA wal_checkpoint(TRUNCATE)');
    assert.ok(t.holds('OLD-BODY-MARKER'), 'the replaced text is still in a free part of the file');
    await t.admin('purge', id, '--yes');
    assert.ok(!t.holds('OLD-BODY-MARKER') && !t.holds('OLD-TITLE-MARKER'), 'no free page keeps the old text');
  } finally { t.close(); }
});

test('admin erase-user beside a running server: the server stops listing the erased person, and a later erasure still finds the real owners', async () => {
  const t = await setup(['ann', 'bob', 'cy']);
  try {
    const { ann, bob, cy } = t.people;
    const shared = (await ann.post('/api/docs', { title: 'Shared', html: '<p>one</p><p>two</p>' })).body.id;
    await ann.post(`/api/docs/${shared}/members`, { user: 'bob@acme.com', role: 'owner' });
    await ann.post(`/api/docs/${shared}/members`, { user: 'cy@acme.com', role: 'editor' });
    assert.equal((await ann.get(`/api/docs/${shared}/members`)).body.members.length, 3); // the server now holds the document
    await t.admin('erase-user', 'cy@acme.com');
    const block = Object.keys((await ann.get(`/api/docs/${shared}`)).body.meta)[0];
    assert.equal((await ann.post(`/api/docs/${shared}/edit`, { ops: [{ op: 'replace', block, html: 'edited' }] })).status, 200);
    assert.ok(!(await ann.get(`/api/docs/${shared}/members`)).body.members.some((m) => m.id === cy.id), 'the next edit did not put the erased person back');

    await t.admin('erase-user', 'bob@acme.com');
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' })).status, 200);
    assert.equal(t.app.engine.store.isHidden(shared), true, 'with the other owner erased, the last real owner took the document with them');
  } finally { t.close(); }
});

test('a CLI or agent session cannot erase the account or change the password, a browser can', async () => {
  const t = await setup(['ann']);
  try {
    const { ann } = t.people;
    const token = decodeURIComponent(ann.cookies().find((c) => c.name.endsWith('session_token')).value); // what a device sign-in hands a CLI
    const bearer = { authorization: `Bearer ${token}` };
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' }, bearer)).status, 403);
    assert.equal((await ann.post('/api/account/password', { password: 'a long enough password', current: ann.password }, bearer)).status, 403);
    assert.equal((await ann.get('/api/me')).status, 200);
  } finally { t.close(); }
});

test('erasing a person also takes their real name out of the workspace made for them, and the workspace log never held it', async () => {
  const t = await setup(['ann'], { workspaces: 'multi' });
  try {
    const { ann } = t.people;
    const s = t.app.engine.store;
    assert.ok(s.db.prepare("SELECT 1 FROM workspaces WHERE name LIKE 'ann%'").get(), 'her space is named after her');
    const space = s.db.prepare("SELECT id FROM workspaces WHERE name LIKE 'ann%'").get().id;
    assert.equal((await ann.post(`/api/workspaces/${space}`, { joinDomain: 'acme.com' })).status, 200);
    assert.deepEqual(JSON.parse(s.db.prepare("SELECT data FROM audit WHERE doc_id = ? AND type = 'workspace.update'").get(`ws:${space}`).data), { renamed: false, joinDomain: 'acme.com' }, 'a domain-only change is not logged as a rename');
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' })).status, 200);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM workspaces WHERE name LIKE '%ann%'").get().n, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE doc_id LIKE 'ws:%' AND data LIKE '%ann%'").get().n, 0);
  } finally { t.close(); }
});

test('a deleted document keeps its waiting invitation, and re-addressing at startup reaches it', async () => {
  const store = new SqliteStore(':memory:');
  const e = new Engine({ store });
  const d = e.createDoc({ title: 'Plan', html: '<p>x</p>', owner: 'ann' });
  e.invite(d.id, 'new@acme.com', 'viewer', 'ann');
  assert.equal(e.deleteDoc(d.id, 'ann', { title: 'Plan' }).ok, true);
  e.claimInvites('new', 'new@acme.com');
  assert.equal(store.invitesFor('new@acme.com').length, 1, 'the invitation waits for a restore');
  store.setSetting('addressing', 'older');
  assert.doesNotThrow(() => new Engine({ store }), 'startup does not stop on a deleted document');
  assert.notEqual(store.getSetting('addressing'), 'older');
});

test('an erased person left as owner of a restored document does not count as someone who can manage it', async () => {
  const store = new SqliteStore(':memory:');
  const e = new Engine({ store });
  const d = e.createDoc({ title: 'Plan', html: '<p>x</p>', owner: 'ann' });
  e.addMember(d.id, 'bob', 'owner');
  store.ensureUser('bob'); store.eraseUser('bob'); // bob's account was erased while the document was out of sight
  const out = await eraseAccount({ engine: e, store, auth: { deleteAccount: async () => {} }, user: 'ann', email: null });
  assert.deepEqual(out.hidden, [d.id], 'nobody who can still sign in owns it, so it goes with ann');
});

test('deleted documents stop counting toward the limits, and are erased oldest first only when the room is needed', () => {
  const store = new SqliteStore(':memory:');
  const e = new Engine({ store, limits: { docs: 2 } });
  const page = (n) => `<p>${n}</p>`;
  const a = e.createDoc({ title: 'A', html: page('a'), owner: 'ann' });
  const b = e.createDoc({ title: 'B', html: page('b'), owner: 'ann' });
  assert.throws(() => e.createDoc({ title: 'full', html: page('x'), owner: 'ann' }), /limited to 2 documents/);
  assert.equal(e.deleteDoc(a.id, 'ann', { title: 'A' }).ok, true);
  assert.equal(store.usage('w1').docs, 1, 'a deleted document no longer counts');
  const c = e.createDoc({ title: 'C', html: page('c'), owner: 'ann' });
  assert.equal(store.loadDoc(a.id), null, 'making room erased the oldest deleted document for good');
  assert.ok(store.loadDoc(b.id) && store.loadDoc(c.id), 'live documents are never touched');
  const entry = store.deletionLog().find((r) => r.id === a.id);
  assert.ok(entry.by === 'ann' && entry.purgedAt, 'the log still says who deleted it, and that it is erased');
});

test('deleted documents are kept while there is room, and bytes are measured the same way', () => {
  const store = new SqliteStore(':memory:');
  const e = new Engine({ store, limits: { bytes: 2500 } });
  const body = `<p>${'x'.repeat(900)}</p>`;
  const a = e.createDoc({ title: 'A', html: body, owner: 'ann' });
  const b = e.createDoc({ title: 'B', html: body, owner: 'ann' });
  e.deleteDoc(a.id, 'ann', { title: 'A' });
  assert.ok(store.usage('w1').bytes < 1500, 'only B counts');
  assert.ok(store.loadDoc(a.id), 'still stored, restorable');
  e.createDoc({ title: 'C', html: body, owner: 'ann' }); // live 2 x ~1 KB fits; with the deleted one it would not
  assert.equal(store.loadDoc(a.id), null, 'erased to make room');
  assert.ok(store.loadDoc(b.id));
});

test('after an account is deleted, admin erase-user <email> --purge still finds the documents it hid, by a keyed fingerprint', async () => {
  const t = await setup(['ann']);
  try {
    const { ann } = t.people;
    const id = (await ann.post('/api/docs', { title: 'FP-TITLE-MARKER', html: '<p>FP-BODY-MARKER</p>' })).body.id;
    const earlier = (await ann.post('/api/docs', { title: 'FP2-TITLE-MARKER', html: '<p>FP2-BODY-MARKER</p>' })).body.id;
    assert.equal((await ann.post(`/api/docs/${earlier}/delete`, { title: 'FP2-TITLE-MARKER' })).status, 200);
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' })).status, 200);
    const log = t.app.engine.store.db.prepare('SELECT owner_fp FROM deleted_docs WHERE doc_id = ?').get(id).owner_fp;
    assert.match(log, /^[0-9a-f]{64}$/);
    assert.match(await t.admin('erase-user', 'ann@acme.com'), new RegExp(`Deleted documents of theirs: ${id}, ${earlier}`));
    assert.ok(t.holds('FP-BODY-MARKER'), 'without --purge nothing is erased');
    await assert.rejects(t.admin('erase-user', 'someone@else.com', '--purge'), /no account/);
    assert.match(await t.admin('erase-user', 'ann@acme.com', '--purge'), new RegExp(`Erased for good: ${id}, ${earlier}`));
    assert.ok(!t.holds('FP-BODY-MARKER') && !t.holds('FP-TITLE-MARKER') && !t.holds('FP2-BODY-MARKER'), 'including the one deleted before the account');
    assert.equal(t.app.engine.store.db.prepare('SELECT owner_fp FROM deleted_docs WHERE doc_id = ?').get(id).owner_fp, null, 'the fingerprint goes with the document');
  } finally { t.close(); }
});

test('a person who erased their account and signed up again at the same address: admin erase-user --purge also erases the documents hidden under that address', async () => {
  const t = await setup(['ann']);
  try {
    const { ann } = t.people;
    const old = (await ann.post('/api/docs', { title: 'AGAIN-TITLE-MARKER', html: '<p>AGAIN-BODY-MARKER</p>' })).body.id;
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' })).status, 200);
    await t.admin('add-user', 'ann@acme.com', 'Ann');
    const fresh = t.said.at(-1);
    assert.ok(fresh.password, 'the address has an account again');
    assert.ok(t.holds('AGAIN-BODY-MARKER'), 'the old document is still in the file before the erasure');
    assert.match(await t.admin('erase-user', 'ann@acme.com', '--purge'), new RegExp(`Hidden: none\\.[^]*Deleted earlier under this address: ${old} \\(erased for good\\)`));
    assert.ok(!t.holds('AGAIN-BODY-MARKER') && !t.holds('AGAIN-TITLE-MARKER'), 'the document of the earlier account is gone from the file');
    assert.equal(t.app.engine.store.db.prepare('SELECT owner_fp FROM deleted_docs WHERE doc_id = ?').get(old).owner_fp, null);
  } finally { t.close(); }
});

test('a full workspace refuses a new document without erasing the deleted ones that could not make room', () => {
  const store = new SqliteStore(':memory:');
  const e = new Engine({ store, limits: { docs: 3 } });
  const [a, , c] = ['A', 'B', 'C'].map((t) => e.createDoc({ title: t, html: `<p>${t}</p>`, owner: 'ann' }));
  e.deleteDoc(a.id, 'ann', { title: 'A' });
  e.limits = { docs: 2 }; // B and C are live: erasing A would not help
  assert.throws(() => e.createDoc({ title: 'D', html: '<p>d</p>', owner: 'ann' }), /limited to 2 documents/);
  assert.ok(store.loadDoc(a.id) && store.unhideDoc(a.id), 'the deleted document is still there and restorable');
  assert.ok(c);
});

test('making room does not rewrite the whole database inside the request; an admin purge does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-room-'));
  try {
    const store = new SqliteStore(path.join(dir, 'h.db'));
    const e = new Engine({ store, limits: { docs: 1 } });
    const ran = []; const exec = store.db.exec.bind(store.db);
    store.db.exec = (sql) => { ran.push(sql); return exec(sql); };
    const a = e.createDoc({ title: 'A', html: '<p>a</p>', owner: 'ann' });
    e.deleteDoc(a.id, 'ann', { title: 'A' });
    e.createDoc({ title: 'B', html: '<p>b</p>', owner: 'ann' });
    assert.equal(store.loadDoc(a.id), null, 'A was erased to make room');
    assert.ok(!ran.includes('VACUUM'), 'without a VACUUM in the request');
    const b = store.docIds()[0];
    e.deleteDoc(b, 'ann', { title: 'B' });
    e.purgeDoc(b);
    assert.ok(ran.includes('VACUUM'), 'the admin purge compacts');
    store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
