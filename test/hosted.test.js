import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from './helpers.js';
import { run, backup, restore, check } from '../src/admin.js';

const HTML = '<h1>Plan</h1><p>numbers</p>';

test('legal pages, metrics and health', async () => {
  const s = await boot({ HERC_OPERATOR: 'Acme <Ltd>', HERC_CONTACT: 'x@acme.com', HERC_METRICS_TOKEN: 'm'.repeat(20) });
  try {
    const terms = await (await fetch(`${s.base}/terms`)).text();
    assert.match(terms, /Acme &lt;Ltd&gt;/); assert.doesNotMatch(terms, /\{\{/);
    assert.equal((await fetch(`${s.base}/privacy`)).status, 200);
    assert.match(await (await fetch(`${s.base}/login`)).text(), /href="\/privacy"/);
    assert.equal((await fetch(`${s.base}/health`)).status, 200);
    assert.equal((await fetch(`${s.base}/metrics`)).status, 404);
    assert.equal((await fetch(`${s.base}/metrics`, { headers: { authorization: 'Bearer wrong' } })).status, 404);
    const m = await (await fetch(`${s.base}/metrics`, { headers: { authorization: `Bearer ${'m'.repeat(20)}` } })).text();
    assert.match(m, /herculaneum_http_requests_total\{status="4xx"\} \d/); assert.match(m, /herculaneum_documents 0/);
  } finally { s.close(); }
  const bare = await boot();
  try { assert.equal((await fetch(`${bare.base}/terms`)).status, 404); } finally { bare.close(); }
});

test('a shared page can be reported and taken down; links can be turned off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-'));
  const s = await boot({}, { dataDir: dir, dbFile: path.join(dir, 'herculaneum.db') });
  const said = []; const admin = (...a) => run(a, { env: { HERC_DATA: dir }, out: (x) => said.push(x) }).then(() => said.at(-1));
  try {
    const a = await s.signIn('a@acme.com');
    await a.post('/api/docs', { title: 'Plan', html: HTML });
    const { link } = (await a.post('/api/docs/d1/access', { link: true })).body;
    const report = (origin) => fetch(`${link}/report`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ reason: 'phishing' }) });
    assert.equal((await report('https://evil.test')).status, 403);
    assert.equal((await report(s.base)).status, 201);
    assert.equal((await admin('reports'))[0].reason, 'phishing');
    await admin('takedown', 'd1', 'phishing');
    assert.equal((await fetch(link)).status, 404);
    assert.equal((await a.post('/api/docs/d1/access', { link: true })).status, 403);
    await a.post('/api/docs/d1/collection', { name: 'x' }); // saving other settings must not revive the link
    assert.equal((await fetch(link)).status, 404);
    assert.deepEqual(await admin('reports'), []);
    await admin('allow-link', 'd1');
    assert.equal((await fetch(link)).status, 200);
  } finally { s.close(); }
  const off = await boot({ HERC_PUBLIC_LINKS: '0' });
  try {
    const a = await off.signIn('a@acme.com'); await a.post('/api/docs', { title: 'Plan', html: HTML });
    assert.equal((await a.post('/api/docs/d1/access', { link: true })).status, 403);
  } finally { off.close(); }
});

test('a backup taken while the server runs restores to the same documents', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-')); const into = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-bk-'));
  const s = await boot({}, { dataDir: dir, dbFile: path.join(dir, 'herculaneum.db') });
  let made;
  try {
    const a = await s.signIn('a@acme.com'); await a.post('/api/docs', { title: 'Plan', html: HTML });
    made = backup(dir, into);
    await a.post('/api/docs', { title: 'After the backup', html: HTML });
    await assert.rejects(run(['restore', made, '--yes'], { env: { HERC_DATA: dir, PORT: String(s.port) }, out: () => {} }), /stop it first/);
  } finally { s.close(); s.engine.store.close(); s.auth.close(); }
  await assert.rejects(run(['restore', made], { env: { HERC_DATA: dir }, out: () => {} }), /--yes/);
  const r = restore(dir, made);
  assert.equal(r.documents, 1); assert.deepEqual(r.bad, []);
  assert.ok(fs.existsSync(path.join(r.previous, 'herculaneum.db')), 'the replaced data is kept');
  assert.deepEqual(check(dir), { documents: 1, bad: [] });
  const again = await boot({}, { dataDir: dir, dbFile: path.join(dir, 'herculaneum.db') });
  try { const a = await again.signIn('a@acme.com'); assert.deepEqual((await a.get('/api/docs')).body.map((d) => d.title), ['Plan']); } finally { again.close(); }
});
