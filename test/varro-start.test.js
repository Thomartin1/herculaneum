// Design 3.1, 3.5, 4.4.1 (the captain's asks): "Varro should be properly tagged like a person" and "something to manually trigger Varro /
// indicate that Varro is working". A tag joins a saved waiting list; one press runs one job over it; the page's readers see the state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tagged } from '../app/comments.js';
import { varroEnv, byStep, triage, item, proposal } from './helpers-varro.js';
import { startScratch } from '../scripts/try.js';
import { standInProvider } from '../src/varro/standin.js';
import { SqliteStore } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { VarroService } from '../src/varro/service.js';

const DAY = 86_400_000;
const answer = (reply = 'ok') => triage({ next: 'answer', reply });
const tag = (v, user, body, block) => v.ask(user, body, { hold: true, blockId: v.block(block) });

test('a tag joins the page\'s waiting list and starts no job, and the comment is marked as a call for Varro', async () => {
  const v = varroEnv({ script: byStep({ triage: [answer()] }) });
  const r = await tag(v, 'bob', '@Varro shorten the summary', 'Revenue');
  const plain = await tag(v, 'bob', 'I will do this myself', 'Costs');
  assert.equal(v.provider.calls.length, 0);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, [r.comment.id]);
  assert.equal(v.engine.store.getComment(r.comment.id).varro, true);
  assert.equal(v.engine.store.getComment(plain.comment.id).varro, undefined);
  assert.deepEqual(v.said(r.comment.id), []);
});

test('the waiting list is saved with the thread: a service started after a restart still has it, and starts nothing by itself', async () => {
  const v = varroEnv({ script: byStep({ triage: [answer()] }) });
  const r = await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  const engine2 = new Engine({ store: v.store, now: () => v.now.t });
  const service2 = new VarroService({ engine: engine2, harness: v.harness, log: () => {} }).attach();
  assert.deepEqual(service2.waitingOn(v.doc.id).map((w) => [w.threadId, w.requester]), [[r.comment.id, 'bob']]);
  assert.equal(v.provider.calls.length, 0);
});

test('one press runs one job over every waiting request, each charged to its own requester', async () => {
  let v;
  v = varroEnv({ script: byStep({ triage: [triage(), triage()], edit: [() => {
    const [t1, t2] = v.engine.listComments(v.doc.id).map((t) => t.id);
    return { json: proposal([item(t1, [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent', replace: 'Revenue rose twelve percent' }]), item(t2, [{ op: 'patch', block: v.block('Costs'), find: 'Costs stayed flat', replace: 'Costs held flat' }], { title: 'Costs' })]) };
  }] }) });
  await tag(v, 'bob', '@varro tighten the revenue sentence', 'Revenue');
  await tag(v, 'cleo', '@varro tighten the costs sentence', 'Costs');
  assert.equal(v.provider.calls.length, 0);
  const r = await v.press('bob');
  assert.deepEqual([r.ok, r.started], [true, 2]);
  assert.equal(v.provider.calls.filter((c) => c.schema?.name !== 'triage').length, 1);
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  assert.deepEqual([...new Set(v.usage().filter((u) => u.step === 'edit').map((u) => u.requester))].sort(), ['bob', 'cleo']);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, []);
  assert.match((await v.press('bob')).message, /Nothing is waiting/);
});

test('an answer to Varro\'s question resumes at once, alone, and leaves the other waiting requests for the next press', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ clarity: 'unclear', reply: 'Which sentence?', options: ['The revenue one', 'The costs one'] }), answer('Done.')] }) });
  const first = await v.ask('bob', '@varro make it shorter', { blockId: v.block('Revenue') }); // pressed by the helper: Varro asks
  assert.deepEqual(v.service.state(v.doc.id, 'bob').asked, [first.comment.id]);
  const other = await tag(v, 'cleo', '@varro soften the outlook', 'We expect');
  await v.ask('bob', '1', { hold: true, threadId: first.comment.id });
  assert.match(v.said(first.comment.id).at(-1), /Done\./);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, [other.comment.id], 'the other request still waits for a press');
  assert.deepEqual(v.said(other.comment.id), []);
});

test('a waiting request lapses after 14 days, without a message, and the hourly sweep counts it', async () => {
  const v = varroEnv({ script: byStep() });
  const r = await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  v.now.t += 13 * DAY;
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, [r.comment.id]);
  v.now.t += 2 * DAY;
  assert.equal(v.service.sweep(), 1);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, []);
  assert.equal((await v.press('bob')).ok, false);
  assert.deepEqual(v.said(r.comment.id), []);
});

test('a lapsed request is neither shown nor started, even when the sweep has not run', async () => {
  const v = varroEnv({ script: byStep() });
  await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  v.now.t += 15 * DAY;
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, []);
  assert.match((await v.press('bob')).message, /Nothing is waiting/);
  assert.equal(v.provider.calls.length, 0);
});

test('resolving a waiting thread withdraws its request: it is not shown and the next press does not answer or charge it', async () => {
  const v = varroEnv({ script: byStep() });
  const r = await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  v.engine.resolveThread(r.comment.id, 'ana', true);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, []);
  assert.match((await v.press('bob')).message, /Nothing is waiting/);
  assert.equal(v.provider.calls.length, 0);
});

test('@varro is drawn as a tag only in a comment the server marked as a call for Varro', () => {
  const D = { pp: [{ id: 'varro', name: 'Varro', agent: true, builtin: true }], nm: {} };
  const c = { body: 'please @varro look', mentions: ['varro'], people: [] };
  assert.deepEqual(tagged(c, D).map((x) => x.at), [false]);
  assert.deepEqual(tagged({ ...c, varro: true }, D).filter((x) => x.at).map((x) => x.text), ['@varro']);
  assert.deepEqual(tagged({ ...c, varro: true }, { pp: [], nm: {} }).filter((x) => x.at).map((x) => x.text), ['@varro'], 'a call stays a tag after Varro is switched off');
});

test('a press is refused for a viewer, where Varro is off, and while Varro is paused', async () => {
  const v = varroEnv({ script: byStep({ triage: [answer()] }) });
  await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  assert.equal(v.service.start(v.doc.id, 'vic').reason, 'forbidden');
  v.harness.store.setSetting('varro.paused_until', String(v.now.t + DAY));
  assert.match(v.service.start(v.doc.id, 'bob').message, /unavailable/);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').pausedUntil, v.now.t + DAY);
  v.harness.store.setSetting('varro.paused_until', '0');
  v.store.setVarroWorkspace(v.doc.workspaceId, { enabled: false });
  assert.match(v.service.start(v.doc.id, 'bob').message, /not on/);
  assert.deepEqual(v.service.state(v.doc.id, 'bob'), { canCall: false, canStart: false, working: [], waiting: [], asked: [], pausedUntil: null });
  assert.equal(v.provider.calls.length, 0);
});

test('a tag while Varro is paused gets the unavailable sentence and joins no list', async () => {
  const v = varroEnv({ script: byStep() });
  v.store.setSetting('varro.paused_until', String(v.now.t + DAY));
  const r = await tag(v, 'bob', '@varro shorten the summary', 'Revenue');
  assert.deepEqual(v.said(r.comment.id), ['Varro is unavailable for now.']);
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, []);
});

test('Varro is listed last among the people to tag, as an agent, and only to someone who may comment where it is on', async () => {
  const v = varroEnv({ script: byStep() });
  const last = (u) => v.engine.people(v.doc.id, u).at(-1);
  assert.deepEqual(last('bob'), { id: 'varro', name: 'Varro', agent: true, builtin: true });
  assert.equal(v.engine.people(v.doc.id, 'vic').some((p) => p.id === 'varro'), false);
  v.store.setVarroWorkspace(v.doc.workspaceId, { enabled: false });
  assert.equal(v.engine.people(v.doc.id, 'bob').some((p) => p.id === 'varro'), false);
});

// The same through the real HTTP interface, on the scratch server's four people and its stand-in model.
async function deviceToken(base, me, scope) {
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  const c = await post('/api/auth/device/code', { client_id: 'herc-cli', ...(scope ? { scope } : {}) });
  await me.get(`/api/auth/device?user_code=${c.user_code}`);
  assert.equal((await me.post('/api/auth/device/approve', { userCode: c.user_code })).status, 200);
  const t = await post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: c.device_code, client_id: 'herc-cli' });
  return t.access_token;
}

test('GET and POST /api/docs/:id/varro: the page\'s readers see thread ids, anyone who can comment starts one job, tokens and agents are refused', async () => {
  const provider = standInProvider((req) => ({ json: req.schema?.name === 'triage' ? triage({ next: 'answer', reply: 'It is the third quarter.' }) : undefined }));
  const s = await startScratch({ varroOn: true, varroEnv: { MISTRAL_API_KEY: 'stand-in-key' }, varroProvider: provider });
  try {
    const { owner, commenter, viewer } = Object.fromEntries(await Promise.all(s.people.map(async (p) => [p.role, await s.signIn(p.email, p.name)])));
    const id = s.docs[0].id;
    const made = await commenter.post(`/api/docs/${id}/comments`, { body: '@Varro which quarter is this?' });
    assert.equal(made.status, 201);
    const thread = made.body.comment.threadId;
    for (const who of [viewer, commenter]) assert.deepEqual((await who.get(`/api/docs/${id}/varro`)).body, { canCall: who === commenter, canStart: who === commenter, working: [], waiting: [thread], asked: [], pausedUntil: null });
    assert.equal(provider.calls.length, 0, 'a tag spends nothing');
    assert.equal((await viewer.post(`/api/docs/${id}/varro/start`)).status, 403);
    const press = (token) => fetch(`${s.base}/api/docs/${id}/varro/start`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: s.base }, body: '{}' });
    const agent = await press(await deviceToken(s.base, owner, 'agent:Atlas'));
    assert.deepEqual([agent.status, (await agent.json()).error], [403, 'an agent sign-in cannot do this']);
    // A commenter's own terminal sign-in passes the agent allow-list, so only the route's own check stops it.
    const terminal = await press(await deviceToken(s.base, commenter));
    assert.equal(terminal.status, 403);
    assert.match((await terminal.json()).error, /do this in the browser/);
    assert.equal(provider.calls.length, 0);
    const go = await commenter.post(`/api/docs/${id}/varro/start`);
    assert.deepEqual([go.status, go.body.started], [200, 1]);
    for (let i = 0; i < 50 && (await owner.get(`/api/docs/${id}/comments`)).body.find((t) => t.id === thread).replies.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const after = (await owner.get(`/api/docs/${id}/comments`)).body.find((t) => t.id === thread);
    assert.deepEqual(after.replies.map((r) => [r.author, r.body]), [['varro', 'It is the third quarter.']]);
    assert.equal(after.replies[0].channel, undefined, 'a press job runs outside the request that pressed');
    const stranger = await s.signIn('stranger@bench.test', 'Stranger');
    assert.equal((await stranger.get(`/api/docs/${id}/varro`)).status, 404);
    assert.equal((await owner.get(`/api/docs/${id}/names`)).body.varro, 'Varro');
    assert.equal((await commenter.post(`/api/docs/${id}/varro/start`)).status, 409);
    assert.equal((await owner.get(`/api/docs/${id}/people`)).body.at(-1).id, 'varro');
    assert.equal((await viewer.get(`/api/docs/${id}/people`)).body.some((p) => p.id === 'varro'), false);
  } finally { await s.stop(); }
});
