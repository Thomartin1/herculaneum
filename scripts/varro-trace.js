// Reads back what Varro did on a local try: every step of each job with its time, model, tokens, verdict and outcome, in order.
// Usage: node scripts/varro-trace.js [data folder or herculaneum.db] [--full] [--job <id>]
// Without a path it reads the newest scratch folder of `npm run try`. --full adds the prompt sent and the answer (kept only when
// the server ran with HERC_VARRO_FULL_TEXT=1, which `npm run try` sets). The file is opened read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const full = args.includes('--full');
const jobArg = args.includes('--job') ? args[args.indexOf('--job') + 1] : null;
const given = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--job');

function newestTryFolder() {
  const tmp = fs.realpathSync(os.tmpdir());
  const dirs = fs.readdirSync(tmp).filter((n) => n.startsWith('herc-try-')).map((n) => path.join(tmp, n)).filter((d) => fs.existsSync(path.join(d, 'herculaneum.db')));
  return dirs.sort((a, b) => fs.statSync(path.join(b, 'herculaneum.db')).mtimeMs - fs.statSync(path.join(a, 'herculaneum.db')).mtimeMs)[0];
}
const target = given ?? newestTryFolder();
if (!target) { console.error('No try folder found: pass the data folder or herculaneum.db.'); process.exit(1); }
const file = fs.statSync(target).isDirectory() ? path.join(target, 'herculaneum.db') : target;
const db = new DatabaseSync(file, { readOnly: true });
const rows = db.prepare(`SELECT t.*, u.model, u.cost_micro, u.request_id FROM varro_trace t LEFT JOIN varro_usage u ON u.id = t.usage_id ${jobArg ? 'WHERE t.job_id = ?' : ''} ORDER BY t.id`).all(...(jobArg ? [jobArg] : []));
const clip = (s, n = 3000) => (s && s.length > n ? `${s.slice(0, n)} …(${s.length - n} more characters)` : s);
const at = (ms) => new Date(ms).toISOString().slice(11, 23);

let job = null, last = 0;
console.log(`Varro trace from ${file} (times are UTC)`);
for (const r of rows) {
  if (r.job_id !== job) { job = r.job_id; last = r.at; console.log(`\nJob ${job}  page ${r.doc_id}`); }
  const wait = r.at - last; last = r.at;
  const bad = r.outcome && r.outcome !== 'ok' ? '  <-- ' + r.outcome : '';
  console.log(`  ${at(r.at)} +${String(wait).padStart(6)}ms  ${r.step.padEnd(12)} ${String(r.item ?? '').padEnd(8)} ${r.model ?? ''} in ${r.tokens_in} out ${r.tokens_out}${r.latency_ms != null ? ` ${r.latency_ms}ms` : ''}${r.tool ? ` tool ${r.tool}` : ''}${r.verdict ? `  verdict: ${r.verdict}` : ''}${bad}`);
  if (full && r.messages) {
    const sent = JSON.parse(r.messages);
    console.log(`    system: ${clip(sent.system, 600)}`);
    for (const m of sent.messages ?? []) console.log(`    ${m.role}: ${clip(typeof m.content === 'string' ? m.content : JSON.stringify(m.content))}`);
  }
  if (full && r.answer) console.log(`    answer: ${clip(JSON.parse(r.answer).message)}`);
}
if (!rows.length) console.log('No steps recorded yet.');
