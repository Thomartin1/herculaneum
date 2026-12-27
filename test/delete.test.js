// Deleting a document and erasing an account (F59). Intent: the owner's words in the task: an owner can delete a
// document (title typed to confirm), a person can erase their own account, `admin restore-doc` brings a document
// back, `admin purge` erases it so that no marker string stays in the database file, other documents still verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import { passwordServer as setup } from './helpers.js';

const IMAGE = `data:image/png;base64,${Buffer.alloc(3000, 7).toString('base64')}`; // over the 2 KB an embedded file needs to be stored once

test('an owner deletes a document by typing its title: it answers 404 to everyone, its link dies, an admin restores it', async () => {
  const t = await setup(['ann', 'bob']);
  try {
    const { ann, bob } = t.people;
    const made = (await ann.post('/api/docs', { title: 'Quarterly plan', html: '<p>PLAN-MARKER</p>' })).body.id;
    await ann.post(`/api/docs/${made}/members`, { user: 'bob@acme.com', role: 'editor' });
    const link = (await ann.post(`/api/docs/${made}/access`, { link: true })).body.link.replace(/^https?:\/\/[^/]+/, '');
    assert.equal((await fetch(t.base + link)).status, 200);

    assert.equal((await ann.post(`/api/docs/${made}/delete`, { title: 'quarterly plan' })).status, 400, 'the title must match exactly');
    assert.equal((await bob.post(`/api/docs/${made}/delete`, { title: 'Quarterly plan' })).status, 403, 'an editor cannot delete');
    assert.equal((await ann.get(`/api/docs/${made}`)).status, 200);

    assert.equal((await ann.post(`/api/docs/${made}/delete`, { title: 'Quarterly plan' })).status, 200);
    for (const who of [ann, bob]) {
      for (const p of [`/api/docs/${made}`, `/d/${made}`, `/frame/${made}`, `/api/docs/${made}/history`]) assert.equal((await who.get(p, { 'sec-fetch-dest': 'iframe' })).status, 404, p);
      assert.deepEqual((await who.get('/api/docs')).body, []);
    }
    assert.equal((await fetch(t.base + link)).status, 404, 'the old link answers 404');
    assert.equal((await ann.post(`/api/docs/${made}/delete`, { title: 'Quarterly plan' })).status, 404);

    const log = await t.admin('deleted');
    assert.deepEqual(log.map((r) => [r.id, r.by, r.purgedAt]), [[made, ann.id, null]]);
    assert.ok(!JSON.stringify(log).includes('PLAN-MARKER') && !JSON.stringify(log).includes('Quarterly'), 'the log holds no content');

    assert.match(await t.admin('restore-doc', made), /is back/);
    assert.equal((await bob.get(`/api/docs/${made}`)).status, 200);
    assert.equal((await bob.get(`/api/docs/${made}/verify`)).body.ok, true);
    assert.equal((await fetch(t.base + link)).status, 404, 'a restored document does not get its old link back');
    const types = (await ann.get(`/api/docs/${made}/audit`)).body.map((e) => e.type);
    assert.deepEqual(types.slice(-2), ['doc.delete', 'doc.restore-deleted']);
    assert.deepEqual((await t.admin('check')).bad, []);
  } finally { t.close(); }
});

test('admin purge leaves no trace of the document in the database file, and every other document still verifies', async () => {
  const t = await setup(['ann', 'bob']);
  try {
    const { ann, bob } = t.people;
    const gone = (await ann.post('/api/docs', { title: 'TITLE-MARKER-GONE', html: `<p>BODY-MARKER-GONE</p><img src="${IMAGE}">` })).body.id;
    const kept = (await ann.post('/api/docs', { title: 'TITLE-MARKER-KEPT', html: `<p>BODY-MARKER-KEPT</p><img src="${IMAGE}">` })).body.id;
    await ann.post(`/api/docs/${gone}/members`, { user: 'bob@acme.com', role: 'commenter' });
    await ann.post(`/api/docs/${gone}/members`, { user: 'invitee-marker-gone@acme.com', role: 'viewer' });
    assert.equal((await bob.post(`/api/docs/${gone}/comments`, { body: 'COMMENT-MARKER-GONE' })).status, 201);
    const block = Object.keys((await ann.get(`/api/docs/${gone}`)).body.meta)[0];
    const edited = await ann.post(`/api/docs/${gone}/edit`, { ops: [{ op: 'replace', block, html: 'EDIT-MARKER-GONE' }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal((await bob.post(`/api/docs/${gone}/proposals`, { intent: 'PROPOSAL-MARKER-GONE', ops: [{ op: 'replace', block, html: 'x' }] })).status, 201);
    await ann.post(`/api/docs/${gone}/access`, { link: true });
    await bob.get('/api/docs?q=BODY-MARKER-GONE'); // builds the search text
    for (const m of ['TITLE-MARKER-GONE', 'BODY-MARKER-GONE', 'COMMENT-MARKER-GONE', 'EDIT-MARKER-GONE', 'PROPOSAL-MARKER-GONE', 'invitee-marker-gone']) assert.ok(t.holds(m), `${m} is in the file before the purge`);
    assert.equal(t.app.engine.store.db.prepare('PRAGMA secure_delete').get().secure_delete, 1);

    await assert.rejects(t.admin('purge', gone), /--yes/);
    assert.match(await t.admin('purge', gone, '--yes'), /is erased/);

    for (const m of ['TITLE-MARKER-GONE', 'BODY-MARKER-GONE', 'COMMENT-MARKER-GONE', 'EDIT-MARKER-GONE', 'PROPOSAL-MARKER-GONE', 'invitee-marker-gone']) assert.ok(!t.holds(m), `${m} is gone from the file`);
    assert.ok(t.holds('TITLE-MARKER-KEPT') && t.holds('BODY-MARKER-KEPT'), 'the other document is still there');
    const s = t.app.engine.store.db;
    for (const [tbl, col] of [['documents', 'id'], ['revisions', 'doc_id'], ['keyframes', 'doc_id'], ['comments', 'doc_id'], ['proposals', 'doc_id'], ['invites', 'doc_id'], ['audit', 'doc_id'], ['doc_text', 'doc_id'], ['doc_props', 'doc_id'], ['doc_assets', 'doc_id'], ['doc_members', 'doc_id'], ['notifications', 'doc_id']]) {
      assert.equal(s.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${col} = ?`).get(gone).n, 0, tbl);
    }
    assert.equal((await ann.get(`/api/docs/${gone}`)).status, 404);
    const entry = (await t.admin('deleted')).find((r) => r.id === gone);
    assert.ok(entry.by === 'system:admin' && entry.purgedAt, 'the log keeps the id, the date and who');
    await assert.rejects(t.admin('restore-doc', gone), /no document/);

    const keptDoc = (await ann.get(`/api/docs/${kept}`)).body;
    assert.ok(keptDoc.html.includes(IMAGE), 'the embedded file the two documents shared is still there');
    assert.equal((await ann.get(`/api/docs/${kept}/verify`)).body.ok, true);
    assert.deepEqual(await t.admin('check'), { documents: 1, bad: [] });
  } finally { t.close(); }
});

test('a person erases their own account: documents only they own are hidden, a co-owned one survives, their name leaves the history', async () => {
  const t = await setup(['ann', 'bob', 'cy']);
  try {
    const { ann, bob, cy } = t.people;
    const mine = (await ann.post('/api/docs', { title: 'Only mine', html: '<p>MINE-MARKER</p>' })).body.id;
    const shared = (await ann.post('/api/docs', { title: 'Ours', html: '<p>OURS</p>' })).body.id;
    await ann.post(`/api/docs/${shared}/members`, { user: 'bob@acme.com', role: 'owner' });
    const bobs = (await bob.post('/api/docs', { title: 'Bobs', html: '<p>BOBS</p>' })).body.id;
    await bob.post(`/api/docs/${bobs}/members`, { user: 'ann@acme.com', role: 'editor' });
    const link = (await ann.post(`/api/docs/${mine}/access`, { link: true })).body.link.replace(/^https?:\/\/[^/]+/, '');

    assert.equal((await ann.post('/api/account/delete', { confirm: 'someone@else.com' })).status, 400);
    assert.equal((await ann.get('/api/me')).status, 200);
    assert.equal((await ann.post('/api/account/delete', { confirm: 'ann@acme.com' })).status, 200);

    assert.equal((await ann.get('/api/me')).status, 401, 'signed out');
    assert.equal((await ann.post('/api/auth/sign-in/email', { email: 'ann@acme.com', password: ann.password })).status, 401, 'their sign-in is deleted');
    assert.equal((await fetch(t.base + link)).status, 404);
    assert.equal((await bob.get(`/api/docs/${mine}`)).status, 404);
    assert.equal((await bob.get(`/api/docs/${shared}`)).status, 200, 'the co-owned document survives');
    for (const id of [shared, bobs]) {
      const members = (await bob.get(`/api/docs/${id}/members`)).body.members;
      assert.ok(!members.some((m) => m.id === ann.id), `ann left ${id}`);
    }
    const hist = (await bob.get(`/api/docs/${shared}/audit`)).body;
    assert.ok(hist.some((e) => e.actor === ann.id), 'the history keeps her id');
    assert.match(t.app.engine.store.getUser(ann.id).display_name, /^erased-/);
    assert.ok(!(await bob.get(`/api/docs/${shared}/members`)).body.members.some((m) => m.name === 'ann'));
    assert.deepEqual((await t.admin('check')).bad, []);

    // The admin command does the same, and --purge also erases what the person alone owned.
    const cys = (await cy.post('/api/docs', { title: 'Cy only', html: '<p>CY-MARKER</p>' })).body.id;
    assert.ok(t.holds('CY-MARKER'));
    assert.match(await t.admin('erase-user', 'cy@acme.com', '--purge'), new RegExp(`${cys}.*erased for good`));
    assert.ok(!t.holds('CY-MARKER'));
    assert.equal((await t.admin('deleted')).find((r) => r.id === cys).purgedAt > 0, true);
    assert.match(await t.admin('erase-user', 'bob@acme.com'), /Hidden: d\d.*admin purge/);
    assert.equal((await t.admin('deleted')).filter((r) => !r.purgedAt).length, 3, 'mine, ours (no other owner after bob) and bobs are hidden, not erased');
  } finally { t.close(); }
});

