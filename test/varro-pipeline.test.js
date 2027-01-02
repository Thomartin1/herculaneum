// Design 4.2 (bounded pipeline), 4.4.1 (one job per document), 7 (validator, repair once, escalate), 3.1 (Varro only proposes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_BUDGET_SPENT } from '../src/varro/prompts.js';
import { opProblem } from '../src/varro/validator.js';
import { varroEnv, byStep, triage, item, proposal, reply } from './helpers-varro.js';

const patch = (v, find, replace) => ({ op: 'patch', block: v.block('Revenue'), find, replace });
const tag = (v, body = '@varro make the first summary sentence shorter', who = 'bob') => v.ask(who, body, { blockId: v.block('Revenue') });
const simplify = (v, id) => proposal([item(id, [patch(v, 'Revenue grew by twelve percent in the third quarter, driven by the new subscription plan.', 'Revenue grew twelve percent in Q3.')])]);

test('a clear request becomes a proposal for review: nothing on the page changes, even where the page auto-accepts this kind', async () => {
  const v = varroEnv({ script: byStep({ edit: [() => ({ json: { ...simplify(v, v.engine.listComments(v.doc.id)[0].id), revisions: [{ ...simplify(v, v.engine.listComments(v.doc.id)[0].id).revisions[0], kind: 'typo' }] } })] }) });
  v.engine.setPolicy(v.doc.id, { autoAcceptKinds: ['typo'] }, 'ana');
  const before = v.engine.doc(v.doc.id).html;
  const r = await tag(v);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.equal(p.author, 'varro');
  assert.equal(p.requester, 'bob');
  assert.equal(p.kind, 'typo');
  assert.equal(p.status, 'open');
  assert.equal(v.engine.doc(v.doc.id).html, before);
  assert.match(v.said(r.comment.id)[0], /Proposed as p1, for review\. Nothing has changed on the page yet\./);
  assert.deepEqual(v.store.varroItems(p.id).map((x) => x.requester), ['bob']);
});

test('a question about the page is answered in the thread with no proposal', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ next: 'answer', reply: 'It says revenue grew twelve percent.' })] }) });
  const r = await tag(v, '@varro what does the summary say about revenue?');
  assert.deepEqual(v.said(r.comment.id), ['It says revenue grew twelve percent.']);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.equal(v.provider.calls.length, 1);
});

test('a request that needs facts outside the page asks and makes no editor call', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ source: 'outside', reply: 'Which figures should I use?', options: ['The audited ones', 'The draft ones'] })] }) });
  const r = await tag(v, '@varro add the Q3 numbers from the finance system');
  assert.match(v.said(r.comment.id)[0], /Which figures should I use\?[\s\S]*1\. The audited ones[\s\S]*2\. The draft ones/);
  assert.equal(v.provider.calls.length, 1);
  assert.ok(v.engine.store.getComment(r.comment.id).awaiting);
});

test('an answer that is not valid is sent back once, then the editor is escalated, then Varro gives up in plain words', async () => {
  const bad = { type: 'propose', reply: 'x', options: [], revisions: [{ unit: 'u', intent: 'i', kind: null, items: [] }] };
  const v = varroEnv({ script: byStep({ edit: [bad, bad, bad] }) });
  const r = await tag(v);
  const edits = v.provider.calls.filter((c) => c.schema?.name !== 'triage');
  assert.equal(edits.length, 3);
  assert.equal(edits[2].model !== edits[0].model || edits[2].reasoning !== edits[0].reasoning, true);
  assert.match(v.said(r.comment.id)[0], /^I couldn't turn that into a valid edit\./);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
});

test('the second attempt can repair the first, and the repair message names what was wrong', async () => {
  let v;
  v = varroEnv({ script: byStep({ edit: [{ type: 'propose', reply: 'x', options: [], revisions: [{ unit: 'u', intent: 'i', kind: null, items: [] }] }, () => ({ json: simplify(v, v.engine.listComments(v.doc.id)[0].id) })] }) });
  await tag(v);
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  const second = v.provider.calls.filter((c) => c.schema?.name !== 'triage')[1];
  assert.match(second.messages.at(-1).content, /valid|schema|item|revision/i);
});

test('a whole-page rewrite, an invented block id and a script that does not parse are refused before the engine sees them', async () => {
  assert.match(opProblem({ op: 'rewrite', html: '<p>x</p>' }, 1), /whole-page rewrite is not allowed/);
  assert.match(opProblem({ op: 'patch', block: 'b1', find: 'a', replace: 'b', expect: 'x' }, 1), /fields not allowed: expect/);
  const cases = [
    [{ op: 'rewrite', html: '<p>all new</p>' }],
    [{ op: 'replace', block: 'b999', html: '<p>x</p>' }],
    [{ op: 'insert', after: 'b1', html: '<script>function (</script>' }],
  ];
  for (const ops of cases) {
    let w;
    const bad = () => ({ json: proposal([item(w.engine.listComments(w.doc.id)[0].id, ops)]) });
    w = varroEnv({ script: byStep({ edit: [bad, bad, bad] }) });
    const t = await tag(w);
    assert.equal(w.engine.listProposals(w.doc.id).length, 0, JSON.stringify(ops));
    assert.match(w.said(t.comment.id)[0], /couldn't turn that into a valid edit/);
  }
});

test('the editor reads at most eight times: the ninth tool call gets a refusal, not data', async () => {
  const call = (i) => ({ toolCalls: [{ id: `t${i}`, name: 'get_outline', args: { depth: 1 } }], message: '' });
  const v = varroEnv({ script: byStep({ edit: [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => call(i)), () => ({ json: reply('answer', 'Done.') })] }) });
  const r = await tag(v);
  const last = v.provider.calls.at(-1);
  const results = last.messages.filter((m) => m.role === 'tool');
  assert.equal(results.length, 9);
  assert.ok(results.slice(0, 8).every((m) => m.content.startsWith('<result tool="get_outline">')));
  assert.equal(results[8].content, TOOL_BUDGET_SPENT);
  assert.match(TOOL_BUDGET_SPENT, /no tool calls left/);
  assert.deepEqual(v.said(r.comment.id), ['Done.']);
});

test('a job whose requester can no longer comment ends in silence with no model call', async () => {
  const v = varroEnv({ script: byStep() });
  const r = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: 'A note for later', blockId: v.block('Revenue') });
  const out = await v.service.pipeline.run({ docId: v.doc.id, items: [{ commentId: r.comment.id, threadId: r.comment.id, requester: 'vic' }] });
  assert.equal(out.results.get(r.comment.id), 'off');
  assert.equal(v.provider.calls.length, 0);
});

test('Varro turned off while a job runs ends the job without a proposal or a word', async () => {
  let v;
  v = varroEnv({ script: byStep({ edit: [() => { v.store.setVarroWorkspace(v.doc.workspaceId, { enabled: false }); return { json: simplify(v, v.engine.listComments(v.doc.id)[0].id) }; }] }) });
  const r = await tag(v);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.deepEqual(v.said(r.comment.id), []);
});

test('a request that arrives while a job runs waits for the next job: one job per document at a time', async () => {
  let v, release, started;
  const gate = new Promise((res) => { release = res; });
  const hold = new Promise((res) => { started = res; });
  v = varroEnv({ script: (req) => (req.schema?.name === 'triage' ? { json: triage({ next: 'answer', reply: 'ok' }) } : undefined) });
  const inner = v.provider.complete.bind(v.provider);
  let running = 0, peak = 0;
  v.provider.complete = async (req) => { running++; peak = Math.max(peak, running); started(); await gate; try { return await inner(req); } finally { running--; } };
  const a = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: '@varro first question?', blockId: v.block('Revenue') });
  assert.equal(v.service.start(v.doc.id, 'bob').started, 1);
  await hold;
  const b = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: '@varro second question?', blockId: v.block('Costs') });
  assert.equal(v.service.start(v.doc.id, 'bob').ok, false, 'a press during a job starts no second job');
  release();
  await v.engine.settle();
  await v.service.idle();
  assert.deepEqual(v.said(a.comment.id), ['ok']);
  assert.deepEqual(v.said(b.comment.id), [], 'the request that arrived during the job waits for the next press');
  assert.deepEqual(v.service.state(v.doc.id, 'bob').waiting, [b.comment.id]);
  await v.press('bob');
  assert.equal(peak, 1);
  assert.deepEqual(v.said(b.comment.id), ['ok']);
});

test('two people asking at once get one editor call paid by both, and one proposal for the revision', async () => {
  let v;
  v = varroEnv({ script: byStep({ triage: [triage(), triage()], edit: [() => {
    const ts = v.engine.listComments(v.doc.id).map((t) => t.id);
    return { json: proposal([item(ts[0], [patch(v, 'Revenue grew by twelve percent', 'Revenue rose twelve percent')]), item(ts[1], [{ op: 'patch', block: v.block('Costs'), find: 'Costs stayed flat', replace: 'Costs held flat' }], { title: 'Costs' })]) };
  }] }) });
  const a = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: '@varro tighten the revenue sentence', blockId: v.block('Revenue') });
  const b = v.engine.addComment({ docId: v.doc.id, user: 'cleo', body: '@varro tighten the costs sentence', blockId: v.block('Costs') });
  await v.press('bob'); await v.service.idle();
  const calls = v.provider.calls.filter((c) => c.schema?.name !== 'triage').length;
  assert.equal(calls, 1);
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  assert.equal(v.store.varroItems(v.engine.listProposals(v.doc.id)[0].id).length, 2);
  const payers = new Set(v.usage().filter((u) => u.step === 'edit').map((u) => u.requester));
  assert.deepEqual([...payers].sort(), ['bob', 'cleo']);
  assert.ok(a.ok && b.ok);
});

test('a reply to a model that is down is a short public sentence with no provider text', async () => {
  const v = varroEnv({ script: byStep({ triage: [{ error: 'unavailable', status: 503 }] }) });
  const r = await tag(v);
  const said = v.said(r.comment.id);
  assert.equal(said.length, 1);
  assert.doesNotMatch(said[0], /503|unavailable/i);
});

test('a 300-line script part is read whole in one call', async () => {
  const code = Array.from({ length: 300 }, (_, i) => `  const step${i} = ${i};`).join('\n');
  let v;
  const read = () => ({ toolCalls: [{ id: 't1', name: 'get_part_lines', args: { id: /<script[^>]*data-b="(b\d+)"/.exec(v.engine.doc(v.doc.id).html)[1], from: 1, to: 500 } }], message: '' });
  v = varroEnv({ html: `<h1>Quarterly report</h1><p>Revenue grew by twelve percent.</p><script>\n${code}\n</script>`, script: byStep({ edit: [read, () => ({ json: reply('answer', 'Done.') })] }) });
  await v.ask('bob', '@varro what does the script do?', { blockId: v.block('Revenue') });
  const result = v.provider.calls.at(-1).messages.find((m) => m.role === 'tool').content;
  assert.match(result, /\n300: /);
});
