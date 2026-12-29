import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

const HTML = '<h1>Plan</h1><p>numbers</p>';
const spaces = async (who) => (await who.get('/api/workspaces')).body;
const titles = async (who) => (await who.get('/api/docs')).body.map((d) => d.title);

test('single workspace: everyone joins it, the first is its admin, none can be created', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com'); const b = await s.signIn('b@acme.com');
    assert.deepEqual(await spaces(a), [{ id: 'w1', name: 'Everyone', role: 'admin' }]);
    assert.equal((await spaces(b))[0].role, 'member');
    assert.equal((await a.post('/api/workspaces', { name: 'x' })).status, 403);
    assert.equal((await b.post('/api/workspaces/w1', { name: 'x' })).status, 403);
    assert.equal((await a.post('/api/workspaces/w1', { name: 'Acme' })).status, 200);
    assert.equal((await a.post('/api/workspaces/w1', { joinDomain: 'acme.com' })).status, 400);
    // Removed means removed: signing in again does not bring them back, and "everyone" no longer includes them.
    await a.post('/api/docs', { title: 'Plan', html: HTML }); await a.post('/api/docs/d1/access', { company: 'viewer' });
    assert.deepEqual(await titles(b), ['Plan']);
    assert.equal((await a.post('/api/workspaces/w1/members/remove', { user: b.id })).status, 200);
    assert.deepEqual(await titles(b), []);
    assert.equal((await b.get('/api/docs/d1')).status, 404);
    assert.deepEqual(await spaces(b), []);
    assert.equal((await a.post('/api/workspaces/w1/members/remove', { user: a.id })).status, 409, 'the last admin stays');
  } finally { s.close(); }
});

test('several workspaces: each is private; invitations and domains let people in', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi' });
  try {
    const ann = await s.signIn('ann@acme.com'); const out = await s.signIn('zed@other.org');
    const [own] = await spaces(ann);
    assert.equal(own.name, "ann's space"); assert.equal(own.role, 'admin');
    assert.equal((await out.get(`/api/workspaces/${own.id}`)).status, 404);
    assert.equal((await out.post(`/api/workspaces/${own.id}/members`, { user: 'zed@other.org' })).status, 404);

    const team = (await ann.post('/api/workspaces', { name: 'Acme' })).body.id;
    // A domain can only be your own, and never a public one.
    assert.equal((await ann.post(`/api/workspaces/${team}`, { joinDomain: 'other.org' })).status, 400);
    const gm = await s.signIn('x@gmail.com'); const [mine] = await spaces(gm);
    assert.equal((await gm.post(`/api/workspaces/${mine.id}`, { joinDomain: 'gmail.com' })).status, 400);
    assert.equal((await ann.post(`/api/workspaces/${team}`, { joinDomain: '@ACME.com' })).body.joinDomain, 'acme.com');

    await ann.post('/api/docs', { title: 'Team plan', html: HTML, workspace: team });
    await ann.post('/api/docs/d1/access', { company: 'commenter' });
    assert.deepEqual(await titles(out), []);
    assert.equal((await out.post('/api/docs', { title: 'x', html: HTML, workspace: team })).status, 404, 'no writing into a workspace you are not in');

    const bob = await s.signIn('bob@acme.com');
    assert.deepEqual((await spaces(bob)).map((w) => w.name), ["bob's space"], 'F72: the domain does not bring him in, and he still has a space of his own');
    assert.deepEqual(await titles(bob), []);
    assert.equal((await bob.post('/api/workspaces/invitations/accept', { workspace: team })).status, 200);
    assert.deepEqual((await spaces(bob)).map((w) => w.name).sort(), ['Acme', "bob's space"]);
    assert.deepEqual(await titles(bob), ['Team plan']);

    // Invited before having an account.
    const inv = await ann.post(`/api/workspaces/${team}/members`, { user: 'Carl@other.org', role: 'member' });
    assert.deepEqual(inv.body, { ok: true });
    const carl = await s.signIn('carl@other.org');
    assert.deepEqual(await titles(carl), [], 'F70: an invitation is not membership');
    assert.equal((await carl.post('/api/workspaces/invitations/accept', { workspace: team })).status, 200);
    assert.deepEqual(await titles(carl), ['Team plan']);
    assert.equal((await carl.post(`/api/workspaces/${team}/members`, { user: 'zed@other.org' })).status, 403);
    assert.equal((await carl.post(`/api/workspaces/${team}/members/remove`, { user: carl.id })).status, 200, 'anyone can leave');
    assert.deepEqual(await titles(carl), []);

    // Moving a document changes who "everyone" is.
    assert.equal((await ann.post('/api/docs/d1/workspace', { workspace: own.id })).status, 200);
    assert.deepEqual(await titles(bob), []);
    assert.equal((await bob.post('/api/docs/d1/workspace', { workspace: team })).status, 404);
    assert.equal((await ann.get('/api/docs/d1/verify')).body.ok, true);
    assert.equal((await ann.get('/workspaces')).status, 200);
  } finally { s.close(); }
});

test('F70: an account added to a workspace is not a member, and the workspace is not in its list, until it accepts', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi' });
  try {
    const ann = await s.signIn('ann@acme.com'); const dee = await s.signIn('dee@other.org');
    const team = (await ann.post('/api/workspaces', { name: 'Acme' })).body.id;
    const own = await spaces(dee);
    assert.equal((await ann.post(`/api/workspaces/${team}/members`, { user: 'dee@other.org', role: 'admin' })).status, 200);
    assert.deepEqual(await spaces(dee), own, 'the workspace is not in her list');
    assert.equal((await dee.get(`/api/workspaces/${team}`)).status, 404);
    assert.deepEqual((await ann.get(`/api/workspaces/${team}`)).body.members.map((m) => m.id), [ann.id], 'not a member');
    const waiting = (await dee.get('/api/workspaces/invitations')).body;
    assert.deepEqual(waiting.map((o) => [o.workspace, o.name, o.role, o.via, o.byName]), [[team, 'Acme', 'admin', 'invite', 'ann']]);
    assert.match(String((await dee.get('/workspaces')).body), /Acme/, 'the Workspaces page offers it');
    // Declining keeps her out, and the offer does not come back.
    assert.equal((await dee.post('/api/workspaces/invitations/decline', { workspace: team })).status, 200);
    assert.deepEqual((await dee.get('/api/workspaces/invitations')).body, []);
    assert.equal((await dee.get(`/api/workspaces/${team}`)).status, 404);
    assert.equal((await dee.post('/api/workspaces/invitations/accept', { workspace: team })).status, 400, 'nothing left to accept');
    // Asked again, she accepts and becomes an admin; nobody else can accept for her.
    await ann.post(`/api/workspaces/${team}/members`, { user: 'dee@other.org', role: 'admin' });
    const eve = await s.signIn('eve@other.org');
    assert.equal((await eve.post('/api/workspaces/invitations/accept', { workspace: team })).status, 400);
    assert.equal((await dee.post('/api/workspaces/invitations/accept', { workspace: team })).status, 200);
    assert.equal((await dee.get(`/api/workspaces/${team}`)).body.role, 'admin');
  } finally { s.close(); }
});

test('F70: the machine key cannot accept an invitation for the person', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi' });
  try {
    const ann = await s.signIn('ann@acme.com'); const dee = await s.signIn('dee@other.org');
    const team = (await ann.post('/api/workspaces', { name: 'Acme' })).body.id;
    await ann.post(`/api/workspaces/${team}/members`, { user: 'dee@other.org' });
    const asKey = await fetch(`${s.base}/api/workspaces/invitations/accept`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base, authorization: `Bearer ${s.auth.localKey}`, 'x-herc-user': 'dee@other.org' }, body: JSON.stringify({ workspace: team }) });
    assert.equal(asKey.status, 403);
    assert.equal((await dee.get(`/api/workspaces/${team}`)).status, 404, 'refused, and still not a member');
  } finally { s.close(); }
});

test('F72: the first person to sign in at a domain cannot claim a workspace open to it', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi' });
  try {
    const owner = await s.signIn('owner@acme.com');
    const team = (await owner.post('/api/workspaces', { name: 'Acme' })).body.id;
    await owner.post(`/api/workspaces/${team}`, { joinDomain: 'acme.com' });
    const mallory = await s.signIn('mallory@acme.com');
    assert.deepEqual((await spaces(mallory)).map((w) => w.name), ["mallory's space"], 'a workspace of her own, not the owner\'s');
    assert.equal((await mallory.get(`/api/workspaces/${team}`)).status, 404);
    assert.deepEqual((await owner.get(`/api/workspaces/${team}`)).body.members.map((m) => m.id), [owner.id]);
    assert.deepEqual((await mallory.get('/api/workspaces/invitations')).body.map((o) => [o.workspace, o.via]), [[team, 'domain']]);
    assert.equal((await mallory.post('/api/docs', { title: 'Mine', html: HTML })).status, 201);
    assert.deepEqual((await mallory.get('/api/docs')).body.map((d) => d.workspace), [(await spaces(mallory))[0].id], 'her page sits in her own space');
    // Another domain sees nothing, and declining is final.
    const out = await s.signIn('zed@other.org');
    assert.deepEqual((await out.get('/api/workspaces/invitations')).body, []);
    assert.equal((await out.post('/api/workspaces/invitations/accept', { workspace: team })).status, 400);
    assert.equal((await mallory.post('/api/workspaces/invitations/decline', { workspace: team })).status, 200);
    assert.deepEqual((await mallory.get('/api/workspaces/invitations')).body, []);
  } finally { s.close(); }
});

test('F70: an invitation to someone already in the workspace changes their role only when they accept, and declining keeps them in', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com'); const b = await s.signIn('b@acme.com');
    await a.post('/api/workspaces/w1/members', { user: 'b@acme.com', role: 'admin' });
    assert.equal((await b.get('/api/workspaces/w1')).body.role, 'member');
    assert.equal((await b.post('/api/workspaces/invitations/decline', { workspace: 'w1' })).status, 200);
    assert.equal((await b.get('/api/workspaces/w1')).body.role, 'member', 'declining does not remove them');
    assert.deepEqual((await a.get('/api/workspaces/w1')).body.invites, []);
    await a.post('/api/workspaces/w1/members', { user: 'b@acme.com', role: 'admin' });
    assert.equal((await b.post('/api/workspaces/invitations/accept', { workspace: 'w1' })).status, 200);
    assert.equal((await b.get('/api/workspaces/w1')).body.role, 'admin');
    // Her own invitation as a member cannot demote the last admin.
    await b.post('/api/workspaces/w1/members', { user: 'a@acme.com', role: 'member' });
    await a.post('/api/workspaces/w1/members/remove', { user: b.id });
    await a.post('/api/workspaces/w1/members', { user: 'a@acme.com', role: 'member' });
    assert.equal((await a.post('/api/workspaces/invitations/accept', { workspace: 'w1' })).status, 409);
  } finally { s.close(); }
});

test('limits apply to each workspace', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi', HERC_MAX_DOCS: '2', HERC_MAX_WORKSPACES: '1', HERC_MAX_STORAGE_MB: '0.01' });
  try {
    const a = await s.signIn('a@acme.com'); // their own space counts as one they created
    assert.equal((await a.post('/api/workspaces', { name: 'more' })).status, 413);
    assert.equal((await a.post('/api/docs', { title: 'big', html: `<p>${'x'.repeat(20_000)}</p>` })).status, 413);
    for (const t of ['1', '2']) assert.equal((await a.post('/api/docs', { title: t, html: HTML })).status, 201);
    const no = await a.post('/api/docs', { title: '3', html: HTML }); assert.equal(no.status, 413); assert.equal(no.body.code, 'quota');
    assert.equal((await a.post('/api/docs/d1/rewrite', { html: `<p>${'y'.repeat(20_000)}</p>` })).status, 413);
    assert.equal((await a.get('/api/docs/d1')).body.rev, 1, 'a refused change leaves nothing behind');
  } finally { s.close(); }
});

test('what was pushed before anyone signed in, and its workspace, go to the first person', async () => {
  const s = await boot();
  try {
    await fetch(`${s.base}/api/docs`, { method: 'POST', headers: { authorization: `Bearer ${s.auth.localKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Early', html: HTML }) });
    const a = await s.signIn('a@acme.com');
    assert.deepEqual(await titles(a), ['Early']);
    assert.equal((await spaces(a))[0].role, 'admin');
    assert.equal((await a.get('/api/workspaces/w1')).body.members.length, 1);
  } finally { s.close(); }
});

// The viewer's Undo after removing someone from a workspace (HERC-91 option s): the removal is immediate, and a restore is open only for a short while, to the admin who removed them, at the role the person had.
test('an admin can undo their removal of someone within seconds, at the role it had; nobody else, nothing else', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com'); const b = await s.signIn('b@acme.com'); const c = await s.signIn('c@acme.com');
    assert.equal((await a.post('/api/workspaces/w1/members', { user: b.id, role: 'admin' })).status, 200);
    assert.equal((await a.post('/api/workspaces/w1/members/remove', { user: b.id })).status, 200);
    assert.deepEqual(await spaces(b), []);
    assert.equal((await c.post('/api/workspaces/w1/members/restore', { user: b.id })).status, 403, 'a member is not an admin');
    assert.equal((await a.post('/api/workspaces/w1/members/restore', { user: c.id })).status, 400, 'a person who was never removed is not restored');
    assert.equal((await a.post('/api/workspaces/w1/members/restore', { user: b.id, role: 'member' })).status, 200, 'a role named in the request is ignored');
    assert.deepEqual(await spaces(b), [{ id: 'w1', name: 'Everyone', role: 'admin' }], 'the role is the one recorded at removal');
    assert.equal((await a.post('/api/workspaces/w1/members/restore', { user: b.id })).status, 400, 'already back');
    // A person who left on their own is not brought back, whatever role the caller names.
    assert.equal((await c.post('/api/workspaces/w1/members/remove', { user: c.id })).status, 200);
    assert.equal((await a.post('/api/workspaces/w1/members/restore', { user: c.id, role: 'admin' })).status, 400, 'someone who left must be invited again');
    assert.deepEqual(await spaces(c), []);
  } finally { s.close(); }
});

async function unit() {
  const { openStore } = await import('../src/migrate.js');
  const { Workspaces } = await import('../src/workspaces.js');
  const t = { now: 1_000_000 };
  const store = openStore(':memory:');
  const w = new Workspaces(store, { now: () => t.now });
  for (const u of ['a', 'b']) store.ensureUser(u);
  store.putWorkspaceMember('w1', 'a', 'admin', t.now); store.putWorkspaceMember('w1', 'b', 'member', t.now);
  return { t, store, w };
}

test('a removal older than the undo window cannot be restored', async () => {
  const { t, w } = await unit();
  assert.equal(w.remove('w1', { user: 'b' }, 'a').ok, true);
  t.now += 14_000;
  assert.equal(w.restore('w1', { user: 'b' }, 'a').ok, true, 'inside the window');
  w.remove('w1', { user: 'b' }, 'a');
  t.now += 16_000;
  assert.equal(w.restore('w1', { user: 'b' }, 'a').ok, false, 'after it');
});

test('an offer someone declined, and an account erased inside the window, are not brought back by restore', async () => {
  const { t, store, w } = await unit();
  store.putWorkspaceInvite({ workspaceId: 'w1', email: 'd@acme.com', role: 'member', by: 'a', at: t.now });
  store.ensureUser('d');
  assert.equal(w.decline('d', 'd@acme.com', 'w1').ok, true);
  assert.equal(w.restore('w1', { user: 'd' }, 'a').ok, false, 'a declined offer was never a membership');
  assert.equal(w.remove('w1', { user: 'b' }, 'a').ok, true);
  t.now += 1000;
  store.eraseUser('b', t.now); // erasing marks the account; the workspace row of someone already removed is left as it was
  assert.equal(w.restore('w1', { user: 'b' }, 'a').ok, false, 'an erased account stays out');
  assert.equal(store.workspaceRole('w1', 'b'), null, 'and has no role');
});
