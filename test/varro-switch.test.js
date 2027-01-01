// Design 3.1.1 (workspace switch, off by default), question 14 (owner keeps one page out), 3.1 (built-in identity, commenter only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { varroEnv, byStep, triage, item, proposal, PAGE } from './helpers-varro.js';
import { SqliteStore } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { run } from '../src/admin.js';
import { agentName } from '../src/auth.js';

test('Varro is off in a new workspace: a tag gets no answer and no model call', async () => {
  const v = varroEnv({ enable: false, script: byStep() });
  const r = await v.ask('bob', '@varro shorten the summary', { blockId: v.block('Revenue') });
  assert.ok(r.ok);
  assert.equal(v.thread(r.comment.id).replies.length, 0);
  assert.equal(v.provider.calls.length, 0);
  assert.equal(v.store.varroWorkspace(v.doc.workspaceId).enabled, false);
});

test('turning the workspace on lets Varro answer, and off stops it again', async () => {
  const v = varroEnv({ enable: false, script: byStep({ triage: [triage({ next: 'answer', reply: 'It is the third quarter.' })] }) });
  v.store.setVarroWorkspace(v.doc.workspaceId, { enabled: true });
  const on = await v.ask('bob', '@varro which quarter is this?', { blockId: v.block('Revenue') });
  assert.deepEqual(v.said(on.comment.id), ['It is the third quarter.']);
  v.store.setVarroWorkspace(v.doc.workspaceId, { enabled: false });
  const off = await v.ask('bob', '@varro and the next one?', { blockId: v.block('Revenue') });
  assert.deepEqual(v.said(off.comment.id), []);
  assert.equal(v.provider.calls.length, 1);
});

test('the owner can keep one page out with the page setting while the workspace stays on', async () => {
  const v = varroEnv({ script: byStep() });
  v.engine.setPolicy(v.doc.id, { varroOff: true }, 'ana');
  const r = await v.ask('bob', '@varro shorten the summary', { blockId: v.block('Revenue') });
  assert.equal(v.thread(r.comment.id).replies.length, 0);
  assert.equal(v.provider.calls.length, 0);
});

test('the admin command switches a workspace and keeps a page out, and refuses an unknown workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'varro-admin-'));
  const db = join(dir, 'h.db');
  const seed = new SqliteStore(db);
  const engine = new Engine({ store: seed });
  const doc = engine.createDoc({ title: 'Quarterly report', html: PAGE, owner: 'ana' });
  const ws = doc.workspaceId;
  seed.db.close();
  const say = [];
  const admin = (...argv) => run(argv, { env: { HERC_DATA: dir, HERC_DB: db }, out: (m) => say.push(typeof m === 'string' ? m : JSON.stringify(m)) });
  const read = () => { const s = new SqliteStore(db); const r = { on: s.varroWorkspace(ws).enabled, off: !!s.loadDoc(doc.id).policy.varroOff }; s.db.close(); return r; };
  assert.deepEqual(read(), { on: false, off: false });
  await admin('varro', 'on', ws);
  assert.deepEqual(read(), { on: true, off: false });
  await admin('varro', 'page-off', doc.id);
  assert.deepEqual(read(), { on: true, off: true });
  await admin('varro', 'page-on', doc.id);
  await admin('varro', 'off', ws);
  assert.deepEqual(read(), { on: false, off: false });
  await assert.rejects(admin('varro', 'on', 'no-such-workspace'), /workspace id that exists/);
});

test('Varro acts as a commenter: it can comment, but cannot edit, accept or share', async () => {
  const v = varroEnv({ script: byStep({ edit: [() => ({ json: proposal([item(v.engine.listComments(v.doc.id)[0].id, [{ op: 'patch', block: v.block('Revenue'), find: 'twelve', replace: '12' }])]) })] }) });
  await v.ask('bob', '@varro use digits', { blockId: v.block('Revenue') });
  const [p] = v.engine.listProposals(v.doc.id);
  const doc = v.engine.doc(v.doc.id);
  assert.equal(v.engine._role(doc, 'varro'), 'commenter');
  assert.equal(v.engine.directEdit({ docId: v.doc.id, user: 'varro', ops: [{ op: 'patch', block: v.block('Revenue'), find: 'twelve', replace: '12' }] }).ok, false);
  assert.equal(v.engine.accept(p.id, 'varro', { seenVersion: p.version }).ok, false);
  assert.equal(v.engine.listProposals(v.doc.id)[0].status, 'open');
  assert.equal(v.engine.removeMember(v.doc.id, 'bob', 'varro').ok, false);
  assert.equal(v.engine.doc(v.doc.id).members.bob.role, 'commenter');
  v.store.setVarroWorkspace(doc.workspaceId, { enabled: false });
  assert.equal(v.engine._role(doc, 'varro'), null);
});

test('the name varro cannot be taken as a member, an agent token name or a username', () => {
  const v = varroEnv();
  assert.throws(() => v.engine.addMember(v.doc.id, 'Varro', 'editor'), /reserved/);
  assert.throws(() => v.engine.addMember(v.doc.id, 'varro', 'editor', { agent: true }), /reserved/);
  assert.equal(agentName('agent:VARRO'), null);
  assert.equal(agentName('agent:varro'), null);
  assert.equal(agentName('agent:Atlas'), 'Atlas');
});

test('a workspace cap set before the switch existed moves into the workspace record', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'varro-mig-')), 'h.db');
  const s = new SqliteStore(file);
  s.db.exec('DROP TABLE varro_workspace; DROP TABLE varro_item; ALTER TABLE varro_usage DROP COLUMN payer; ALTER TABLE varro_trace DROP COLUMN payer; ALTER TABLE varro_trace DROP COLUMN source_id; ALTER TABLE varro_trace DROP COLUMN tool; ALTER TABLE varro_trace DROP COLUMN bytes; PRAGMA user_version = 7');
  s.db.prepare('INSERT OR REPLACE INTO kv(k, v) VALUES (?, ?)').run('wsetting.w1.varro.cap_eur', '2.5');
  s.db.close();
  const again = new SqliteStore(file);
  assert.equal(again.varroWorkspace('w1').caps.cap_eur, 2.5);
  assert.equal(again.varroWorkspace('w1').enabled, false);
  assert.equal(again.db.prepare("SELECT COUNT(*) n FROM kv WHERE k LIKE 'wsetting.%varro%'").get().n, 0);
});
