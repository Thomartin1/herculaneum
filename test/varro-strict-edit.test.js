// Intent: Mistral repeated its edit JSON until the token cap, so the edit call asks for a strict schema, stops at 4,000 tokens, and a cut answer ends as a plain decline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WIRE_EDITOR, jsonSchemaOf, fromWire } from '../src/varro/schemas.js';
import { LIMITS } from '../src/varro/pipeline.js';
import { varroEnv, byStep, triage, item, proposal } from './helpers-varro.js';

// What a strict JSON schema requires (Mistral and OpenAI alike): every object lists all its keys as required and takes no others.
function strictProblems(node, path = '$') {
  if (!node || typeof node !== 'object') return [];
  const found = [];
  if (node.type === 'object' || node.properties) {
    if (node.additionalProperties !== false) found.push(`${path}: additionalProperties is not false`);
    const keys = Object.keys(node.properties ?? {});
    if (JSON.stringify([...(node.required ?? [])].sort()) !== JSON.stringify(keys.sort())) found.push(`${path}: required is not every key`);
  }
  for (const [k, v] of Object.entries(node)) found.push(...(Array.isArray(v) ? v.flatMap((x, i) => strictProblems(x, `${path}.${k}[${i}]`)) : strictProblems(v, `${path}.${k}`)));
  return found;
}

const wireOp = (o) => ({ block: null, after: null, appendTo: null, prependTo: null, html: null, find: null, replace: null, set: null, remove: null, absorb: null, scope: null, ...o });

test('the edit schema sent to the model is strict: every object names all its keys and takes no others', () => {
  const s = jsonSchemaOf('edit', WIRE_EDITOR);
  assert.equal(s.strict, true);
  assert.deepEqual(strictProblems(s.schema), []);
});

test('the strict checker finds a free-form op object, which is what the old edit schema held', () => {
  assert.ok(strictProblems({ type: 'object', properties: { ops: { type: 'array', items: { type: 'object', additionalProperties: {} } } }, required: ['ops'], additionalProperties: false }).length > 0);
});

test('an answer in the strict form becomes the ops the engine reads: nulls dropped, attribute pairs folded into an object', () => {
  const wire = { type: 'propose', reply: 'x', options: [], revisions: [{ unit: 'u', intent: 'i', kind: null, items: [{ thread: 'c1', title: 't', summary: 's', sources: [], ops: [
    wireOp({ op: 'patch', block: 'b3', find: 'twelve percent', replace: '12%' }),
    wireOp({ op: 'attr', block: 'b3', set: [{ name: 'class', value: 'wide' }], remove: ['title'] }),
    wireOp({ op: 'transform', find: 'a', replace: 'b', scope: { within: 'b2', blocks: null } }),
  ] }] }] };
  assert.deepEqual(fromWire(wire).revisions[0].items[0].ops, [
    { op: 'patch', block: 'b3', find: 'twelve percent', replace: '12%' },
    { op: 'attr', block: 'b3', set: { class: 'wide' }, remove: ['title'] },
    { op: 'transform', find: 'a', replace: 'b', scope: { within: 'b2' } },
  ]);
});

test('a plain answer with no revisions passes through unchanged', () => {
  const a = { type: 'answer', reply: 'It says revenue grew.', options: [], revisions: [] };
  assert.deepEqual(fromWire(a), a);
});

test('the edit call asks for the strict schema and at most 4,000 tokens, and a strict-form answer reaches a proposal', async () => {
  const v = varroEnv({ script: byStep({ edit: [(req) => ({ json: { type: 'propose', reply: 'Shorter.', options: [], revisions: [{ unit: 'the summary', intent: 'shorter', kind: null, items: [{ ...item(v.engine.listComments(v.doc.id)[0].id, []), ops: [wireOp({ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent in the third quarter, driven by the new subscription plan.', replace: 'Revenue grew twelve percent in Q3.' })] }] }] } })] }) });
  await v.ask('bob', '@varro make the first summary sentence shorter', { blockId: v.block('Revenue') });
  const editCall = v.provider.calls.find((c) => c.schema.name === 'edit');
  assert.equal(editCall.schema.strict, true);
  assert.deepEqual(strictProblems(editCall.schema.schema), []);
  assert.equal(editCall.maxTokens, 4000);
  assert.equal(LIMITS.editTokens, 4000);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.deepEqual(p.ops.map((o) => Object.keys(o).sort()), [['block', 'find', 'op', 'replace']]);
});

test('an edit answer cut at the token cap fails to parse on every attempt and ends as a plain decline with no proposal', async () => {
  const cut = { error: 'bad-output' };
  const v = varroEnv({ script: byStep({ edit: [cut, cut, cut] }) });
  const r = await v.ask('bob', '@varro make the first summary sentence shorter', { blockId: v.block('Revenue') });
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.equal(v.provider.calls.filter((c) => c.schema.name === 'edit').length, 3);
  assert.equal(v.said(r.comment.id).length, 1);
  assert.match(v.said(r.comment.id)[0], /I couldn't turn that into a valid edit/);
});
