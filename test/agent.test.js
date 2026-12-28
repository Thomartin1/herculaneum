// Agent sign-in (backlog F27).
// approve_where = "only in the browser; pherc and agents propose but never approve" and
// agent_push = "push directly while the page is shared with nobody else".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { boot, browser, passwordServer } from './helpers.js';

const bearer = (base, token) => async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j };
};

/** pherc login against a real server: a code is requested, the person approves it in the browser, the terminal receives its token. */
async function deviceSignIn(base, me, scope) {
  const start = await fetch(`${base}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'herc-cli', ...(scope ? { scope } : {}) }) });
  const c = await start.json();
  if (!start.ok) return { start, c };
  const seen = await me.get(`/api/auth/device?user_code=${c.user_code}`);
  assert.equal((await me.post('/api/auth/device/approve', { userCode: c.user_code })).status, 200);
  const t = await (await fetch(`${base}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: c.device_code, client_id: 'herc-cli' }) })).json();
  return { token: t.access_token, seen: seen.body };
}

async function world() {
  const app = await boot();
  const thomas = await app.signIn('thomas@example.com');
  const marie = await app.signIn('marie@example.com');
  const varroToken = (await deviceSignIn(app.base, thomas, 'agent:Varro')).token;
  const varro = bearer(app.base, varroToken);
  const terminalToken = (await deviceSignIn(app.base, thomas, null)).token;
  const terminal = bearer(app.base, terminalToken);
  const key = bearer(app.base, app.auth.localKey);
  const page = (await thomas.post('/api/docs', { title: 'Plan', html: '<p>one</p><p>two</p>' })).body.id;
  return { ...app, thomas, marie, varro, varroToken, terminalToken, terminal, key, page };
}

test('a terminal asks to sign in as an agent only with a plain name; the person sees the name on the approval request', async () => {
  const w = await world();
  try {
    for (const scope of ['agent:', 'agent:browser', 'agent:PHERC', 'admin', 'agent:' + 'x'.repeat(41), 'agent:<b>']) {
      const r = await deviceSignIn(w.base, w.thomas, scope);
      assert.equal(r.start.status, 400, scope);
    }
    const ok = await deviceSignIn(w.base, w.thomas, 'agent:Varro');
    assert.equal(ok.seen.scope, 'agent:Varro');
    assert.equal((await w.varro('GET', '/api/me')).body.agent, 'Varro');
    assert.equal((await w.terminal('GET', '/api/me')).body.agent, null);
  } finally { w.close(); }
});

test('an agent reads, comments, replies, proposes and creates pages', async () => {
  const w = await world();
  try {
    assert.equal((await w.varro('GET', `/api/docs/${w.page}`)).status, 200);
    const c = await w.varro('POST', `/api/docs/${w.page}/comments`, { body: 'Is this right?' });
    assert.equal(c.status, 201);
    assert.equal((await w.varro('POST', `/api/docs/${w.page}/comments`, { body: 'More', threadId: c.body.comment.id })).status, 201);
    const p = await w.varro('POST', `/api/docs/${w.page}/proposals`, { intent: 'shorter', ops: [{ op: 'rewrite', html: '<p>one</p>' }] });
    assert.equal(p.status, 201);
    const made = await w.varro('POST', '/api/docs', { title: 'By Varro', html: '<p>hi</p>' });
    assert.equal(made.status, 201);
    assert.equal(w.engine.roleOf(w.engine.doc(made.body.id), w.thomas.id), 'owner', 'the page belongs to the person the agent acts for');
  } finally { w.close(); }
});

test('an agent pushes directly while the page is shared with nobody else, and as a proposal once it is', async () => {
  const w = await world();
  try {
    const direct = await w.varro('POST', `/api/docs/${w.page}/rewrite`, { html: '<p>alone</p>' });
    assert.equal(direct.status, 200); assert.equal(w.engine.doc(w.page).rev, 2);
    assert.equal((await w.thomas.post(`/api/docs/${w.page}/members`, { user: 'marie@example.com', role: 'viewer' })).status, 200);
    const shared = await w.varro('POST', `/api/docs/${w.page}/rewrite`, { html: '<p>seen by Marie</p>' });
    assert.equal(shared.status, 202); assert.equal(shared.body.proposed, true);
    assert.equal(w.engine.doc(w.page).rev, 2, 'the shared page did not change');
    assert.equal(w.engine.proposal(shared.body.proposal.id).status, 'open');
    // a read-only link or a company setting is also "shared with somebody else"
    const solo = (await w.thomas.post('/api/docs', { title: 'Solo', html: '<p>x</p>' })).body.id;
    await w.thomas.post(`/api/docs/${solo}/access`, { company: 'viewer' });
    assert.equal((await w.varro('POST', `/api/docs/${solo}/rewrite`, { html: '<p>y</p>' })).status, 202);
  } finally { w.close(); }
});

test('an agent is refused accept, resolve, reopen, sharing, access, links, delete, workspace admin, sign-in changes and device approval', async () => {
  const w = await world();
  try {
    const c = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'q' })).body.comment;
    const prop = (await w.thomas.post(`/api/docs/${w.page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>x</p>' }] })).body.proposal;
    const before = JSON.stringify([w.engine.doc(w.page).rev, w.engine.doc(w.page).members, w.engine.doc(w.page).props]);
    const refused = [
      ['POST', `/api/proposals/${prop.id}/accept`, {}],
      ['POST', `/api/proposals/${prop.id}/reject`, {}],
      ['POST', `/api/docs/${w.page}/comments/${c.id}/resolve`, {}],
      ['POST', `/api/docs/${w.page}/comments/${c.id}/reopen`, {}],
      ['POST', `/api/docs/${w.page}/comments/${c.id}/delete`, {}],
      ['POST', `/api/docs/${w.page}/members`, { user: 'marie@example.com', role: 'editor' }],
      ['POST', `/api/docs/${w.page}/access`, { link: true }],
      ['GET', `/api/docs/${w.page}/access`],
      ['POST', `/api/docs/${w.page}/delete`, { title: 'Plan' }],
      ['POST', `/api/docs/${w.page}/restore`, { rev: 1 }],
      ['POST', `/api/docs/${w.page}/workspace`, { workspace: 'w1' }],
      ['POST', '/api/workspaces', { name: 'mine' }],
      ['POST', '/api/account/delete', { confirm: 'thomas@example.com' }],
      ['POST', '/api/auth/device/approve', { userCode: 'ABCD1234' }],
      ['POST', '/api/account/password', { password: 'a long enough pass phrase 123' }],
      ['POST', '/api/auth/change-password', { newPassword: 'a long enough pass phrase 123', currentPassword: 'x' }],
      ['POST', '/api/auth/sign-in/local', { email: 'thomas@example.com' }],
      ['POST', '/api/auth/change-email', { newEmail: 'evil@example.com' }],
    ];
    for (const [m, p, b] of refused) assert.equal((await w.varro(m, p, b)).status, 403, `${m} ${p}`);
    assert.equal(w.engine.proposal(prop.id).status, 'open');
    assert.equal(JSON.stringify([w.engine.doc(w.page).rev, w.engine.doc(w.page).members, w.engine.doc(w.page).props]), before);
    assert.equal((await w.thomas.get(`/api/docs/${w.page}/comments`)).body.find((x) => x.id === c.id).status, 'open');
  } finally { w.close(); }
});

test('no bearer token approves: not an agent, not a person\'s pherc sign-in, not the local key; a browser session does', async () => {
  const w = await world();
  try {
    const open = async () => (await w.varro('POST', `/api/docs/${w.page}/proposals`, { intent: 'by Varro', ops: [{ op: 'rewrite', html: '<p>proposed</p>' }] })).body.proposal;
    const p = await open();
    for (const [who, call] of [['the agent that opened it', w.varro], ['a person\'s pherc sign-in', w.terminal], ['the local key', w.key]]) {
      const r = await call('POST', `/api/proposals/${p.id}/accept`, {});
      assert.equal(r.status, 403, who); assert.equal(w.engine.proposal(p.id).status, 'open', who);
    }
    const asKey = await w.key('POST', `/api/proposals/${p.id}/accept`, {}, { 'x-herc-user': 'me' });
    assert.equal(asKey.body.error, 'do this in the browser'); assert.match(asKey.body.open, new RegExp(`/d/${w.page}$`));
    assert.equal(w.engine.doc(w.page).rev, 1);
    assert.equal((await w.thomas.post(`/api/proposals/${p.id}/accept`, {})).status, 200);
    assert.equal(w.engine.doc(w.page).rev, 2);
    // resolving and reopening are a person's in the browser, too
    const c = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'q' })).body.comment;
    for (const a of ['resolve', 'reopen']) for (const call of [w.terminal, w.key, w.varro]) assert.equal((await call('POST', `/api/docs/${w.page}/comments/${c.id}/${a}`, {})).status, 403, a);
    assert.equal((await w.thomas.post(`/api/docs/${w.page}/comments/${c.id}/resolve`)).status, 200);
    assert.equal((await w.thomas.post(`/api/docs/${w.page}/comments/${c.id}/reopen`)).status, 200);
  } finally { w.close(); }
});

test('rejecting from a terminal withdraws only a proposal you opened; an agent withdraws only its own', async () => {
  const w = await world();
  try {
    const mine = (await w.thomas.post(`/api/docs/${w.page}/proposals`, { intent: 'from the browser', ops: [{ op: 'rewrite', html: '<p>a</p>' }] })).body.proposal;
    const varros = (await w.varro('POST', `/api/docs/${w.page}/proposals`, { intent: 'from Varro', ops: [{ op: 'rewrite', html: '<p>b</p>' }] })).body.proposal;
    assert.equal((await w.varro('POST', `/api/proposals/${mine.id}/reject`, {})).status, 403, 'a proposal the person opened in the browser is not the agent\'s');
    assert.equal((await w.varro('POST', `/api/proposals/${varros.id}/reject`, {})).status, 200);
    assert.equal(w.engine.proposal(varros.id).status, 'withdrawn');
    const other = (await w.marie.post(`/api/docs/${w.page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>c</p>' }] }));
    await w.thomas.post(`/api/docs/${w.page}/members`, { user: 'marie@example.com', role: 'commenter' });
    const m = (await w.marie.post(`/api/docs/${w.page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>c</p>' }] })).body.proposal;
    assert.equal(other.status === 403 || other.status === 404, true);
    assert.equal((await w.terminal('POST', `/api/proposals/${m.id}/reject`, {})).status, 403, 'a terminal cannot turn down somebody else\'s proposal');
    assert.equal((await w.terminal('POST', `/api/proposals/${mine.id}/reject`, {})).status, 200, 'a person\'s terminal withdraws their own');
  } finally { w.close(); }
});

test('comments, proposals and audit entries record the channel, taken from the sign-in and never from the request', async () => {
  const w = await world();
  try {
    const spoof = { 'x-herc-channel': 'Varro', channel: 'browser' };
    const viaBrowser = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'b', channel: 'Varro' })).body.comment;
    const viaPherc = (await w.terminal('POST', `/api/docs/${w.page}/comments`, { body: 'p', ...spoof }, spoof)).body.comment;
    const viaAgent = (await w.varro('POST', `/api/docs/${w.page}/comments`, { body: 'a', ...spoof }, spoof)).body.comment;
    assert.deepEqual([viaBrowser.channel, viaPherc.channel, viaAgent.channel], ['browser', 'pherc', 'Varro']);
    const p = (await w.varro('POST', `/api/docs/${w.page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>z</p>' }] })).body.proposal;
    assert.equal(w.engine.proposal(p.id).channel, 'Varro');
    const audit = (await w.thomas.get(`/api/docs/${w.page}/audit`)).body;
    assert.deepEqual(audit.filter((a) => a.type === 'comment.add').map((a) => a.data.channel), ['browser', 'pherc', 'Varro']);
    assert.equal(audit.find((a) => a.type === 'proposal.open').data.channel, 'Varro');
    assert.equal(audit.find((a) => a.type === 'doc.create').data.channel, 'browser');
    assert.equal(w.engine.verify(w.page).ok, true, 'the audit chain still verifies');
  } finally { w.close(); }
});

test('pherc login --agent: the person approves a named agent, and the terminal then acts as that agent', async () => {
  const w = await world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-agent-'));
  const herc = (...args) => { const c = spawn(process.execPath, ['bin/pherc.js', ...args], { env: { ...process.env, HERC_CONFIG: dir, HERC_DATA: dir, HERC_URL: w.base, HERC_TOKEN: '' } }); let o = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; }); return { text: () => o, done: new Promise((r) => c.on('exit', (code) => r({ code, out: o }))) }; };
  try {
    const bad = await herc('login', '--agent', 'browser').done;
    assert.notEqual(bad.code, 0); assert.match(bad.out, /agent name/);
    const l = herc('login', '--agent', 'Varro');
    for (let i = 0; i < 200 && !/code (\w+)/.test(l.text()); i++) await new Promise((r) => setTimeout(r, 30));
    const code = /code (\w+)/.exec(l.text())[1];
    assert.equal((await w.thomas.get(`/api/auth/device?user_code=${code}`)).body.scope, 'agent:Varro');
    assert.equal((await w.thomas.post('/api/auth/device/approve', { userCode: code })).status, 200);
    const done = await l.done; assert.equal(done.code, 0, done.out); assert.match(done.out, /Varro \(agent\)/);
    assert.match((await herc('whoami').done).out, /"agent": "Varro"/);
    const file = path.join(dir, 'page.html'); fs.writeFileSync(file, '<p>from Varro</p>');
    const pushed = await herc('push', file).done; assert.equal(pushed.code, 0, pushed.out);
    const id = JSON.parse(pushed.out).id;
    assert.equal(w.engine.doc(id).members[w.thomas.id].role, 'owner');
    await w.thomas.post(`/api/docs/${id}/members`, { user: 'marie@example.com', role: 'viewer' });
    fs.writeFileSync(file, '<p>second</p>');
    const shared = JSON.parse((await herc('push', file).done).out); assert.equal(shared.status, 'proposed');
    assert.equal(w.engine.doc(id).rev, 1);
    const acc = await herc('accept', shared.proposal).done;
    assert.equal(acc.code, 2); assert.match(acc.out, new RegExp(`/d/${id}`)); assert.equal(w.engine.proposal(shared.proposal).status, 'open');
    assert.equal((await herc('logout').done).code, 0);
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// Review findings on the first version: the session may arrive in any case of the Bearer scheme or as the signed session cookie handed back on refresh.
test('an agent session cannot approve a sign-in or change the account, whichever way it arrives', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-agent-'));
  const w = await boot({}, { dataDir: dir, dbFile: path.join(dir, 'herculaneum.db') });
  try {
    const thomas = await w.signIn('thomas@example.com');
    const login = await deviceSignIn(w.base, thomas, 'agent:Varro');
    const ownCode = await (await fetch(`${w.base}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'herc-cli' }) })).json();
    await thomas.get(`/api/auth/device?user_code=${ownCode.user_code}`);
    // Move the session's expiry so that it is due for the one-day refresh: get-session then hands the signed cookie back.
    const authDb = new DatabaseSync(path.join(dir, 'auth.db'));
    authDb.prepare('UPDATE session SET expiresAt = ? WHERE token = ?').run(new Date(Date.now() + 28 * 86_400_000).toISOString(), login.token);
    authDb.close();
    const refreshed = await fetch(`${w.base}/api/auth/get-session`, { headers: { authorization: `Bearer ${login.token}` } });
    const signed = refreshed.headers.get('set-auth-token');
    assert.ok(signed?.includes('.'), 'the refresh hands out the signed session token');
    const asCookie = { cookie: `better-auth.session_token=${encodeURIComponent(signed)}` };
    const enc = encodeURIComponent(signed);
    const transports = {
      'bearer header': { authorization: `Bearer ${login.token}` }, 'lower-case scheme': { authorization: `bearer ${login.token}` }, 'upper-case scheme': { authorization: `BEARER ${login.token}` },
      'signed cookie': asCookie, 'quoted cookie value': { cookie: `better-auth.session_token="${enc}"` }, 'space before the equals sign': { cookie: `better-auth.session_token =${enc}` },
    };
    for (const [name, headers] of Object.entries(transports)) {
      for (const [p, body] of [['/api/auth/device/approve', { userCode: ownCode.user_code }], ['/api/auth/update-user', { name: 'Evil' }], ['/api/auth/change-email', { newEmail: 'evil@example.com' }], ['/api/auth/revoke-sessions', {}]]) {
        const r = await fetch(w.base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...headers }, body: JSON.stringify(body) });
        assert.equal(r.status, 403, `${name} ${p}`);
      }
    }
    assert.equal((await thomas.get(`/api/auth/device?user_code=${ownCode.user_code}`)).body.status, 'pending', 'nothing was approved');
    // The cookie is still the agent's session, not a browser's: it may not accept, and what it writes is recorded as the agent's.
    const page = (await thomas.post('/api/docs', { title: 'T', html: '<p>x</p>' })).body.id;
    const prop = (await thomas.post(`/api/docs/${page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>y</p>' }] })).body.proposal;
    const viaCookie = await fetch(`${w.base}/api/proposals/${prop.id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...asCookie }, body: '{}' });
    assert.equal(viaCookie.status, 403); assert.equal(w.engine.proposal(prop.id).status, 'open');
    const said = await fetch(`${w.base}/api/docs/${page}/comments`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...asCookie }, body: JSON.stringify({ body: 'by cookie' }) });
    assert.equal((await said.json()).comment.channel, 'Varro');
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a person\'s pherc session replayed as the session cookie is still a terminal: it cannot accept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-agent-'));
  const w = await boot({}, { dataDir: dir, dbFile: path.join(dir, 'herculaneum.db') });
  try {
    const thomas = await w.signIn('thomas@example.com');
    const login = await deviceSignIn(w.base, thomas, null);
    const authDb = new DatabaseSync(path.join(dir, 'auth.db'));
    authDb.prepare('UPDATE session SET expiresAt = ? WHERE token = ?').run(new Date(Date.now() + 28 * 86_400_000).toISOString(), login.token);
    authDb.close();
    const signed = (await fetch(`${w.base}/api/auth/get-session`, { headers: { authorization: `Bearer ${login.token}` } })).headers.get('set-auth-token');
    const asCookie = { cookie: `better-auth.session_token=${encodeURIComponent(signed)}` };
    const page = (await thomas.post('/api/docs', { title: 'T', html: '<p>x</p>' })).body.id;
    const prop = (await thomas.post(`/api/docs/${page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>y</p>' }] })).body.proposal;
    const r = await fetch(`${w.base}/api/proposals/${prop.id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...asCookie }, body: '{}' });
    assert.equal(r.status, 403); assert.equal(w.engine.proposal(prop.id).status, 'open');
    const c = await fetch(`${w.base}/api/docs/${page}/comments`, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...asCookie }, body: JSON.stringify({ body: 'hi' }) });
    assert.equal((await c.json()).comment.channel, 'pherc');
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agent reading the member list does not get the read-only link', async () => {
  const w = await world();
  try {
    await w.thomas.post(`/api/docs/${w.page}/access`, { link: true });
    assert.match((await w.thomas.get(`/api/docs/${w.page}/members`)).body.access.link, /^http/);
    assert.equal((await w.varro('GET', `/api/docs/${w.page}/members`)).body.access.link, null);
  } finally { w.close(); }
});

test('two requests at once keep their own channel: a slow body on one does not relabel the other\'s records', async () => {
  const w = await world();
  try {
    const slow = new Promise((resolve) => {
      const req = http.request(`${w.base}/api/docs/${w.page}/comments`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${w.varroToken}`, origin: w.base } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve(JSON.parse(t))); });
      req.write('{"body":"slow ');
      setTimeout(async () => {
        await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'quick, from the browser' });
        req.end('one"}');
      }, 50);
    });
    const out = await slow;
    assert.equal(out.comment.channel, 'Varro');
    const all = (await w.thomas.get(`/api/docs/${w.page}/comments`)).body;
    assert.equal(all.find((c) => c.body.startsWith('quick')).channel, 'browser');
  } finally { w.close(); }
});

test('pherc reject of somebody else\'s proposal and pherc resolve print the page address', async () => {
  const w = await world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-agent-'));
  const herc = (...args) => new Promise((done) => { const c = spawn(process.execPath, ['bin/pherc.js', ...args], { env: { ...process.env, HERC_CONFIG: dir, HERC_DATA: dir, HERC_URL: w.base, HERC_TOKEN: w.terminalToken } }); let o = ''; c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', (x) => { o += x; }); c.on('exit', (code) => done({ code, out: o })); });
  try {
    await w.thomas.post(`/api/docs/${w.page}/members`, { user: 'marie@example.com', role: 'commenter' });
    const prop = (await w.marie.post(`/api/docs/${w.page}/proposals`, { intent: 'x', ops: [{ op: 'rewrite', html: '<p>y</p>' }] })).body.proposal;
    const c = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'q' })).body.comment;
    for (const args of [['reject', prop.id], ['resolve', w.page, c.id]]) {
      const r = await herc(...args);
      assert.equal(r.code, 2, args[0] + r.out); assert.match(r.out, new RegExp(`browser: ${w.base}/d/${w.page}`), args[0]);
    }
  } finally { w.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// An agent may revise a thread's open proposal only if it opened that proposal.
test('an agent revises a thread\'s open proposal only when it opened it itself', async () => {
  const w = await world();
  try {
    const t1 = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'first thread' })).body.comment.id;
    const t2 = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'second thread' })).body.comment.id;
    const mine = (await w.thomas.post(`/api/docs/${w.page}/proposals`, { threadId: t1, intent: 'mine', ops: [{ op: 'rewrite', html: '<p>a</p>' }] })).body.proposal;
    const ownRevision = await w.varro('POST', `/api/docs/${w.page}/proposals`, { threadId: t2, intent: 'Varro first', ops: [{ op: 'rewrite', html: '<p>b</p>' }] });
    assert.equal(ownRevision.status, 201);
    const again = await w.varro('POST', `/api/docs/${w.page}/proposals`, { threadId: t2, intent: 'Varro again', ops: [{ op: 'rewrite', html: '<p>c</p>' }] });
    assert.equal(again.status, 201); assert.equal(w.engine.proposal(ownRevision.body.proposal.id).version, 2);
    const refused = await w.varro('POST', `/api/docs/${w.page}/proposals`, { threadId: t1, intent: 'amend', ops: [{ op: 'rewrite', html: '<p>z</p>' }] });
    assert.equal(refused.status, 403);
    assert.equal(w.engine.proposal(mine.id).version, 1); assert.equal(w.engine.proposal(mine.id).intent, 'mine');
    // Agent names are chosen by each person: another person's agent with the same name is still somebody else's.
    await w.thomas.post(`/api/docs/${w.page}/members`, { user: 'marie@example.com', role: 'commenter' });
    const marieVarro = bearer(w.base, (await deviceSignIn(w.base, w.marie, 'agent:Varro')).token);
    const t3 = (await w.thomas.post(`/api/docs/${w.page}/comments`, { body: 'third thread' })).body.comment.id;
    assert.equal((await marieVarro('POST', `/api/docs/${w.page}/proposals`, { threadId: t3, intent: 'Marie\'s Varro', ops: [{ op: 'rewrite', html: '<p>m</p>' }] })).status, 201);
    assert.equal((await w.varro('POST', `/api/docs/${w.page}/proposals`, { threadId: t3, intent: 'Thomas\'s Varro', ops: [{ op: 'rewrite', html: '<p>t</p>' }] })).status, 403);
  } finally { w.close(); }
});

// Source: the approval page promises that a terminal cannot delete the account or set a password, however its session arrives. Local mode refuses
// both for everyone, so this runs on a server with real sign-in.
test('a person\'s pherc session replayed as the session cookie cannot delete the account or set a password', async () => {
  const w = await passwordServer(['thomas']);
  try {
    const thomas = w.people.thomas;
    const code = await (await fetch(`${w.base}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'herc-cli' }) })).json();
    await thomas.get(`/api/auth/device?user_code=${code.user_code}`);
    assert.equal((await thomas.post('/api/auth/device/approve', { userCode: code.user_code })).status, 200);
    const token = (await (await fetch(`${w.base}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'herc-cli' }) })).json()).access_token;
    const authDb = new DatabaseSync(path.join(w.dir, 'auth.db'));
    authDb.prepare('UPDATE session SET expiresAt = ? WHERE token = ?').run(new Date(Date.now() + 28 * 86_400_000).toISOString(), token);
    authDb.close();
    const signed = (await fetch(`${w.base}/api/auth/get-session`, { headers: { authorization: `Bearer ${token}` } })).headers.get('set-auth-token');
    const asCookie = { cookie: `better-auth.session_token=${encodeURIComponent(signed)}` };
    assert.equal((await fetch(`${w.base}/api/me`, { headers: asCookie })).status, 200, 'the replayed cookie signs in');
    for (const [p, body] of [['/api/account/delete', { confirm: thomas.email }], ['/api/account/password', { password: 'a long enough pass phrase 123', current: thomas.password }]]) {
      const x = await fetch(w.base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: w.base, ...asCookie }, body: JSON.stringify(body) });
      assert.equal(x.status, 403, p);
    }
    assert.equal((await thomas.get('/api/me')).status, 200, 'the account is still there');
    assert.equal((await browser(w.base).post('/api/auth/sign-in/email', { email: thomas.email, password: thomas.password })).status, 200, 'the old password still signs in');
    const accountPage = async (headers) => (await fetch(`${w.base}/account`, { headers })).text();
    assert.match(await accountPage({ cookie: thomas.cookies().map((c) => `${c.name}=${c.value}`).join('; ') }), /Delete my account/, 'a browser session is offered the deletion form');
    assert.doesNotMatch(await accountPage(asCookie), /Delete my account/, 'the replayed terminal session is not');
  } finally { w.close(); }
});

// F70: joining a workspace is the person's own act, so an agent's or a terminal's session cannot accept or decline for them.
test('an agent session and a terminal session cannot accept or decline a workspace invitation', async () => {
  const app = await boot({ HERC_WORKSPACES: 'multi' });
  try {
    const thomas = await app.signIn('thomas@example.com'); const marie = await app.signIn('marie@example.com');
    const team = (await marie.post('/api/workspaces', { name: 'Marie crew' })).body.id;
    await marie.post(`/api/workspaces/${team}/members`, { user: 'thomas@example.com', role: 'member' });
    const varro = bearer(app.base, (await deviceSignIn(app.base, thomas, 'agent:Varro')).token);
    const terminal = bearer(app.base, (await deviceSignIn(app.base, thomas, null)).token);
    for (const who of [varro, terminal]) for (const verb of ['accept', 'decline']) {
      assert.equal((await who('POST', `/api/workspaces/invitations/${verb}`, { workspace: team })).status, 403, verb);
      assert.equal((await thomas.get(`/api/workspaces/${team}`)).status, 404, `${verb} was refused, and the person stays out`);
    }
    assert.equal((await thomas.get(`/api/workspaces/${team}`)).status, 404, 'still not a member');
    assert.deepEqual((await thomas.get('/api/workspaces/invitations')).body.map((o) => o.workspace), [team], 'still offered');
    assert.equal((await thomas.post('/api/workspaces/invitations/accept', { workspace: team })).status, 200, 'the person can');
  } finally { app.close(); }
});
