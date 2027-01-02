// Development only: copies what Varro did on a local try into a trace viewer running on this computer.
// Usage: node scripts/varro-export.js [data folder or herculaneum.db] [--viewer phoenix|langfuse] [--url <address>] [--project <name>] [--state <file>] [--dry-run]
// Without a path it reads the newest scratch folder of `npm run try`, as scripts/varro-trace.js does. The database is opened read-only.
// Each finished job (one with an `output` step) becomes one trace: a root span with the request, outcome and cost, and one span per
// varro_trace row beneath it. A job already sent is not sent again: the ids of sent jobs are kept in a file beside the database
// (`varro-export.<viewer>.<project>.json`), because Phoenix refuses a whole batch holding one span it already has.
// Phoenix (default, http://127.0.0.1:6006): JSON to /v1/projects/<project>/spans. Langfuse (http://127.0.0.1:3000): OTLP/JSON to
// /api/public/otel/v1/traces, signed in with LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY from the environment.
// Attributes are OpenInference names plus the OpenTelemetry GenAI names, so either viewer reads them. Only localhost, 127.0.0.1 and ::1
// are accepted as the address. Nothing here is loaded by the server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { newestTryFolder } from './varro-try-folder.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const DEFAULT_URL = { phoenix: 'http://127.0.0.1:6006', langfuse: 'http://127.0.0.1:3000' };

/** Returns the parsed address, or throws when it is not http(s) on localhost, 127.0.0.1 or ::1. */
export function assertLocal(address) {
  let u;
  try { u = new URL(address); } catch { throw new Error(`The viewer address ${JSON.stringify(address)} is not an address.`); }
  if (!['http:', 'https:'].includes(u.protocol) || !LOCAL_HOSTS.has(u.hostname)) throw new Error(`Refused: the viewer address must be localhost, 127.0.0.1 or ::1, not ${u.hostname || address}.`);
  return u;
}

const hex = (s, n) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);
const failed = (o) => !!o && (o.startsWith('error') || o.startsWith('refused') || o === 'could-not-answer');
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const text = (c) => (typeof c === 'string' ? c : JSON.stringify(c));

function kindOf(r) {
  if (r.usage_id) return 'LLM';
  if (r.tool) return 'TOOL';
  if (r.step === 'validate' || r.step === 'policy' || (r.step.startsWith('triage') && r.verdict)) return 'GUARDRAIL';
  return 'CHAIN';
}

function spanOf(r, job) {
  const a = { 'openinference.span.kind': kindOf(r), 'session.id': r.doc_id ?? '' };
  const meta = { job: r.job_id, item: r.item, step: r.step, prompt_version: r.prompt_version, verdict: r.verdict, outcome: r.outcome };
  if (r.prompt_version) a['llm.prompt_template.version'] = r.prompt_version;
  if (a['openinference.span.kind'] === 'LLM') {
    const cost = (r.cost_micro ?? 0) / 1e6;
    Object.assign(a, {
      'llm.provider': 'mistralai', 'llm.system': 'mistralai', 'llm.model_name': r.model, 'gen_ai.system': 'mistral_ai', 'gen_ai.request.model': r.model,
      'llm.token_count.prompt': r.tokens_in, 'llm.token_count.completion': r.tokens_out, 'llm.token_count.total': r.tokens_in + r.tokens_out,
      'gen_ai.usage.input_tokens': r.tokens_in, 'gen_ai.usage.output_tokens': r.tokens_out, 'llm.cost.total': cost, 'varro.cost_eur': cost,
    });
    // Text is present only when the server ran with HERC_VARRO_FULL_TEXT=1; without it nothing is invented or sent.
    const sent = r.messages ? json(r.messages) : null;
    if (sent) {
      const msgs = [...(sent.system ? [{ role: 'system', content: sent.system }] : []), ...(sent.messages ?? [])];
      msgs.forEach((m, i) => { a[`llm.input_messages.${i}.message.role`] = m.role; a[`llm.input_messages.${i}.message.content`] = text(m.content); });
      a['input.value'] = JSON.stringify(msgs); a['input.mime_type'] = 'application/json';
      job.request ??= [...msgs].reverse().find((m) => m.role === 'user')?.content;
    }
    const ans = r.answer ? json(r.answer) : null;
    if (ans) {
      const out = ans.message ?? JSON.stringify(ans);
      a['llm.output_messages.0.message.role'] = 'assistant'; a['llm.output_messages.0.message.content'] = out; a['output.value'] = out;
    }
  }
  if (r.tool) a['tool.name'] = r.tool;
  if (r.bytes != null) meta.bytes = r.bytes;
  if (r.verdict && a['openinference.span.kind'] !== 'LLM') a['output.value'] = r.verdict;
  a.metadata = JSON.stringify(meta);
  const end = r.at + (r.latency_ms ?? 1);
  const bad = failed(r.outcome);
  // Row ids start again at 1 in every fresh database (each `npm run try` makes one) and Phoenix refuses a span id it already holds,
  // so the span id also hashes the job id, which carries the clock when the job started (`j<ms>-<n>`, src/varro/pipeline.js).
  return { name: r.step, trace: hex(r.job_id, 32), span: hex(`row-${r.job_id}-${r.id}`, 16), parent: hex(`job-${r.job_id}`, 16), start: r.at, end, error: bad, message: bad ? (r.verdict ?? r.outcome) : '', attributes: a };
}

/** The spans of every finished job not in `sent`, one array of spans per job, root first. */
export function jobsToSend(db, sent = new Set()) {
  const rows = db.prepare('SELECT t.*, u.model, u.cost_micro FROM varro_trace t LEFT JOIN varro_usage u ON u.id = t.usage_id WHERE t.job_id IS NOT NULL ORDER BY t.id').all();
  const cost = new Map(db.prepare('SELECT job_id, COALESCE(SUM(cost_micro), 0) AS n FROM varro_usage WHERE job_id IS NOT NULL GROUP BY job_id').all().map((r) => [r.job_id, Number(r.n)]));
  const jobs = new Map();
  for (const r of rows) {
    if (sent.has(r.job_id)) continue;
    const j = jobs.get(r.job_id) ?? { id: r.job_id, doc: r.doc_id, start: r.at, end: r.at, outcome: null, request: undefined, spans: [] };
    jobs.set(r.job_id, j);
    const s = spanOf(r, j);
    j.end = Math.max(j.end, s.end);
    if (r.step === 'output') j.outcome = r.outcome;
    j.spans.push(s);
  }
  const out = [];
  for (const j of jobs.values()) {
    if (j.outcome === null) continue; // still running, or cut off: sending it now would make the next run resend its spans
    const bad = failed(j.outcome);
    const euros = (cost.get(j.id) ?? 0) / 1e6;
    const a = { 'openinference.span.kind': 'CHAIN', 'session.id': j.doc ?? '', 'output.value': j.outcome, 'varro.cost_eur': euros, 'llm.cost.total': euros,
      metadata: JSON.stringify({ job: j.id, doc: j.doc, outcome: j.outcome, cost_eur: euros }) };
    if (j.request) { a['input.value'] = text(j.request); a['input.mime_type'] = 'text/plain'; }
    const root = { name: 'varro.job', trace: hex(j.id, 32), span: hex(`job-${j.id}`, 16), parent: null, start: j.start, end: j.end, error: bad, message: bad ? j.outcome : '', attributes: a };
    out.push({ id: j.id, spans: [root, ...j.spans] });
  }
  return out;
}

const iso = (ms) => new Date(ms).toISOString();
export function phoenixBody(spans) {
  return { data: spans.map((s) => ({ name: s.name, context: { trace_id: s.trace, span_id: s.span }, parent_id: s.parent, span_kind: s.attributes['openinference.span.kind'],
    start_time: iso(s.start), end_time: iso(s.end), status_code: s.error ? 'ERROR' : 'OK', status_message: s.message, attributes: s.attributes })) };
}
export function otlpBody(spans) {
  const val = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) });
  const ns = (ms) => String(BigInt(ms) * 1_000_000n);
  return { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'varro' } }] }, scopeSpans: [{ scope: { name: 'varro-export' },
    spans: spans.map((s) => ({ traceId: s.trace, spanId: s.span, ...(s.parent ? { parentSpanId: s.parent } : {}), name: s.name, kind: 1, startTimeUnixNano: ns(s.start), endTimeUnixNano: ns(s.end),
      status: s.error ? { code: 2, message: s.message } : { code: 1 }, attributes: Object.entries(s.attributes).map(([key, v]) => ({ key, value: val(v) })) })) }] }] };
}

/** Sends each unsent finished job as one request. Returns { sent, failed } job ids; a job is marked sent only on a 2xx answer. */
export async function exportJobs({ file, viewer = 'phoenix', url = DEFAULT_URL[viewer], project = 'varro-local', statePath, dryRun = false, env = process.env, fetchImpl = fetch }) {
  if (!DEFAULT_URL[viewer]) throw new Error(`Unknown viewer ${viewer}: use phoenix or langfuse.`);
  const base = assertLocal(url);
  const state = statePath ?? path.join(path.dirname(file), `varro-export.${viewer}.${project.replace(/[^\w.-]/g, '_')}.json`);
  const sent = new Set(fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : []);
  const db = new DatabaseSync(file, { readOnly: true });
  let jobs;
  try { jobs = jobsToSend(db, sent); } finally { db.close(); }
  const headers = { 'content-type': 'application/json' };
  let target;
  if (viewer === 'phoenix') target = new URL(`/v1/projects/${encodeURIComponent(project)}/spans`, base);
  else {
    target = new URL('/api/public/otel/v1/traces', base);
    if (!dryRun) {
      if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY) throw new Error('Langfuse needs LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY in the environment.');
      headers.authorization = `Basic ${Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString('base64')}`;
      headers['x-langfuse-ingestion-version'] = '4';
    }
  }
  const result = { sent: [], failed: [], pending: jobs.map((j) => j.id) };
  if (dryRun) return result;
  for (const j of jobs) {
    const body = viewer === 'phoenix' ? phoenixBody(j.spans) : otlpBody(j.spans);
    const res = await fetchImpl(target, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' });
    if (res.ok) { sent.add(j.id); result.sent.push(j.id); fs.writeFileSync(state, JSON.stringify([...sent])); } else result.failed.push({ job: j.id, status: res.status });
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const valued = new Set(['--viewer', '--url', '--project', '--state']);
  const given = args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
  try {
    const target = given ?? newestTryFolder();
    if (!target) throw new Error('No try folder found: pass the data folder or herculaneum.db.');
    const file = fs.statSync(target).isDirectory() ? path.join(target, 'herculaneum.db') : target;
    const viewer = flag('--viewer') ?? 'phoenix';
    const r = await exportJobs({ file, viewer, url: flag('--url') ?? DEFAULT_URL[viewer], project: flag('--project') ?? 'varro-local', statePath: flag('--state'), dryRun: args.includes('--dry-run') });
    if (args.includes('--dry-run')) console.log(`${r.pending.length} finished job(s) not yet sent from ${file}.`);
    else console.log(`Sent ${r.sent.length} job(s) from ${file}${r.failed.length ? `; ${r.failed.length} refused: ${r.failed.map((f) => `${f.job} (${f.status})`).join(', ')}` : ''}.`);
    if (r.failed.length) process.exitCode = 1;
  } catch (e) { console.error(e.message); process.exit(1); }
}
