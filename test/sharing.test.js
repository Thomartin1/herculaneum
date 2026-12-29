import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';
import { Engine } from '../src/engine.js';
import { searchDocs } from '../src/search.js';

const HTML = '<title>zz</title><style>.hidden{}</style><h1>Plan été</h1><p>Le modèle de prévision</p><script>const secretvar=1</script>';
async function boot() {
  const { server, port, engine, auth } = await startServer({ port: 0 }); const base = `http://127.0.0.1:${port}`;
  const signIn = async (email, name) => {
    const r0 = await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, name }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const go = async (method, p, body) => {
      const r = await fetch(p.startsWith('http') ? p : base + p, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie, ...(method === 'POST' ? { origin: base } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j };
    };
    const get = (p) => go('GET', p); const post = (p, b = {}) => go('POST', p, b);
    return { get, post, id: (await get('/api/me')).body.id };
  };
  const [thomas, marie, eve] = [await signIn('thomas@example.com', 'Thomas Martin'), await signIn('marie@example.com', 'Marie Curie'), await signIn('eve@example.com', 'Eve')];
  await thomas.post('/api/docs', { title: 'Budget', html: HTML });
  return { server, base, engine, auth, thomas, marie, eve };
}

test('company access: gives everyone signed in one role, never lowers a personal one, and ends at once', async () => {
  const { server, thomas, marie, eve, engine } = await boot();
  try {
    assert.equal((await marie.get('/api/docs/d1')).status, 404);
    assert.equal((await thomas.post('/api/docs/d1/access', { company: 'owner' })).status, 400);
    assert.equal((await thomas.post('/api/docs/d1/access', { company: 'commenter' })).status, 200);
    const l = (await marie.get('/api/docs')).body; assert.equal(l[0].via, 'company'); assert.equal(l[0].role, 'commenter');
    assert.equal((await marie.post('/api/docs/d1/comments', { body: 'hi' })).status, 201);
    assert.equal((await marie.post('/api/docs/d1/edit', { ops: [{ op: 'replace', block: 'b3', html: 'x' }] })).status, 403);
    for (const p of ['access', 'members', 'restore']) assert.equal((await marie.post(`/api/docs/d1/${p}`, { company: 'editor', user: 'eve@example.com', role: 'owner', rev: 1 })).status, 403, p);
    assert.equal((await marie.get('/api/docs/d1/access')).status, 403);
    assert.equal((await marie.get('/api/docs/d1/members')).body.access.link, null);
    await thomas.post('/api/docs/d1/members', { user: 'eve@example.com', role: 'editor' });
    assert.equal(engine.roleOf(engine.doc('d1'), eve.id), 'editor');
    for (const id of ['system:auto', 'nobody', 'claude']) assert.equal(engine.roleOf(engine.doc('d1'), id), null, id);
    await thomas.post('/api/docs/d1/access', { company: null });
    assert.equal((await marie.get('/api/docs/d1')).status, 404); assert.equal((await eve.get('/api/docs/d1')).status, 200);
    assert.equal((await thomas.get('/api/docs/d1/verify')).body.ok, true);
  } finally { server.close(); }
});

test('company access never lifts an agent and is off when strangers can sign up', () => {
  const e = new Engine(); const d = e.createDoc({ title: 'T', html: '<p>a</p>', owner: 't' });
  e.addMember(d.id, 'claude', 'commenter', { agent: true });
  e.store.ensureUser('m'); e.store.putWorkspaceMember('w1', 'm', 'member', 1);
  assert.equal(e.setAccess(d.id, { company: 'editor' }, 't').ok, true);
  assert.equal(e.roleOf(d, 'claude'), 'commenter'); assert.equal(e.roleOf(d, 'm'), 'editor');
  e.companyAccess = false;
  assert.equal(e.roleOf(d, 'm'), null); assert.equal(e.setAccess(d.id, { company: 'viewer' }, 't').ok, false);
});

test('share link: read-only without an account, nothing else opens, and a revoked link stays dead', async () => {
  const { server, base, thomas, engine } = await boot();
  try {
    const { link } = (await thomas.post('/api/docs/d1/access', { link: true })).body;
    const token = link.split('/').pop();
    const anon = await fetch(link); const shell = await anon.text();
    assert.equal(anon.status, 200); assert.doesNotMatch(shell, /prévision/, 'the link page holds no document text');
    const framed = await fetch(`${link}/frame`, { headers: { 'sec-fetch-dest': 'iframe' } }); const page = await framed.text();
    assert.equal(framed.status, 200); assert.match(page, /prévision/); assert.match(framed.headers.get('content-security-policy'), /connect-src 'none'/); assert.doesNotMatch(page, /Thomas|thomas@/);
    for (const p of ['/api/docs/d1', `/api/docs/${token}`, '/api/docs']) assert.equal((await fetch(base + p)).status, 401, p);
    assert.doesNotMatch(JSON.stringify(engine.auditLog('d1')), new RegExp(token));
    assert.equal((await thomas.post('/api/docs/d1/access', { link: true })).body.link, link, 'already on: same link');
    await thomas.post('/api/docs/d1/access', { link: false });
    assert.equal((await fetch(link)).status, 404);
    assert.notEqual((await thomas.post('/api/docs/d1/access', { link: true })).body.link, link);
    assert.equal((await fetch(link)).status, 404);
  } finally { server.close(); }
});

test('search: accents, several words, titles first, only what you may read, no code', async () => {
  const { server, thomas, marie } = await boot();
  try {
    await thomas.post('/api/docs', { title: 'Prevision', html: '<p>autre modele</p>' });
    const q = async (w, s) => (await w.get(`/api/docs?q=${encodeURIComponent(s)}`)).body;
    assert.deepEqual((await q(thomas, 'PREVISION modèle')).map((d) => d.id), ['d2', 'd1']);
    assert.match((await q(thomas, 'ete'))[0].snippet, /été/);
    for (const s of ['secretvar', 'hidden', 'zz', 'prevision absent']) assert.equal((await q(thomas, s)).length, 0, s);
    assert.equal((await q(marie, 'prevision')).length, 0);
    assert.equal((await thomas.get('/?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E')).body.includes('<script>alert(1)'), false);
  } finally { server.close(); }
  // Snippets stay aligned when folding meets characters outside the basic plane or with odd decompositions.
  const e = new Engine(); e.createDoc({ title: 'İ', html: '<p>ﬁn İstanbul 😀 café</p>', owner: 't' });
  assert.match(searchDocs(e.store, e.listDocs('t'), 'cafe')[0].snippet, /café/);
});

test('templates and collections', async () => {
  const { server, thomas, marie, engine } = await boot();
  try {
    const t = (await thomas.get('/api/templates')).body; assert.deepEqual(t.map((x) => x.id), ['decision-doc', 'weekly-update', 'experiment-report']);
    const d = await thomas.post('/api/docs', { template: 'weekly-update', collection: 'Team' }); assert.equal(d.status, 201); assert.equal(d.body.title, 'Weekly update'); assert.equal(d.body.collection, 'Team');
    assert.equal((await thomas.post('/api/docs', { template: '../package' })).status, 400);
    assert.equal((await thomas.post('/api/docs/d1/collection', { name: ' team ' })).body.collection, 'Team');
    await marie.post('/api/docs', { title: 'M', html: '<p>x</p>' });
    assert.equal((await marie.post('/api/docs/d3/collection', { name: 'team' })).body.collection, 'team', 'does not reveal a collection she cannot see');
    assert.deepEqual((await marie.get('/api/docs/d3/members')).body.collections, ['team']);
    await thomas.post('/api/docs/d1/members', { user: 'marie@example.com', role: 'commenter' });
    assert.equal((await marie.post('/api/docs/d1/collection', { name: 'x' })).status, 403);
    assert.equal((await thomas.post('/api/docs/d1/collection', { name: null })).body.collection, null);
    engine._load(); assert.equal(engine.doc('d2').props.collection, 'Team');
  } finally { server.close(); }
});

test('tagging and notifications: only people with access, one notice each, read when opened', async () => {
  const { server, thomas, marie, eve } = await boot();
  try {
    await thomas.post('/api/docs/d1/members', { user: 'marie@example.com', role: 'commenter' });
    const kinds = async (w) => (await w.get('/api/notifications')).body.map((n) => n.kind);
    assert.deepEqual(await kinds(marie), ['share']);
    assert.deepEqual((await marie.get('/api/docs/d1/people')).body.map((p) => p.name).sort(), ['Marie Curie', 'Thomas Martin']);
    const c = (await thomas.post('/api/docs/d1/comments', { body: 'Hi @Marie Curie and @Eve, mail x@marie', people: [eve.id] })).body.comment;
    assert.deepEqual(c.people, [marie.id]);
    assert.deepEqual(await kinds(marie), ['mention', 'share']); assert.deepEqual(await kinds(eve), []); assert.deepEqual(await kinds(thomas), []);
    await marie.post('/api/docs/d1/comments', { body: '@thomas ok', threadId: c.id }); assert.deepEqual(await kinds(thomas), ['mention']);
    await marie.post('/api/docs/d1/comments', { body: 'more', threadId: c.id }); assert.deepEqual(await kinds(thomas), ['reply', 'mention']);
    await marie.get('/d/d1'); assert.deepEqual(await kinds(marie), []);
    assert.equal((await marie.get('/api/notifications?all=1')).body.length, 2);
    await thomas.post(`/api/docs/d1/comments/${c.id}/edit`, { body: 'Hi @Marie Curie again' }); assert.deepEqual(await kinds(marie), [], 'an edit does not tag twice');
    await thomas.post('/api/docs/d1/comments', { body: '@marie' }); await thomas.post('/api/docs/d1/members/remove', { user: marie.id });
    assert.deepEqual((await marie.get('/api/notifications?all=1')).body, [], 'nothing leaks after access ends');
  } finally { server.close(); }
});

test('two people with the same name: typed by hand tags nobody, a picked one is exact', () => {
  const e = new Engine(); const d = e.createDoc({ title: 'T', html: '<p>a</p>', owner: 't' });
  for (const [id, n] of [['m1', 'Marie'], ['m2', 'Marie']]) { e.addMember(d.id, id, 'commenter'); e.store.setDisplayName(id, n); }
  assert.deepEqual(e.addComment({ docId: d.id, user: 't', body: '@Marie' }).comment.people, []);
  assert.deepEqual(e.addComment({ docId: d.id, user: 't', body: '@Marie', people: ['m2'] }).comment.people, ['m2']);
  assert.deepEqual(e.addComment({ docId: d.id, user: 't', body: 'no tag', people: ['m2'] }).comment.people, []);
});

test('a rewrite based on an old revision is refused', async () => {
  const { server, thomas } = await boot();
  try {
    assert.equal((await thomas.post('/api/docs/d1/rewrite', { html: '<p>new</p>', baseRev: 1 })).status, 200);
    const r = await thomas.post('/api/docs/d1/rewrite', { html: '<p>newer</p>', baseRev: 1 }); assert.equal(r.status, 409); assert.equal(r.body.rev, 2);
  } finally { server.close(); }
});

test('review findings: agents stay agents, limits and roles hold on edits', async () => {
  const { server, base, engine, auth, thomas, marie } = await boot();
  try {
    const asKey = (who, method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.localKey}`, 'x-herc-user': who }, body: body && JSON.stringify(body) });
    await thomas.post('/api/docs/d1/access', { company: 'editor' });
    await asKey('claude', 'POST', '/api/docs', { title: 'x', html: '<p>x</p>' });
    assert.equal((await asKey('claude', 'GET', '/api/docs/d1')).status, 404, 'an agent that owns a document gets no company access');
    engine.store.setKind('claude', 'human'); await thomas.post('/api/docs/d1/members', { user: 'claude', role: 'commenter', agent: true });
    assert.equal(engine.store.getUser('claude').kind, 'agent');
    await thomas.post('/api/docs/d1/members/remove', { user: 'claude' }); assert.equal(engine.roleOf(engine.doc('d1'), 'claude'), null);
    const c = (await marie.post('/api/docs/d1/comments', { body: 'x' })).body.comment;
    const edit = (body) => marie.post(`/api/docs/d1/comments/${c.id}/edit`, { body });
    assert.equal((await edit('@Marie '.repeat(5000))).status, 400);
    await thomas.post('/api/notifications/read'); for (let i = 0; i < 3; i++) { await edit('@Thomas'); await edit('no'); }
    assert.equal((await thomas.get('/api/notifications')).body.length, 1);
    await thomas.post('/api/docs/d1/access', { company: 'viewer' });
    assert.equal((await edit('@Thomas')).status, 403); assert.equal((await marie.post(`/api/docs/d1/comments/${c.id}/resolve`)).status, 403);
    for (const role of ['constructor', '__proto__']) for (const user of ['marie@example.com', 'nobody@example.com']) assert.equal((await thomas.post('/api/docs/d1/members', { user, role })).status, 400);
    assert.equal((await thomas.post('/api/docs/d1/rewrite', { html: '<p>z</p>', baseRev: '1' })).status, 400);
    for (const p of ['/api/docs', '/api/docs/d1/access', '/api/notifications/read']) assert.equal((await asKey('me', 'POST', p, [])).status, 400, p);
    // Notices from a document one can no longer open do not push out the others.
    await thomas.post('/api/docs/d1/access', { company: 'commenter' });
    for (let i = 0; i < 101; i++) engine.addComment({ docId: 'd1', user: thomas.id, body: '@Marie' });
    await thomas.post('/api/docs', { title: 'Z', html: '<p>z</p>' }); engine.store.notify({ user: marie.id, docId: 'd1', kind: 'mention', actor: thomas.id, at: 1 });
    await thomas.post('/api/docs/d3/members', { user: 'marie@example.com', role: 'viewer' }); for (let i = 0; i < 101; i++) engine.addComment({ docId: 'd1', user: thomas.id, body: '@Marie' });
    await thomas.post('/api/docs/d1/access', { company: null });
    assert.deepEqual((await marie.get('/api/notifications')).body.map((n) => n.docId), ['d3']);
  } finally { server.close(); }
});

test('a person who shares an agent\'s first name: the agent id calls the agent, the full name tags the person', async () => {
  const calls = []; const e = new Engine({ commentResponder: async (x) => { calls.push(x.comment.body); return {}; } });
  const d = e.createDoc({ title: 'T', html: '<p>a</p>', owner: 't' });
  e.addMember(d.id, 'claude', 'commenter', { agent: true }); e.addMember(d.id, 'c1', 'commenter'); e.store.setDisplayName('c1', 'Claude Dupont');
  assert.deepEqual(e.addComment({ docId: d.id, user: 't', body: '@Claude Dupont look' }).comment.people, ['c1']);
  assert.deepEqual(e.addComment({ docId: d.id, user: 't', body: '@Claude look' }).comment.people, []);
  await e.settle(); assert.deepEqual(calls, ['@Claude look']);
});

// HERC-91 option s: the viewer's Undo after removing a person shares again; that must not tell them a second time, and a new share still does.
test('sharing again right after removing someone is an undo and sends no new notice', async () => {
  const { server, thomas, marie } = await boot();
  try {
    const count = async () => (await marie.get('/api/notifications?all=1')).body.filter((n) => n.kind === 'share').length;
    const share = (role) => thomas.post('/api/docs/d1/members', { user: 'marie@example.com', role });
    await share('commenter');
    assert.equal(await count(), 1, 'a first share tells them');
    await thomas.post('/api/docs/d1/members/remove', { user: marie.id });
    await share('commenter');
    assert.equal(await count(), 1, 'the undo adds no second notice');
    await thomas.post('/api/docs/d1/members/remove', { user: marie.id });
    await share('viewer');
    assert.equal(await count(), 1, 'nor does a later removal and undo');
  } finally { server.close(); }
});
