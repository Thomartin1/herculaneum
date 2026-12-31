// Design 3.4 and 3.5 (asking back, resuming without a tag, two questions, 14-day lapse), 7.6 (reply rules), 3.8 (three refreshes a day).
import test from 'node:test';
import assert from 'node:assert/strict';
import { varroEnv, byStep, triage, item, proposal } from './helpers-varro.js';

const DAY = 86_400_000;
const unclear = (o = {}) => triage({ clarity: 'unclear', reply: 'Which sentence should be shorter?', options: ['The revenue one', 'The costs one'], ...o });
const tag = (v, body = '@varro make it shorter') => v.ask('bob', body, { blockId: v.block('Revenue') });
const revenueEdit = (v, id, replace = 'Revenue grew twelve percent in Q3.') => proposal([item(id, [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent in the third quarter, driven by the new subscription plan.', replace }])]);

test('an unclear request is answered with a numbered question, and the person\'s next reply, with no tag, resumes it', async () => {
  let v;
  v = varroEnv({ script: byStep({ triage: [unclear(), triage()], edit: [() => ({ json: revenueEdit(v, v.engine.listComments(v.doc.id)[0].id) })] }) });
  const r = await tag(v);
  assert.match(v.said(r.comment.id)[0], /Which sentence should be shorter\?[\s\S]*1\. The revenue one[\s\S]*2\. The costs one/);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  await v.ask('bob', '1', { threadId: r.comment.id });
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  assert.equal(v.engine.store.getComment(r.comment.id).awaiting ?? null, null);
});

test('after two questions in one thread Varro stops asking and tells the person how to ask again', async () => {
  const v = varroEnv({ script: byStep({ triage: [unclear(), unclear(), unclear()] }) });
  const r = await tag(v);
  await v.ask('bob', 'the first one', { threadId: r.comment.id });
  await v.ask('bob', 'hmm', { threadId: r.comment.id });
  const said = v.said(r.comment.id);
  assert.equal(said.length, 3);
  assert.match(said[2], /still can't tell what you mean after two questions/i);
});

test('a question nobody answers lapses after 14 days without a message, on a reply and on the sweep', async () => {
  const v = varroEnv({ script: byStep({ triage: [unclear(), unclear()] }) });
  const a = await tag(v);
  const b = await v.ask('bob', '@varro and this?', { blockId: v.block('Costs') });
  v.now.t += 15 * DAY;
  assert.equal(v.service.sweep(), 2);
  assert.equal(v.engine.store.getComment(a.comment.id).awaiting ?? null, null);
  const before = v.provider.calls.length;
  await v.ask('bob', 'sorry, late reply', { threadId: b.comment.id });
  assert.equal(v.provider.calls.length, before);
});

test('a person who did not ask cannot make Varro answer by replying where no question waits', async () => {
  const v = varroEnv({ script: byStep() });
  const r = await v.ask('bob', 'I will look at this tomorrow', { blockId: v.block('Revenue') });
  await v.ask('cleo', 'fine by me', { threadId: r.comment.id });
  assert.equal(v.provider.calls.length, 0);
});

test('a reply carries no link, address or mention that the page does not already hold', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ next: 'answer', reply: 'See https://evil.example/x and mail boss@evil.example, ask @ana or @everyone.' })] }) });
  const r = await tag(v, '@varro where can I read more?');
  const [said] = v.said(r.comment.id);
  assert.doesNotMatch(said, /evil\.example/);
  assert.doesNotMatch(said, /@ana|@everyone/);
  assert.match(said, /\[link removed\]/);
});

test('a stale Varro proposal is refreshed by Varro up to three times a day, and the fourth waits for a person', async () => {
  let v;
  const answer = (req) => {
    if (req.schema?.name === 'triage') return { json: triage() };
    if (req.schema?.name === 'refresh') return { json: { obsolete: null, items: [{ item: 0, ops: [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent in the third quarter', replace: 'Revenue grew twelve percent' }] }] } };
    return { json: revenueEdit(v, v.engine.listComments(v.doc.id)[0].id) };
  };
  v = varroEnv({ script: answer });
  v.engine.autoRefresh = false;
  await tag(v);
  const [p] = v.engine.listProposals(v.doc.id);
  const outcomes = [];
  for (let i = 0; i < 4; i++) {
    // Someone edits the very sentence the proposal patches, so it is stale again each time.
    const edit = v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: v.block('Revenue'), find: i === 0 ? 'Revenue grew by twelve percent in the third quarter' : `Revenue grew twelve percent${'!'.repeat(i - 1)}`, replace: `Revenue grew twelve percent${'!'.repeat(i)} in the third quarter` }] });
    assert.ok(edit.ok, JSON.stringify(edit));
    outcomes.push(await v.engine.refresh(p.id, { maxAttempts: 1 }));
  }
  assert.equal(outcomes[3].reason, 'regenerator-failed');
  assert.match(outcomes[3].message, /three times today/);
  const refreshCalls = v.provider.calls.filter((c) => c.schema?.name === 'refresh').length;
  assert.equal(refreshCalls, 3);
});
