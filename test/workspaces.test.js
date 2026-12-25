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
    assert.deepEqual((await spaces(bob)).map((w) => w.name), ['Acme'], 'the domain brought him in, so no space of his own');
    assert.deepEqual(await titles(bob), ['Team plan']);

    // Invited before having an account.
    const inv = await ann.post(`/api/workspaces/${team}/members`, { user: 'Carl@other.org', role: 'member' });
    assert.equal(inv.body.invited, true);
    const carl = await s.signIn('carl@other.org');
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
