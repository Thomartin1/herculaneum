import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../src/store.js';
import { Ledger } from '../src/varro/ledger.js';
import { assertLocal, exportJobs } from '../scripts/varro-export.js';

// Intent (HERC-297 part varro-trace-export): a development-only export sends each finished Varro job to a viewer on this computer as one
// trace: a root span and one span per trace row, the text only when the rows hold it, never to another address, and never twice.
// Intent (HERC-320): traces of a second try session reach a Phoenix that already holds an earlier session's.
const T0 = Date.parse('2027-01-01T10:00:00Z');
// Job ids as src/varro/pipeline.js forms them: the clock when the job starts, then the job's number in that server's run.
const jobId = (start, n) => `j${start}-${n}`;
const JOB = jobId(T0, 1);

// One job as the pipeline writes it: a triage call, a tool read, a refused validation, a retry on the large model, then the output.
// `start` moves the whole session in time, as a later `npm run try` would.
function seed(file, { fullText, start = T0 }) {
  const store = new SqliteStore(file);
  const ledger = new Ledger(store, { fullText });
  const job = jobId(start, 1);
  const base = { docId: 'doc-1', jobId: job, item: 'thread-a' };
  const call = (at, step, model, inn, out, micro, lat, answer, outcome = 'ok') => {
    const usageId = ledger.record({ at, docId: 'doc-1', jobId: job, threadId: 'thread-a', step, model, usage: { in: inn, out }, costMicro: micro, outcome, promptVersion: 'varro-edit@1', latencyMs: lat });
    ledger.trace({ ...base, usageId, at, step, promptVersion: 'varro-edit@1', usage: { in: inn, out }, latencyMs: lat, outcome, sent: { system: 'You are Varro.', messages: [{ role: 'user', content: 'Make the tabs switch views' }] }, answer });
  };
  call(start, 'triage', 'mistral-small-4', 14200, 310, 1900, 1800, { message: 'clear request' });
  ledger.trace({ ...base, at: start + 2000, step: 'edit.tool', tool: 'get_part_lines', bytes: 5200, latencyMs: 35, outcome: 'ok' });
  ledger.trace({ ...base, at: start + 2100, step: 'validate', verdict: 'load check: ReferenceError', outcome: 'refused' });
  call(start + 2200, 'edit.escalate', 'mistral-large-4', 18900, 2400, 21000, 7900, { message: 'fixed' }, 'error:timeout');
  ledger.trace({ ...base, at: start + 10200, step: 'output', outcome: 'proposed' });
  // A second job that is still running: no output step yet.
  ledger.trace({ docId: 'doc-1', jobId: jobId(start + 20000, 2), item: 'thread-b', at: start + 20000, step: 'triage', outcome: 'ok', verdict: 'valid' });
  store.db.close();
}

function viewer(status = 202) {
  const posts = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => { posts.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.writeHead(status).end('{}'); });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ posts, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

function folder(t, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'herculaneum.db');
  seed(file, opts);
  return file;
}

test('a finished job becomes one Phoenix trace: a root span and a span per row, with kinds, tokens, euros and ERROR statuses', async (t) => {
  const file = folder(t, { fullText: true });
  const v = await viewer(); t.after(v.close);
  const r = await exportJobs({ file, url: v.url, project: 'try' });
  assert.deepEqual(r.sent, [JOB]); // the second job has no output step yet
  assert.equal(v.posts.length, 1);
  assert.equal(v.posts[0].url, '/v1/projects/try/spans');
  const spans = v.posts[0].body.data;
  assert.deepEqual(spans.map((s) => [s.name, s.span_kind, s.status_code]), [
    ['varro.job', 'CHAIN', 'OK'], ['triage', 'LLM', 'OK'], ['edit.tool', 'TOOL', 'OK'], ['validate', 'GUARDRAIL', 'ERROR'], ['edit.escalate', 'LLM', 'ERROR'], ['output', 'CHAIN', 'OK'],
  ]);
  const [root, llm, tool, , large] = spans;
  assert.equal(new Set(spans.map((s) => s.context.trace_id)).size, 1);
  assert.ok(spans.slice(1).every((s) => s.parent_id === root.context.span_id));
  assert.equal(root.parent_id, null);
  assert.equal(root.attributes['varro.cost_eur'], 0.0229); // (1 900 + 21 000) micro-euros
  assert.equal(root.attributes['input.value'], 'Make the tabs switch views');
  assert.equal(root.attributes['output.value'], 'proposed');
  assert.equal(llm.attributes['llm.model_name'], 'mistral-small-4');
  assert.equal(llm.attributes['llm.token_count.prompt'], 14200);
  assert.equal(llm.attributes['gen_ai.usage.output_tokens'], 310);
  assert.equal(llm.attributes['llm.cost.total'], 0.0019);
  assert.equal(llm.attributes['llm.input_messages.1.message.content'], 'Make the tabs switch views');
  assert.equal(llm.attributes['llm.output_messages.0.message.content'], 'clear request');
  assert.equal(tool.attributes['tool.name'], 'get_part_lines');
  assert.equal(large.status_message, 'error:timeout');
});

test('the same job goes out as OTLP/JSON to Langfuse with the keys from the environment, and nothing is sent again on a second run', async (t) => {
  const file = folder(t, { fullText: true });
  const v = await viewer(200); t.after(v.close);
  const env = { LANGFUSE_PUBLIC_KEY: 'pk-test', LANGFUSE_SECRET_KEY: 'sk-test' };
  assert.deepEqual((await exportJobs({ file, viewer: 'langfuse', url: v.url, env })).sent, [JOB]);
  assert.equal(v.posts[0].url, '/api/public/otel/v1/traces');
  assert.equal(v.posts[0].auth, `Basic ${Buffer.from('pk-test:sk-test').toString('base64')}`);
  const spans = v.posts[0].body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 6);
  assert.equal(spans[0].parentSpanId, undefined);
  assert.equal(spans[3].status.code, 2);
  assert.equal(spans[1].attributes.find((a) => a.key === 'llm.token_count.prompt').value.intValue, '14200');
  assert.deepEqual((await exportJobs({ file, viewer: 'langfuse', url: v.url, env })).sent, []);
  assert.equal(v.posts.length, 1);
});

test('a job the viewer refused is not marked sent and goes out again on the next run', async (t) => {
  const file = folder(t, { fullText: true });
  const bad = await viewer(400); t.after(bad.close);
  assert.deepEqual((await exportJobs({ file, url: bad.url })).failed, [{ job: JOB, status: 400 }]);
  const good = await viewer(); t.after(good.close);
  assert.deepEqual((await exportJobs({ file, url: good.url })).sent, [JOB]);
});

test('two try sessions, each a fresh database whose trace rows start again at 1, send no span id twice', async (t) => {
  const first = folder(t, { fullText: true });
  const second = folder(t, { fullText: true, start: T0 + 3_600_000 });
  const v = await viewer(); t.after(v.close);
  await exportJobs({ file: first, url: v.url });
  await exportJobs({ file: second, url: v.url });
  const ids = v.posts.flatMap((p) => p.body.data.map((s) => s.context.span_id));
  assert.equal(ids.length, 12); // a root and five rows in each session
  assert.equal(new Set(ids).size, 12);
});

test('rows that hold no text send no text', async (t) => {
  const file = folder(t, { fullText: false });
  const v = await viewer(); t.after(v.close);
  await exportJobs({ file, url: v.url });
  const spans = v.posts[0].body.data;
  const keys = spans.flatMap((s) => Object.keys(s.attributes));
  assert.ok(!keys.some((k) => k.startsWith('llm.input_messages') || k.startsWith('llm.output_messages') || k === 'input.mime_type'));
  assert.ok(!spans.some((s) => 'input.value' in s.attributes && s.span_kind !== 'GUARDRAIL'));
  assert.ok(!JSON.stringify(v.posts[0].body).includes('tabs'));
  assert.equal(spans[1].attributes['llm.token_count.prompt'], 14200);
});

test('any address other than localhost, 127.0.0.1 or ::1 is refused before anything is read or sent', async (t) => {
  for (const ok of ['http://localhost:6006', 'http://127.0.0.1:6006', 'http://[::1]:6006']) assert.doesNotThrow(() => assertLocal(ok));
  for (const bad of ['http://example.com', 'http://127.0.0.1.example.com', 'http://localhost.example.com:6006', 'http://10.0.0.5', 'http://0.0.0.0', 'ftp://127.0.0.1', 'not an address']) {
    assert.throws(() => assertLocal(bad), bad);
  }
  const file = folder(t, { fullText: true });
  let called = false;
  await assert.rejects(exportJobs({ file, url: 'http://viewer.example.com', fetchImpl: async () => { called = true; return { ok: true }; } }), /localhost/);
  assert.equal(called, false);
});
