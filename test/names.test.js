// How a person appears (decision 0033, from the captain's ask "People should be able to chose how they appear": enter first name, last name and
// username, and pick first name, full name or username to display). The world is the alpha's (helpers-signup.js); everything else is the real server over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './helpers.js';
import { world, HTML, PASSWORD } from './helpers-signup.js';
import { profileNames } from '../src/auth.js';
import { eraseAccount } from '../src/erase.js';

const save = (p, body) => p.b.post('/api/account/name', body);
const ana = { first: 'Ana', last: 'Ferreira', username: 'ana.f', show: 'full' };

test('refused names: each rule of the spec answers 400 with its field and a reason, and nothing is saved', async () => {
  const w = await world();
  try {
    const p = await w.join('ana.ferreira@example.org');
    const refused = [
      [{ ...ana, first: 'x'.repeat(41) }, 'first'],
      [{ ...ana, first: 'Ana@home' }, 'first'],
      [{ ...ana, first: 'Ana\u202Eevil' }, 'first'], // right-to-left override
      [{ ...ana, last: 'Fer\u200Breira' }, 'last'], // zero-width character
      [{ ...ana, last: 'Fer\nreira' }, 'last'],
      [{ ...ana, first: 12 }, 'first'],
      [{ ...ana, username: 'ab' }, 'username'],
      [{ ...ana, username: 'x'.repeat(31) }, 'username'],
      [{ ...ana, username: '.ana' }, 'username'],
      [{ ...ana, username: 'ana f' }, 'username'],
      [{ ...ana, username: 'ana@f' }, 'username'],
      [{ ...ana, username: 'Varro' }, 'username'],
      [{ ...ana, username: 'ADMIN' }, 'username'],
      [{ ...ana, username: 'postmaster' }, 'username'],
      [{ ...ana, username: 'erased-1a2b3c4d' }, 'username'],
      [{ ...ana, show: 'nickname' }, 'show'],
      [{ ...ana, last: '', show: 'full' }, 'last'],
      [{ ...ana, username: '', show: 'username' }, 'username'],
      [{ ...ana, first: '  ', show: 'first' }, 'first'],
    ];
    for (const [body, field] of refused) {
      const r = await save(p, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.field, field, JSON.stringify(body));
      assert.ok(r.body.message.length > 10);
    }
    assert.equal((await p.b.get('/api/me')).body.name, 'ana.ferreira', 'until saved, the current name stays');
    // The first refused field is the answer, in the order the page shows them.
    assert.equal((await save(p, { first: 'a@', last: 'b@', username: '!', show: 'full' })).body.field, 'first');
  } finally { w.close(); }
});

test('a name is trimmed and NFC, a username is lower-cased, and the sign-in name becomes the chosen form on every page', async () => {
  const w = await world();
  try {
    const p = await w.join('ana.ferreira@example.org');
    const r = await save(p, { first: '  Ame\u0301lie ', last: 'Ferreira', username: 'Ana.F', show: 'full' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, first: 'Amélie', last: 'Ferreira', username: 'ana.f', show: 'full', name: 'Amélie Ferreira' });
    assert.equal((await p.b.get('/api/me')).body.name, 'Amélie Ferreira');
    assert.match((await p.b.get('/account')).body, /Amélie/);
    assert.equal((await save(p, { first: 'Amélie', last: 'Ferreira', username: 'ana.f', show: 'username' })).body.name, 'ana.f');
    assert.equal((await p.b.get('/api/me')).body.name, 'ana.f');
    const db = w.authDb(); const row = db.prepare('SELECT name, username FROM "user" WHERE id = ?').get(p.id); db.close();
    assert.deepEqual({ ...row }, { name: 'ana.f', username: 'ana.f' });
  } finally { w.close(); }
});

test('others see only the chosen form: names, members, people, workspace members and comments; the owner still sees the email', async () => {
  const w = await world();
  try {
    const owner = await w.join('owen.martin@example.org');
    const bob = await w.join('bob.durand@example.org');
    const doc = (await owner.b.post('/api/docs', { title: 'Plan du trimestre', html: HTML })).body.id;
    await owner.b.post(`/api/docs/${doc}/members`, { user: 'bob.durand@example.org', role: 'commenter' });
    assert.equal((await save(bob, { first: 'Robert', last: 'Durand', username: 'bobby', show: 'first' })).status, 200);
    await bob.b.post(`/api/docs/${doc}/comments`, { body: 'Pourquoi ?', blockId: 'b1', quote: 'Plan' });
    const everything = [
      (await owner.b.get(`/api/docs/${doc}/names`)).body,
      (await owner.b.get(`/api/docs/${doc}/members`)).body.members.find((m) => m.id === bob.id),
      (await owner.b.get(`/api/docs/${doc}/people`)).body,
      (await owner.b.get(`/api/docs/${doc}/comments`)).body,
    ];
    assert.equal(everything[0][bob.id], 'Robert');
    assert.equal(everything[1].name, 'Robert');
    assert.equal(everything[1].email, 'bob.durand@example.org', 'the owner still sees the email');
    assert.equal(everything[2].find((x) => x.id === bob.id).name, 'Robert');
    const seen = JSON.stringify(everything.filter((_, i) => i !== 1));
    for (const hidden of ['Durand', 'bobby', 'bob.durand']) assert.ok(!seen.includes(hidden), `${hidden} is not shown to others`);
    // A change of form reaches the people already shown.
    await save(bob, { first: 'Robert', last: 'Durand', username: 'bobby', show: 'username' });
    assert.equal((await owner.b.get(`/api/docs/${doc}/names`)).body[bob.id], 'bobby');
    // Workspace members.
    const ws = (await owner.b.get('/api/workspaces')).body[0].id;
    const joined = (await owner.b.post(`/api/workspaces/${ws}/members`, { user: 'bob.durand@example.org', role: 'member' })).body;
    assert.ok(joined.ok, JSON.stringify(joined));
    assert.ok((await bob.b.post('/api/workspaces/invitations/accept', { workspace: ws })).body.ok);
    const members = (await owner.b.get(`/api/workspaces/${ws}`)).body.members;
    assert.equal(members.find((m) => m.id === bob.id).name, 'bobby');
  } finally { w.close(); }
});

test('a username is unique whatever its case, and erasing the account frees it', async () => {
  const w = await world();
  try {
    const ana1 = await w.join('ana.ferreira@example.org');
    const bea = await w.join('bea.silva@example.org');
    assert.equal((await save(ana1, ana)).status, 200);
    const taken = await save(bea, { ...ana, username: 'ANA.F' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.field, 'username');
    await eraseAccount({ engine: w.engine, store: w.engine.store, auth: w.auth, user: ana1.id, email: ana1.email });
    assert.equal((await save(bea, { ...ana, username: 'ana.f' })).status, 200);
  } finally { w.close(); }
});

test('usernames of agents in use are reserved; a read token, an agent token, a cross-site page and a stranger cannot save a name, a full token can', async () => {
  const w = await world();
  try {
    const p = await w.join('ana.ferreira@example.org');
    const doc = (await p.b.post('/api/docs', { title: 'Plan', html: HTML })).body.id;
    await p.b.post(`/api/docs/${doc}/members`, { user: 'Atlas-Bot', role: 'commenter', agent: true });
    const r = await save(p, { ...ana, username: 'atlas-bot' });
    assert.equal(r.status, 400); assert.equal(r.body.field, 'username');
    const cross = await fetch(`${w.base}/api/account/name`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: p.b.cookies().map((c) => `${c.name}=${c.value}`).join('; ') }, body: JSON.stringify(ana) });
    assert.equal(cross.status, 403);
    const anon = await fetch(`${w.base}/api/account/name`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base }, body: JSON.stringify(ana) });
    assert.equal(anon.status, 401);
    const viaToken = async (kind) => {
      const made = (await p.b.post('/api/tokens', { name: `jeton ${kind}`, kind, days: 1 })).body;
      return fetch(`${w.base}/api/account/name`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${made.secret}` }, body: JSON.stringify(ana) });
    };
    assert.equal((await viaToken('read')).status, 403);
    assert.equal((await viaToken('agent')).status, 403);
    const dev = await w.device(p.b);
    const full = (await dev.poll()).body.access_token;
    const byFull = await fetch(`${w.base}/api/account/name`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${full}` }, body: JSON.stringify(ana) });
    assert.equal(byFull.status, 200);
    assert.equal((await p.b.get('/api/me')).body.name, 'Ana Ferreira');
  } finally { w.close(); }
});

test('the library\'s own rename route is closed, and no sign-up body can set a username', async () => {
  const w = await world();
  try {
    const p = await w.join('ana.ferreira@example.org');
    for (const body of [{ name: 'Someone Else' }, { username: 'admin' }, { firstName: 'X' }]) {
      assert.equal((await p.b.post('/api/auth/update-user', body)).status, 404);
    }
    const t = await w.ask(browser(w.base), 'cy.roux@example.org');
    const c = browser(w.base);
    assert.equal((await w.choose(c, t.token)).status, 200);
    const b2 = browser(w.base); const t2 = await w.ask(b2, 'di.lopes@example.org');
    assert.equal((await b2.post('/api/auth/herc/link/complete', { token: t2.token, password: PASSWORD, username: 'admin', nameShow: 'username', name: 'Root' })).status, 200);
    assert.equal((await b2.get('/api/me')).body.name, 'di.lopes');
    const db = w.authDb(); const row = db.prepare('SELECT username, nameShow FROM "user" WHERE email = ?').get('di.lopes@example.org'); db.close();
    assert.deepEqual({ ...row }, { username: null, nameShow: null });
  } finally { w.close(); }
});

test('the password page asks optional first and last names; they name a new account and no existing one', async () => {
  const w = await world();
  try {
    const c = browser(w.base); const { token } = await w.ask(c, 'eli.nunes@example.org');
    const refused = await c.post('/api/auth/herc/link/complete', { token, password: PASSWORD, firstName: 'E@li' });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.field, 'first', 'a refused name leaves the link unused');
    const ok = await c.post('/api/auth/herc/link/complete', { token, password: PASSWORD, firstName: 'Eli', lastName: 'Nunes' });
    assert.equal(ok.status, 200);
    assert.equal((await c.get('/api/me')).body.name, 'Eli Nunes');
    const again = await w.ask(browser(w.base), 'eli.nunes@example.org');
    const d = browser(w.base);
    assert.equal((await d.post('/api/auth/herc/link/complete', { token: again.token, password: PASSWORD, firstName: 'Other', lastName: 'Person' })).status, 200);
    assert.equal((await d.get('/api/me')).body.name, 'Eli Nunes', 'a password reset keeps the name');
  } finally { w.close(); }
});

test('Google, Claude and company sign-in fill first and last name from their profile claims', () => {
  assert.deepEqual(profileNames({ name: 'Ana Ferreira', given_name: 'Ana', family_name: 'Ferreira', email: 'ana@example.org' }), { firstName: 'Ana', lastName: 'Ferreira' });
  assert.deepEqual(profileNames({ name: 'Cher', given_name: 'Cher' }), { firstName: 'Cher' });
  assert.deepEqual(profileNames({ given_name: 'A\u202Eb', family_name: 'x@y' }), {}, 'a claim that breaks the rules is left out');
});
