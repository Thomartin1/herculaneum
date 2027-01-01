import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { RateLimit } from '../src/limits.js';
import { run as admin } from '../src/admin.js';
import { Harness, CapError, REPLIES } from '../src/varro/harness.js';
import { Ledger } from '../src/varro/ledger.js';
import { harnessFromEnv } from '../src/varro/index.js';
import { standInProvider } from '../src/varro/standin.js';
import { PUBLIC_ERROR_REPLY } from '../src/varro/provider.js';
import { microEuros } from '../src/varro/config.js';

// Intent (design 6.3, 6.4): every cap is checked before a call against that call's worst case; the ledger and traces; the kill switch.
const SMALL = 'mistral-small-2603';
const LARGE = 'mistral-large-4-0';
const NOW = Date.parse('2027-01-15T10:00:00Z');
const ctx = { docId: 'd1', workspaceId: 'w1', requester: 'ana', threadId: 'c1', jobId: 'j1' };
// 6 044 characters sent (the message plus its JSON wrapper), at 2 per token: 3 022 in. Worst case on Small 4, EU endpoint, 1 000 out: ceil((3022 x 0.1275 + 1000 x 0.51) x 1.1) = 985 micro-euros.
const call = (o = {}) => ({ step: 'edit', promptVersion: 'varro-edit@1', model: SMALL, system: 's', messages: [{ role: 'user', content: 'x'.repeat(6000) }], maxTokens: 1000, timeoutMs: 5000, ...o });
const answer = (inn = 3000, out = 500) => ({ json: { ok: true }, usage: { in: inn, out, cachedIn: 0 } });

function make({ script = () => answer(), caps = {}, env = {}, fullText = false, now = { t: NOW }, store = new SqliteStore(':memory:'), rates } = {}) {
  const provider = standInProvider(script, { endpointFactor: 1.1 });
  const h = new Harness({ store, provider, ledger: new Ledger(store, { fullText }), now: () => now.t, rates: rates ?? new RateLimit(() => now.t), env, caps, sleep: async () => {}, log: () => {}, backoffMs: 0 });
  return { h, provider, store, now };
}
const begin = (h, o = {}) => { const r = h.beginRequest({ ...ctx, ...o }); assert.ok(r.ok, `refused by ${r.layer}`); return r.request; };
const rows = (store) => store.db.prepare('SELECT * FROM varro_usage ORDER BY id').all().map((r) => ({ ...r }));
const refusedBy = async (p) => p.then(() => null, (e) => (e instanceof CapError ? e : Promise.reject(e)));

test('a call that fits goes through, is priced from the real usage, and lands in the ledger and the trace', async () => {
  const { h, store, provider } = make();
  const out = await begin(h).complete(call());
  assert.deepEqual(out.json, { ok: true });
  assert.equal(provider.calls.length, 1);
  // (3000 x 0.1275 + 500 x 0.51) x 1.1 = 701.25, rounded up
  assert.equal(out.costMicro, 702);
  const [r] = rows(store);
  assert.deepEqual({ doc: r.doc_id, ws: r.workspace_id, who: r.requester, thread: r.thread_id, job: r.job_id, step: r.step, model: r.model, i: r.tokens_in, o: r.tokens_out, c: r.cost_micro, outcome: r.outcome, pv: r.prompt_version },
    { doc: 'd1', ws: 'w1', who: 'ana', thread: 'c1', job: 'j1', step: 'edit', model: SMALL, i: 3000, o: 500, c: 702, outcome: 'ok', pv: 'varro-edit@1' });
  assert.equal(r.request_id, 'standin-1');
});

test('traces keep the text of a call only on a local server; a hosted one keeps counts and verdicts', async () => {
  const text = (store) => store.db.prepare('SELECT * FROM varro_trace').get();
  const local = make({ fullText: true });
  const out = await begin(local.h).complete(call({ system: 'SYSTEM-TEXT' }));
  local.h.ledger.settleTrace(out.traceId, { verdict: 'valid', outcome: 'proposed' });
  const l = text(local.store);
  assert.match(l.messages, /SYSTEM-TEXT/);
  assert.match(l.answer, /"ok":true/);
  assert.deepEqual({ v: l.verdict, o: l.outcome, step: l.step, tin: l.tokens_in }, { v: 'valid', o: 'proposed', step: 'edit', tin: 3000 });
  const hosted = make({ fullText: false });
  await begin(hosted.h).complete(call({ system: 'SYSTEM-TEXT' }));
  const t = text(hosted.store);
  assert.deepEqual({ m: t.messages, a: t.answer, tools: t.tools }, { m: null, a: null, tools: null });
  assert.equal(t.tokens_in, 3000);
  assert.doesNotMatch(JSON.stringify(rows(hosted.store)), /SYSTEM-TEXT/);
});

test('request ceiling: a call whose worst case would cross 0.25 euro is refused although the spend so far is under it', async () => {
  // Large 4, 3 000 in and 130 000 out: worst case far above 0.25; Small 4 with a small answer is fine.
  const { h, provider } = make();
  const req = begin(h);
  const e = await refusedBy(req.complete(call({ model: LARGE, maxTokens: 130_000 })));
  assert.equal(e.layer, 'request-cost');
  assert.equal(e.reply, REPLIES['request-cost']);
  assert.equal(provider.calls.length, 0, 'refused before the provider was reached');
  assert.equal(rows(h.store).at(-1).outcome, 'refused:request-cost');
  assert.ok((await req.complete(call())).costMicro > 0, 'a request that was refused once can still make a small call');
});

test('request calls: the seventeenth call of a request is refused', async () => {
  const { h, provider } = make();
  const req = begin(h);
  for (let i = 0; i < 16; i++) await req.complete(call({ maxTokens: 10 }));
  assert.equal((await refusedBy(req.complete(call({ maxTokens: 10 })))).layer, 'request-calls');
  assert.equal(provider.calls.length, 16);
});

test('two calls in flight cannot both pass a cap that only one fits', async () => {
  // each worst case is 985; a page cap of 1 500 micro-euros fits one
  const gate = Promise.withResolvers();
  const { h, provider } = make({ script: () => async () => { await gate.promise; return answer(); }, caps: { pageMonth: 1500 } });
  const first = begin(h).complete(call());
  const e = await refusedBy(begin(h, { requester: 'bob' }).complete(call()));
  assert.equal(e.layer, 'page-month');
  gate.resolve();
  await first;
  assert.equal(provider.calls.length, 1);
});

test('page month (2 euros): the page is stopped before the call that could cross it, other pages go on', async () => {
  const { h, store, provider } = make({ caps: { personDay: microEuros(50), personDayRequests: 1000 } });
  store.q('INSERT INTO varro_usage (at, doc_id, workspace_id, requester, step, model, cost_micro, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(NOW - 86_400_000, 'd1', 'w1', 'zoe', 'edit', SMALL, microEuros(1.9995), 'ok');
  const e = await refusedBy(begin(h).complete(call()));
  assert.equal(e.layer, 'page-month');
  assert.equal(e.reply, "Varro's allowance for this page is used up this month; the owner can raise it.");
  assert.equal(provider.calls.length, 0);
  await begin(h, { docId: 'd2' }).complete(call());
  assert.equal(provider.calls.length, 1);
  // last month's spend does not count this month (UTC calendar)
  const next = make({ store, now: { t: Date.parse('2027-02-01T00:00:00Z') } });
  await begin(next.h).complete(call());
  assert.equal(next.provider.calls.length, 1);
});

test('workspace month reads the workspace setting and never goes above the server cap; the server cap stops everyone', async () => {
  const { h, store, provider } = make({ caps: { pageMonth: microEuros(50), personDay: microEuros(50) } });
  store.setVarroWorkspace('w1', { caps: { cap_eur: 0.0009 } }); // 900 micro-euros: below this call's worst case of 985
  assert.equal((await refusedBy(begin(h).complete(call()))).layer, 'workspace-month');
  assert.equal(h.workspaceCap('w1'), 900);
  store.setVarroWorkspace('w1', { caps: { cap_eur: 1000 } });
  assert.equal(h.workspaceCap('w1'), microEuros(9), 'a workspace setting above the server cap is cut to it');
  const tight = make({ env: { HERC_VARRO_SERVER_CAP_EUR: '0.0009' } });
  assert.equal((await refusedBy(begin(tight.h).complete(call()))).layer, 'server-month');
  assert.equal(tight.provider.calls.length, 0);
  assert.equal(provider.calls.length, 0);
});

test('person day: 1 euro, answered once and then silence; and 100 requests a day', async () => {
  const { h, store, provider } = make({ caps: { pageMonth: microEuros(50), workspaceMonth: microEuros(50) } });
  store.q('INSERT INTO varro_usage (at, doc_id, workspace_id, requester, step, model, cost_micro, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(NOW - 3_600_000, 'other', 'w1', 'ana', 'edit', SMALL, microEuros(0.9995), 'ok');
  const first = await refusedBy(begin(h).complete(call()));
  assert.equal(first.layer, 'person-day');
  assert.equal(first.reply, REPLIES['person-day']);
  const again = await refusedBy(begin(h).complete(call()));
  assert.equal(again.reply, null, 'the second refusal of the day says nothing');
  assert.equal(provider.calls.length, 0);

  const busy = make({ caps: { personDayRequests: 3 } });
  for (let i = 0; i < 3; i++) await begin(busy.h).complete(call({ maxTokens: 10 }));
  const r = busy.h.beginRequest(ctx);
  assert.deepEqual({ ok: r.ok, layer: r.layer, reply: r.reply }, { ok: false, layer: 'person-day', reply: REPLIES['person-day'] });
  assert.equal(busy.h.beginRequest(ctx).reply, null);
  assert.ok(busy.h.beginRequest({ ...ctx, requester: 'bob' }).ok, 'another person is not affected');
});

test('rates: 20 requests an hour per person (answered once an hour), 60 a day per page, 3 refreshes a proposal a day, 2 jobs at a time', () => {
  const { h, now } = make();
  for (let i = 0; i < 20; i++) assert.ok(h.beginRequest(ctx).ok);
  const hour = h.beginRequest(ctx);
  assert.deepEqual({ ok: hour.ok, layer: hour.layer, reply: hour.reply }, { ok: false, layer: 'person-hour', reply: REPLIES['person-hour'] });
  assert.equal(h.beginRequest(ctx).reply, null, 'told once in the hour, then silence');
  now.t += 3_600_001;
  assert.ok(h.beginRequest(ctx).ok, 'the window passed');

  const pages = make({ caps: { personHourCalls: 1000, personDayRequests: 1000 } });
  for (let i = 0; i < 60; i++) assert.ok(pages.h.beginRequest({ ...ctx, requester: `p${i}` }).ok);
  assert.equal(pages.h.beginRequest({ ...ctx, requester: 'p99' }).layer, 'page-day');
  assert.ok(pages.h.beginRequest({ ...ctx, docId: 'd2' }).ok);

  assert.deepEqual([1, 2, 3, 4].map(() => h.allowRefresh('p1')), [true, true, true, false]);
  assert.ok(h.allowRefresh('p2'));
  assert.deepEqual([h.tryStartJob(), h.tryStartJob(), h.tryStartJob()], [true, true, false]);
  h.endJob();
  assert.ok(h.tryStartJob());
});

test('HERC_VARRO=off stops every new request at once, with no reply and no call', async () => {
  const { h, provider } = make({ env: { HERC_VARRO: 'off' } });
  const r = h.beginRequest(ctx);
  assert.deepEqual({ ok: r.ok, layer: r.layer, reply: r.reply }, { ok: false, layer: 'off', reply: null });
  assert.equal(h.allowRefresh('p'), false);
  assert.equal(provider.calls.length, 0);
  const on = make({ env: {} });
  const req = begin(on.h);
  on.h.env = { HERC_VARRO: 'OFF' }; // a request already begun cannot call once the switch is off
  assert.equal((await refusedBy(req.complete(call()))).layer, 'off');
  assert.equal(on.provider.calls.length, 0);
  assert.equal(harnessFromEnv({ store: on.store, env: { HERC_VARRO: 'off', MISTRAL_API_KEY: 'k' } }), null);
  assert.equal(harnessFromEnv({ store: on.store, env: {} }), null, 'no key, no harness');
  assert.ok(harnessFromEnv({ store: on.store, env: { MISTRAL_API_KEY: 'test-key' } }) instanceof Harness);
});

test('a timed-out call is counted at its worst case, so that the caps do not under-count what Mistral may bill', async () => {
  const { h, store } = make({ script: [{ error: 'timeout' }, { error: 'timeout' }], caps: { pageMonth: 2500 } });
  const req = begin(h);
  await assert.rejects(req.complete(call()), { kind: 'timeout' });
  assert.equal(rows(store)[0].cost_micro, 985);
  await assert.rejects(req.complete(call()), { kind: 'timeout' });
  assert.equal((await refusedBy(req.complete(call()))).layer, 'page-month', 'two timeouts used 1 970 of the 2 500; a third could cross it');
});

test('an answer that cannot be read is still counted: at the usage the provider reported, else at the worst case', async () => {
  const { h, store } = make({ script: [{ error: 'bad-output', usage: { in: 3000, out: 1000, cachedIn: 0 } }, { error: 'bad-output' }] });
  const req = begin(h);
  await assert.rejects(req.complete(call()), { kind: 'bad-output' });
  await assert.rejects(req.complete(call()), { kind: 'bad-output' });
  // (3000 x 0.1275 + 1000 x 0.51) x 1.1 = 981.75, rounded up; then the worst case when no usage came back
  assert.deepEqual(rows(store).map((r) => [r.outcome, r.tokens_out, r.cost_micro]), [['error:bad-output', 1000, 982], ['error:bad-output', 0, 985]]);
});

test('a 402 pauses Varro for the month and the operator can lift it; a 429 gets one retry after a back-off, then fails', async () => {
  const quota = make({ script: [{ error: 'quota', status: 402 }] });
  const e = await refusedBy(begin(quota.h).complete(call()));
  assert.deepEqual({ layer: e.layer, reply: e.reply }, { layer: 'paused', reply: 'Varro is unavailable for now.' });
  assert.equal(quota.h.beginRequest(ctx).layer, 'paused');
  assert.equal(quota.provider.calls.length, 1);
  quota.now.t = Date.parse('2027-02-01T00:00:01Z');
  assert.ok(quota.h.beginRequest(ctx).ok, 'the window reset');
  quota.now.t = NOW;
  quota.h.pause(); quota.h.resume();
  assert.ok(quota.h.beginRequest(ctx).ok, 'resume clears the pause');

  const rate = make({ script: [{ error: 'rate', status: 429 }, answer()] });
  assert.deepEqual((await begin(rate.h).complete(call())).json, { ok: true });
  assert.equal(rate.provider.calls.length, 2);
  assert.deepEqual(rows(rate.store).map((r) => r.outcome), ['error:rate', 'ok']);
  const twice = make({ script: [{ error: 'rate' }, { error: 'rate' }, answer()] });
  await assert.rejects(begin(twice.h).complete(call()), { kind: 'rate' });
  assert.equal(twice.provider.calls.length, 2);
});

test('a retired, preview or unpriced model is refused before the call, and the refusal is recorded', async () => {
  const { h, provider } = make();
  for (const model of ['codestral-2508', 'mistral-5-nano', 'mistral-large-latest']) {
    const e = await refusedBy(begin(h).complete(call({ model })));
    assert.equal(e.layer, 'model-refused');
    assert.equal(e.reply, 'Varro could not answer just now.');
  }
  assert.equal(provider.calls.length, 0);
  assert.equal(rows(h.store).filter((r) => r.outcome === 'refused:model-refused').length, 3);
});

test('the key never reaches the ledger, a trace or a log line, even from a provider error that echoes it', async () => {
  const KEY = 'test-key-secret-0123456789';
  const logs = [];
  const store = new SqliteStore(':memory:');
  // A broken provider whose error text echoes the key and the prompt.
  const provider = standInProvider(() => () => { throw Object.assign(new Error(`HTTP 500 for Bearer ${KEY}: be brief`), { status: 500 }); });
  const h = new Harness({ store, provider, now: () => NOW, env: { MISTRAL_API_KEY: KEY }, log: (m) => logs.push(m), sleep: async () => {} });
  await assert.rejects(begin(h).complete(call({ system: 'be brief' })));
  await assert.rejects(begin(h).complete(call({ system: 'be brief' })));
  const all = JSON.stringify([rows(store), store.db.prepare('SELECT * FROM varro_trace').all(), logs]);
  assert.doesNotMatch(all, /secret-0123/);
  assert.match(logs.join(), /unavailable/);
  assert.doesNotMatch(logs.join(), /Bearer|be brief/);
});

test('a failing comment responder posts one generic reply in the thread, never the provider text', async () => {
  const logged = [];
  const orig = console.error; console.error = (m) => logged.push(m);
  try {
    const commentResponder = async () => { throw new Error('Anthropic API 500 sk-leak-123 the prompt text'); };
    const e = new Engine({ commentResponder });
    const d = e.createDoc({ title: 'T', html: '<p>Alpha</p>', owner: 'thomas' });
    e.addMember(d.id, 'claude', 'commenter', { agent: true });
    const m = /data-b="(b\d+)"/.exec(e.doc(d.id).html)[1];
    e.addComment({ docId: d.id, user: 'thomas', body: '@claude tighten this', blockId: m });
    await e.settle();
    const replies = e.listComments(d.id)[0].replies;
    assert.deepEqual(replies.map((r) => r.body), [PUBLIC_ERROR_REPLY]);
    assert.equal(PUBLIC_ERROR_REPLY, 'Varro could not answer just now.');
  } finally { console.error = orig; }
  assert.match(logged.join(), /comment responder failed/);
});

test('admin varro-usage totals the month per page, person and workspace; varro-cap sets a workspace; varro-resume lifts a pause', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-varro-'));
  try {
    const env = { HERC_DATA: dir };
    const store = new SqliteStore(path.join(dir, 'herculaneum.db'));
    const ins = store.q('INSERT INTO varro_usage (at, doc_id, workspace_id, requester, step, model, tokens_in, tokens_out, cost_micro, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const jan = Date.parse('2027-01-10T00:00:00Z');
    ins.run(jan, 'd1', 'w1', 'ana', 'edit', SMALL, 1000, 100, 2500, 'ok');
    ins.run(jan, 'd1', 'w1', 'bob', 'edit', SMALL, 1000, 100, 1500, 'ok');
    ins.run(jan, 'd2', 'w1', 'ana', 'gate', '-', 0, 0, 0, 'refused:page-month');
    ins.run(Date.parse('2026-12-10T00:00:00Z'), 'd1', 'w1', 'ana', 'edit', SMALL, 1, 1, 9_000_000, 'ok');
    store.setSetting('varro.paused_until', String(Date.now() + 1e9));
    store.close();
    const outs = [];
    const go = async (...argv) => { outs.length = 0; await admin(argv, { env, out: (x) => outs.push(x) }); return outs[0]; };
    const r = await go('varro-usage', '--month', '2027-01');
    assert.deepEqual(r.total, { calls: 3, refused: 1, euros: 0.004 });
    assert.deepEqual(r.pages.map((p) => [p.id, p.euros, p.calls]), [['d1', 0.004, 2], ['d2', 0, 1]]);
    assert.deepEqual(r.people.map((p) => [p.id, p.euros]), [['bob', 0.0015], ['ana', 0.0025]].sort((a, b) => b[1] - a[1]));
    assert.deepEqual(r.workspaces.map((p) => [p.id, p.euros]), [['w1', 0.004]]);
    assert.equal((await go('varro-usage', '--month', '2026-12')).total.euros, 9);
    await assert.rejects(go('varro-usage', '--month', '2027-13'), /--month needs a month/);
    await go('varro-cap', 'w1', '4');
    await assert.rejects(go('varro-cap', 'nope', '4'), /workspace id that exists/);
    await go('varro-resume');
    const s = new SqliteStore(path.join(dir, 'herculaneum.db'));
    assert.equal(s.varroWorkspace('w1').caps.cap_eur, 4);
    assert.equal(s.getSetting('varro.paused_until'), '0');
    s.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('purging a document erases its traces and keeps the traces of other documents', () => {
  const store = new SqliteStore(':memory:');
  const l = new Ledger(store, { fullText: true });
  const e = new Engine({ store });
  const d = e.createDoc({ title: 'T', html: '<p>x</p>', owner: 'thomas' });
  l.trace({ at: 1, docId: d.id, step: 'edit', sent: { m: 'page text' } });
  l.trace({ at: 1, docId: 'other', step: 'edit', sent: { m: 'other text' } });
  e.purgeDoc(d.id);
  assert.deepEqual(store.db.prepare('SELECT doc_id FROM varro_trace').all().map((r) => r.doc_id), ['other']);
});

// Intent: a failed model call leaves a trace row with its reason, so a failure can be read back; the prompt text stays off outside a local server.
test('a call that times out leaves a trace row with its reason, and the prompt only on a local server', async () => {
  const local = make({ script: [{ error: 'timeout' }], fullText: true });
  await assert.rejects(begin(local.h).complete(call({ system: 'SYSTEM-TEXT' })), { kind: 'timeout' });
  const t = local.store.db.prepare('SELECT * FROM varro_trace').get();
  assert.deepEqual({ step: t.step, outcome: t.outcome, job: t.job_id }, { step: 'edit', outcome: 'error:timeout', job: ctx.jobId });
  assert.match(t.messages, /SYSTEM-TEXT/);
  const hosted = make({ script: [{ error: 'timeout' }], fullText: false });
  await assert.rejects(begin(hosted.h).complete(call({ system: 'SYSTEM-TEXT' })), { kind: 'timeout' });
  const h = hosted.store.db.prepare('SELECT * FROM varro_trace').get();
  assert.deepEqual({ outcome: h.outcome, messages: h.messages }, { outcome: 'error:timeout', messages: null });
});
