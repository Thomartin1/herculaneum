import test from 'node:test';
import assert from 'node:assert/strict';
import { mistralProvider, MISTRAL_EU_URL } from '../src/varro/mistral.js';
import { anthropicProvider } from '../src/varro/anthropic.js';
import { standInProvider } from '../src/varro/standin.js';
import fs from 'node:fs';
import { ProviderError } from '../src/varro/provider.js';
import { claudeCommentResponder, claudeRegenerator } from '../src/claude.js';

// No test here reaches the network: every provider gets a recording fetch. KEY is made up.
const KEY = 'test-key-aaaaaaaaaaaaaaaa';
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const recorder = (answer) => { const seen = []; const fetchImpl = async (url, init) => { seen.push({ url, init, body: JSON.parse(init.body) }); return typeof answer === 'function' ? answer(seen.length) : answer; }; return { seen, fetchImpl }; };
const REQ = {
  model: 'mistral-small-2603', system: 'You edit pages.', maxTokens: 500, timeoutMs: 5000, cacheKey: 'doc-7', reasoning: 'none',
  messages: [{ role: 'user', content: 'Fix the typo.' }],
  tools: [{ name: 'get_blocks', description: 'Read blocks', parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } }],
  schema: { name: 'triage', schema: { type: 'object', properties: { clear: { type: 'boolean' } }, required: ['clear'] } },
};

test('Mistral: one POST to the EU chat-completions address, key only in the header, schema, tools and cache key on the body', async () => {
  const { seen, fetchImpl } = recorder(reply({ id: 'cmpl-1', model: 'mistral-small-2603', choices: [{ message: { content: '{"clear":true}' } }], usage: { prompt_tokens: 120, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 64 } } }));
  const out = await mistralProvider({ apiKey: KEY, fetchImpl }).complete(REQ);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.eu.mistral.ai/v1/chat/completions');
  assert.equal(MISTRAL_EU_URL, seen[0].url);
  assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!JSON.stringify(seen[0].body).includes(KEY), 'the key is in the header only, never in what a model reads');
  const b = seen[0].body;
  assert.deepEqual(b.messages, [{ role: 'system', content: 'You edit pages.' }, { role: 'user', content: 'Fix the typo.' }]);
  assert.deepEqual(b.response_format, { type: 'json_schema', json_schema: { name: 'triage', schema: REQ.schema.schema, strict: true } });
  assert.equal(b.tools[0].type, 'function');
  assert.equal(b.tools[0].function.name, 'get_blocks');
  assert.equal(b.prompt_cache_key, 'doc-7');
  assert.equal(b.max_tokens, 500);
  assert.deepEqual(out.json, { clear: true });
  assert.deepEqual(out.usage, { in: 120, out: 8, cachedIn: 64 });
  assert.equal(out.requestId, 'cmpl-1');
});

test('Mistral: tool calls come back parsed, and a tool result goes back as a tool message', async () => {
  const call = { id: 'c1', function: { name: 'get_blocks', arguments: '{"ids":["b1","b2"]}' } };
  const { seen, fetchImpl } = recorder(() => reply({ choices: [{ message: { content: '', tool_calls: [call] } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }));
  const p = mistralProvider({ apiKey: KEY, fetchImpl });
  const first = await p.complete(REQ);
  assert.deepEqual(first.toolCalls, [{ id: 'c1', name: 'get_blocks', args: { ids: ['b1', 'b2'] } }]);
  assert.equal(first.json, null, 'a tool-call turn has no JSON answer to parse');
  await p.complete({ ...REQ, messages: [...REQ.messages, { role: 'assistant', content: '', toolCalls: first.toolCalls }, { role: 'tool', toolCallId: 'c1', name: 'get_blocks', content: '[{"id":"b1"}]' }] });
  const sent = seen[1].body.messages;
  assert.deepEqual(sent[2].tool_calls, [{ id: 'c1', type: 'function', function: { name: 'get_blocks', arguments: '{"ids":["b1","b2"]}' } }]);
  assert.deepEqual(sent[3], { role: 'tool', tool_call_id: 'c1', name: 'get_blocks', content: '[{"id":"b1"}]' });
});

test('Mistral: failures become typed errors that hold no key, no prompt and no provider text', async () => {
  const kinds = { 402: 'quota', 429: 'rate', 500: 'unavailable', 503: 'unavailable', 400: 'bad-request' };
  for (const [status, kind] of Object.entries(kinds)) {
    const { fetchImpl } = recorder(reply({ message: `leaked ${KEY} and the prompt Fix the typo.` }, Number(status)));
    await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl }).complete(REQ), (e) => {
      assert.ok(e instanceof ProviderError);
      assert.equal(e.kind, kind);
      assert.equal(e.status, Number(status));
      assert.doesNotMatch(`${e.message} ${e.stack}`, /leaked|aaaa|typo/);
      return true;
    });
  }
  const keepAlive = setInterval(() => {}, 1000); // AbortSignal.timeout does not hold the event loop open; a running server does
  const slow = async (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl: slow }).complete({ ...REQ, timeoutMs: 20 }), { kind: 'timeout' }).finally(() => clearInterval(keepAlive));
  const text = recorder(reply({ choices: [{ message: { content: 'not json at all' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl: text.fetchImpl }).complete(REQ), { kind: 'bad-output' });
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl: recorder(reply({ choices: [] })).fetchImpl }).complete(REQ), { kind: 'bad-output' });
});

test('Mistral: an answer cut off at maxTokens fails as bad-output but carries the usage it was billed for', async () => {
  const cut = recorder(reply({ choices: [{ message: { content: '{"clear":tr' } }], usage: { prompt_tokens: 500, completion_tokens: 400 } }));
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl: cut.fetchImpl }).complete(REQ), (e) => e.kind === 'bad-output' && e.usage.in === 500 && e.usage.out === 400);
});

test('Mistral: the key comes from the environment only, and without it the provider cannot be made', () => {
  const saved = process.env.MISTRAL_API_KEY;
  try {
    process.env.MISTRAL_API_KEY = KEY;
    assert.throws(() => mistralProvider(), { kind: 'not-configured' }, 'the adapter never reads the environment itself');
  } finally { if (saved === undefined) delete process.env.MISTRAL_API_KEY; else process.env.MISTRAL_API_KEY = saved; }
});

test('a request that cannot be priced is refused before any call: maxTokens and timeoutMs are required', async () => {
  const { seen, fetchImpl } = recorder(reply({}));
  const p = mistralProvider({ apiKey: KEY, fetchImpl });
  await assert.rejects(p.complete({ ...REQ, maxTokens: undefined }), { kind: 'bad-request' });
  await assert.rejects(p.complete({ ...REQ, timeoutMs: 0 }), { kind: 'bad-request' });
  await assert.rejects(p.complete({ ...REQ, messages: [{ role: 'system', content: 'x' }] }), { kind: 'bad-request' });
  assert.equal(seen.length, 0);
});

// Intent: today's Anthropic calls, behind the interface, behaviour unchanged.
test('Anthropic hooks send the request they always did and read the answer from its first { to its last }', async () => {
  const text = 'Sure! {"reply":"done","ops":[]} Hope that helps.';
  const { seen, fetchImpl } = recorder(reply({ content: [{ type: 'text', text }], usage: { input_tokens: 5, output_tokens: 2 } }));
  const out = await claudeCommentResponder({ apiKey: 'sk-test', model: 'claude-sonnet-5-5', fetchImpl })({ doc: { title: 'T' }, thread: [], comment: { body: 'hi' }, anchor: null, block: null, openProposal: null, openRevisions: [] });
  assert.deepEqual(out, { reply: 'done', ops: [] });
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual(seen[0].init.headers, { 'content-type': 'application/json', 'x-api-key': 'sk-test', 'anthropic-version': '2023-06-01' });
  assert.deepEqual(Object.keys(seen[0].body), ['model', 'max_tokens', 'system', 'messages']);
  assert.equal(seen[0].body.model, 'claude-sonnet-5-5');
  assert.equal(seen[0].body.max_tokens, 3000);
  assert.match(seen[0].body.system, /^You are a collaborator on an HTML document/);
  assert.deepEqual(seen[0].body.messages, [{ role: 'user', content: JSON.stringify({ document_title: 'T', thread: [], new_comment: { body: 'hi' }, anchor: null, anchored_block: null, your_open_proposal: null, your_open_revisions: [] }) }]);
  const regen = recorder(reply({ content: [{ type: 'text', text: '{"obsolete":"gone"}' }] }));
  assert.deepEqual(await claudeRegenerator({ apiKey: 'sk-test', fetchImpl: regen.fetchImpl })({ proposal: { intent: 'i', ops: [] }, conflict: {}, blocks: [], staleItems: [] }), { obsolete: 'gone' });
});

test('Anthropic hooks still reject on an HTTP error and on an answer that is not JSON', async () => {
  const hook = (fetchImpl) => claudeCommentResponder({ apiKey: 'sk-test', fetchImpl })({ doc: { title: 'T' }, thread: [], comment: {} });
  await assert.rejects(hook(recorder(reply({}, 529)).fetchImpl), /Anthropic API 529/);
  await assert.rejects(hook(recorder(reply({ content: [{ type: 'text', text: 'no json here' }] })).fetchImpl), { kind: 'bad-output' });
  assert.throws(() => claudeCommentResponder({ apiKey: '' }), /ANTHROPIC_API_KEY is not set/);
});

test('Anthropic adapter: tool calls and results are translated in both directions', async () => {
  const { seen, fetchImpl } = recorder(reply({ content: [{ type: 'tool_use', id: 't1', name: 'get_blocks', input: { ids: ['b1'] } }], usage: { input_tokens: 9, output_tokens: 4, cache_read_input_tokens: 3 } }));
  const out = await anthropicProvider({ apiKey: 'sk-test', fetchImpl }).complete({ ...REQ, schema: undefined, messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', toolCalls: [{ id: 'p', name: 'get_blocks', args: {} }] }, { role: 'tool', toolCallId: 'p', name: 'get_blocks', content: '[]' }] });
  assert.deepEqual(out.toolCalls, [{ id: 't1', name: 'get_blocks', args: { ids: ['b1'] } }]);
  assert.deepEqual(out.usage, { in: 9, out: 4, cachedIn: 3 });
  assert.equal(seen[0].body.tools[0].input_schema.type, 'object');
  assert.deepEqual(seen[0].body.messages[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'p', content: '[]' }] });
});

test('the stand-in provider replays its script, records each request, and fails when the script runs out', async () => {
  const p = standInProvider([{ json: { clear: true } }, { error: 'rate', status: 429 }]);
  const a = await p.complete(REQ);
  assert.deepEqual(a.json, { clear: true });
  await assert.rejects(p.complete(REQ), { kind: 'rate' });
  await assert.rejects(p.complete(REQ), /no scripted answer for call 3/);
  assert.equal(p.calls.length, 3);
  assert.equal(p.calls[0].system, 'You edit pages.');
});

// Intent: the fixture is a real Mistral answer to an edit covering three comments, with its object inside ``` fences, twice; the first object is the one read.
test('Mistral: an edit answer wrapped in fences and repeated is read from its first object, and a text with no object is still refused', async () => {
  const text = fs.readFileSync(new URL('./fixtures/varro-mistral-edit-fenced-twice.txt', import.meta.url), 'utf8');
  const { fetchImpl } = recorder(reply({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 7440, completion_tokens: 1527 } }));
  const out = await mistralProvider({ apiKey: KEY, fetchImpl }).complete({ ...REQ, tools: undefined, schema: { name: 'edit', schema: { type: 'object' }, strict: false } });
  assert.equal(out.json.type, 'propose');
  assert.deepEqual(out.json.revisions.map((r) => r.items[0].thread), ['c1', 'c2', 'c3']);
  assert.ok(out.json.revisions[2].items[0].ops[0].find.startsWith('<strong>Edit or propose.</strong>'), 'the first object, not the repeat, is read');
  const none = recorder(reply({ choices: [{ message: { content: 'I cannot do that.' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl: none.fetchImpl }).complete({ ...REQ, tools: undefined }), { kind: 'bad-output' });
});

// Intent: an answer cut at the token cap is billed and refused as bad-output; the first-object reading must not invent an object from half of one.
test('Mistral: an edit answer cut off inside its object at the token cap is refused with its usage kept', async () => {
  const text = fs.readFileSync(new URL('./fixtures/varro-mistral-edit-fenced-twice.txt', import.meta.url), 'utf8');
  const cut = text.slice(0, text.indexOf('"revisions"') + 40);
  const { fetchImpl } = recorder(reply({ choices: [{ message: { content: cut }, finish_reason: 'length' }], usage: { prompt_tokens: 7440, completion_tokens: 4000 } }));
  await assert.rejects(mistralProvider({ apiKey: KEY, fetchImpl }).complete({ ...REQ, tools: undefined, maxTokens: 4000 }), (e) => e.kind === 'bad-output' && e.usage?.out === 4000);
});
