import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer } from '../src/server.js';

const BIN = path.resolve('bin/pherc.js');
async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-'));
  const { server, port, auth, engine } = await startServer({ port: 0, dataDir: dir });
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const run = (args, { user = 'me', cwd = dir } = {}) => new Promise((done) => {
    const c = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, HERC_CONFIG: dir, HERC_DATA: dir, HERC_URL: '', HERC_TOKEN: '', HERC_USER: user, PORT: String(port) } });
    let o = ''; let e = '';
    c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { e += x; });
    c.on('close', (code) => { let json = null; try { json = JSON.parse(o); } catch { /* text */ } done({ code, out: o, err: e, json }); });
  });
  const ok = async (...a) => { const r = await run(...a); assert.equal(r.code, 0, r.err || r.out); return r.json ?? r.out; };
  const no = async (re, ...a) => { const r = await run(...a); assert.notEqual(r.code, 0, r.out); assert.match(r.err, re); };
  const signIn = (email, name) => fetch(`http://127.0.0.1:${port}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: auth.url }, body: JSON.stringify({ email, name }) });
  const file = path.join(dir, 'plan.html');
  return { dir, engine, run, ok, no, file, signIn, write: (t2) => fs.writeFileSync(file, t2), read: () => fs.readFileSync(file, 'utf8') };
}
const V1 = '<h1>Plan</h1><p>first version</p>';
const V2 = '<h1>Plan</h1><p>second version</p>';

test('push remembers the file: create, up to date, update, --new, gone', async (t) => {
  const { ok, no, write, engine, file } = await boot(t);
  write(V1);
  assert.equal((await ok(['push', file, '--title', 'Plan'])).status, 'created');
  assert.equal((await ok(['push', file])).status, 'already up to date');
  assert.equal(engine.doc('d1').rev, 1);
  write(V2);
  const u = await ok(['push', 'plan.html']);
  assert.equal(u.status, 'updated'); assert.equal(u.id, 'd1'); assert.equal(u.rev, 2);
  assert.match(await ok(['show', file]), /second version/);
  assert.equal((await ok(['push', file, '--new'])).id, 'd2');
  engine.store.q('DELETE FROM documents WHERE id = ?').run('d2'); engine._load();
  await no(/gone.*--new/s, ['push', file]);
  await no(/unknown option --titel/, ['push', file, '--titel', 'x']);
  assert.match((await ok(['help'])), /pherc pull/);
});

test('push never undoes changes made in the document unless forced; pull never overwrites local ones', async (t) => {
  const { ok, no, write, read, engine, file, dir } = await boot(t);
  write(V1); await ok(['push', file]);
  engine.directEdit({ docId: 'd1', user: 'me', ops: [{ op: 'replace', block: 'b2', html: 'edited online' }] });
  write(V2);
  await no(/has changed since/, ['push', file]);
  await no(/has changed since/, ['push', file, '--propose', 'x']);
  assert.match(engine.doc('d1').html, /edited online/);
  await no(/has changes that are not in d1/, ['pull', file]);
  assert.equal(read(), V2);
  await ok(['pull', file, '--force']);
  assert.match(read(), /edited online/);
  assert.equal((await ok(['push', file])).status, 'already up to date');
  engine.directEdit({ docId: 'd1', user: 'me', ops: [{ op: 'replace', block: 'b2', html: 'again' }] });
  await ok(['pull', file]); // no local changes: just refresh
  assert.match(read(), /again/);
  engine.directEdit({ docId: 'd1', user: 'me', ops: [{ op: 'replace', block: 'b2', html: 'third' }] });
  write(V2);
  assert.equal((await ok(['push', file, '--force'])).status, 'updated');
  assert.match(engine.doc('d1').html, /second version/);
  const copy = path.join(dir, 'copy.html');
  await ok(['pull', 'd1', copy]);
  fs.writeFileSync(copy, fs.readFileSync(copy, 'utf8').replace('second', 'copied'));
  assert.equal((await ok(['push', copy])).id, 'd1', 'a pulled file is linked');
  fs.writeFileSync(path.join(dir, 'mine.html'), 'mine');
  await no(/has changes/, ['pull', 'd1', path.join(dir, 'mine.html')]);
});

test('push --propose leaves the document alone until someone accepts', async (t) => {
  const { ok, no, run, write, read, engine, file } = await boot(t);
  write(V1);
  await no(/not linked/, ['push', file, '--propose', 'x']);
  await ok(['push', file]); write(V2);
  await no(/needs a short reason/, ['push', file, '--propose']);
  const p = await ok(['push', file, '--propose', 'better wording']);
  assert.equal(p.status, 'proposed'); assert.match(engine.doc('d1').html, /first version/);
  await no(/has changes/, ['pull', file]);
  // Accepting is a person's act in the browser; the terminal says where.
  const asked = await run(['accept', p.proposal]);
  assert.equal(asked.code, 2); assert.match(asked.out, /in the browser: http:\/\/127\.0\.0\.1:\d+\/d\/d1/);
  assert.match(engine.doc('d1').html, /first version/, 'pherc accept changed nothing');
  assert.equal(engine.accept(p.proposal, 'me').ok, true);
  assert.match(engine.doc('d1').html, /second version/);
  await ok(['pull', file]);
  assert.match(read(), /second version/);
});

test('sharing, people, collections, search, templates and inbox from the terminal', async (t) => {
  const { ok, no, write, engine, signIn, file } = await boot(t);
  assert.equal((await signIn('thomas@example.com', 'Thomas')).status, 200);
  assert.equal((await signIn('marie@example.com', 'Marie Curie')).status, 200);
  write(V1);
  await no(/not a role/, ['push', file, '--share', 'marie@example.com:boss']);
  assert.equal(engine.store.countDocs(), 0, 'bad options are refused before anything is uploaded');
  const d = await ok(['push', file, '--share', 'marie@example.com:editor,new@example.com', '--company', '--link', '--collection', 'Research']);
  assert.deepEqual(d.shared, [{ email: 'marie@example.com', role: 'editor' }, { email: 'new@example.com', role: 'commenter' }]);
  assert.equal(d.company, 'viewer'); assert.match(d.link, /^http/); assert.equal(d.collection, 'Research');
  const marie = { user: 'marie@example.com' };
  assert.ok((await ok(['people', file])).some((p) => p.name === 'Marie Curie'));
  assert.ok((await ok(['inbox'], marie)).some((n) => n.kind === 'share' && n.docId === d.id));
  await ok(['comment', d.id, 'please', 'check', '@Marie', 'Curie']);
  const inbox = await ok(['inbox', '--read'], marie);
  assert.equal(inbox[0].kind, 'mention');
  assert.equal((await ok(['inbox'], marie)).length, 0);
  assert.ok((await ok(['inbox', '--all'], marie)).length >= 2);
  assert.deepEqual((await ok(['docs', 'first', 'version'])).map((x) => x.id), [d.id]);
  assert.equal((await ok(['docs', 'zebra'])).length, 0);
  write(V2);
  await no(/only the owner.*--propose/s, ['push', file, '--doc', d.id], marie);
  const s = await ok(['share', file, 'marie@example.com:viewer', '--company', 'off', '--link', 'off']);
  assert.equal(s.company, null); assert.equal(s.link, null);
  await no(/share with whom/, ['share', file]);
  assert.equal((await ok(['collection', file, 'My', 'notes'])).collection, 'My notes');
  assert.equal((await ok(['collection', file, '--none'])).collection, null);
  const ts = await ok(['templates']); assert.ok(ts.length >= 3);
  const n = await ok(['new', ts[0].id, '--title', 'Fresh']); assert.equal(n.title, 'Fresh');
});

test('a file never in step with the document, a refreshed proposal, a broken link file and another database', async (t) => {
  const { ok, no, write, read, engine, file, dir } = await boot(t);
  write(V1); await ok(['push', file]);
  const other = path.join(dir, 'other.html'); fs.writeFileSync(other, V2);
  await no(/never in step/, ['push', other, '--doc', 'd1']);
  await ok(['push', other, '--doc', 'd1', '--propose', 'why']);
  await no(/never in step/, ['push', other]);
  assert.equal(engine.doc('d1').rev, 1);
  write(V2); const p = await ok(['push', file, '--propose', 'why']);
  engine.proposal(p.proposal).version = 2; engine.accept(p.proposal, 'me');
  await no(/has changes/, ['pull', file]); assert.equal(read(), V2);
  engine.store.setSetting('db.id', 'another');
  await no(/another Herculaneum database/, ['push', file, '--force']); await no(/another Herculaneum database/, ['share', file, 'a@b.co']);
  for (const bad of ['null', '{']) { fs.writeFileSync(path.join(dir, '.pherc.json'), bad); const n = engine.store.countDocs(); await no(/not valid JSON/, ['push', file, '--new']); assert.equal(engine.store.countDocs(), n); }
});

test('workspaces from the terminal', async (t) => {
  const { ok, no, write, file, engine } = await boot(t);
  assert.equal((await ok(['workspaces']))[0].id, 'w1');
  await no(/single workspace/, ['workspace', 'create', 'Team']);
  assert.deepEqual(await ok(['workspace', 'invite', 'w1', 'x@acme.com']), { ok: true }); // F71: no hint whether the address has an account
  assert.equal((await ok(['workspace', 'w1'])).invites.length, 1);
  write(V1);
  await no(/no such workspace/, ['push', file, '--workspace', 'w9']);
  assert.equal(engine.store.countDocs(), 0);
  await ok(['push', file, '--workspace', 'w1']);
});

// pherc propose takes an items file, one item per comment, under one unit (backlog F38).
test('propose with an items file sends one revision with a unit and one item per comment', async (t) => {
  const { ok, no, write, engine, file, dir } = await boot(t);
  write('<h1>Plan</h1><p>first version</p><p>closing words</p>');
  await ok(['push', file]);
  const a = engine.addComment({ docId: 'd1', user: 'me', body: 'Reword the first part', blockId: 'b2' }).comment.id;
  const b = engine.addComment({ docId: 'd1', user: 'me', body: 'Reword the ending', blockId: 'b3' }).comment.id;
  const items = path.join(dir, 'items.json');
  fs.writeFileSync(items, JSON.stringify([
    { threadId: a, title: 'First part', summary: 'The first paragraph says second version.', ops: [{ op: 'replace', block: 'b2', html: 'second version' }] },
    { threadId: b, title: 'Ending', summary: 'The last paragraph says goodbye.', ops: [{ op: 'replace', block: 'b3', html: 'goodbye' }] },
  ]));
  await no(/needs the part of the page/, ['propose', 'd1', items, 'Answer the review']);
  const made = await ok(['propose', 'd1', items, 'Answer the review', '--unit', 'The plan']);
  assert.equal(made.proposal.unit, 'The plan');
  assert.deepEqual(made.proposal.items.map((i) => [i.threadId, i.title]), [[a, 'First part'], [b, 'Ending']]);
});
