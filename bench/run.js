#!/usr/bin/env node
// Plays every scenario in bench/corpus against a private Herculaneum server and reports what held.
//   node bench/run.js [name-part …] [--agent replay|none|claude|./module.js] [--out dir] [--update-baseline] [--list] [--verbose]
// See bench/README.md for the scenario format.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { boot, liveAgent } from './lib/app.js';
import { locate, resolveOps, blocksOf, LocateError } from './lib/locate.js';
import { evaluate } from './lib/checks.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(HERE, 'corpus');
const BASELINE = path.join(HERE, 'baseline.json');
const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const has = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const agentMode = flag('--agent') ?? 'replay';
const outDir = path.resolve(flag('--out') ?? path.join(HERE, 'results', 'latest'));
const updateBaseline = has('--update-baseline'); const listOnly = has('--list'); const verbose = has('--verbose');
const filters = args;

const trim = (v) => JSON.parse(JSON.stringify(v ?? null, (k, x) => (typeof x === 'string' && x.length > 400 ? `${x.slice(0, 400)}… (${x.length} chars)` : x)));
const AGENT = 'claude';

function loadScenarios() {
  return fs.readdirSync(CORPUS).sort().filter((d) => fs.existsSync(path.join(CORPUS, d, 'scenario.json')))
    .filter((d) => !filters.length || filters.some((f) => d.includes(f)))
    .map((d) => ({ dir: path.join(CORPUS, d), ...JSON.parse(fs.readFileSync(path.join(CORPUS, d, 'scenario.json'), 'utf8')), id: d }))
    // {"repeat": n} plays a step n times; "{i}" in it becomes 1..n.
    .map((sc) => ({ ...sc, steps: sc.steps.flatMap((s) => (s.repeat ? Array.from({ length: s.repeat }, (_, i) => JSON.parse(JSON.stringify({ ...s, repeat: undefined }).replaceAll('{i}', String(i + 1)))) : [s])) }));
}

async function play(sc, live) {
  const t0 = performance.now();
  const cur = { script: null, regen: null, calls: [] };
  // The agent's two hooks. In replay mode they answer what the scenario scripted for the current step, with locators
  // resolved against the document the engine hands over. A trigger nobody scripted gets no answer, and is logged.
  const scripted = (kind) => async (a) => {
    const s = kind === 'comment' ? cur.script : cur.regen;
    const html = kind === 'comment' ? a.doc.html : a.html;
    const saw = kind === 'comment' ? { comment: a.comment.body, block: a.block ? { id: a.block.id, tag: a.block.tag } : null, openProposal: a.openProposal?.id ?? null } : { proposal: a.proposal.id, staleItems: a.staleItems, conflict: a.conflict?.message };
    if (live) { const out = await live[kind === 'comment' ? 'commentResponder' : 'regenerator'](a); cur.calls.push({ kind, saw, answered: out }); return out; }
    if (!s) { cur.calls.push({ kind, saw, unscripted: true }); if (kind === 'comment') return {}; throw new Error('bench: no regeneration scripted for this step'); }
    if (s.error) { cur.calls.push({ kind, saw, threw: s.error }); throw new Error(s.error); }
    // "@file:name" anywhere in a scripted answer is replaced by that file's content (for values too long to write inline).
    const out = JSON.parse(JSON.stringify(s), (k, v) => (typeof v === 'string' && v.startsWith('@file:') ? fs.readFileSync(path.join(sc.dir, v.slice(6)), 'utf8').trim() : v)); delete out.raw;
    if (s.ops) out.ops = s.raw ? out.ops : resolveOps(html, out.ops);
    if (s.items) out.items = Object.fromEntries(Object.entries(s.items).map(([i, ops]) => [i, ops && resolveOps(html, ops)]));
    cur.calls.push({ kind, saw, answered: out });
    return out;
  };
  const app = await boot(agentMode === 'none' ? {} : { commentResponder: scripted('comment'), regenerator: scripted('regen') });
  const result = { id: sc.id, title: sc.title, kind: sc.kind, steps: [], checks: [], wishes: [] };
  try {
    const people = {}; const names = { [AGENT]: AGENT };
    // A persona is "role" or {role, name}; null means signed in but not invited.
    const roles = Object.entries(sc.people).map(([n, v]) => [n, v && typeof v === 'object' ? v.role : v, (v && v.name) || n[0].toUpperCase() + n.slice(1)]);
    const ownerName = roles.find(([, r]) => r === 'owner')[0];
    for (const [n, , full] of roles) { people[n] = await app.signIn(`${n}@bench.test`, full); names[people[n].id] = n; }
    people.agent = app.program(AGENT);
    const owner = people[ownerName];
    const source = fs.readFileSync(path.join(sc.dir, sc.file ?? 'doc.html'), 'utf8');
    const tIngest = performance.now();
    const made = await owner.post('/api/docs', { title: sc.title, html: source, collection: sc.collection });
    if (made.status !== 201) throw new Error(`could not create the document: ${JSON.stringify(made.body)}`);
    const doc = made.body.id; const D = `/api/docs/${doc}`;
    result.ingest = { bytes: Buffer.byteLength(source), blocks: made.body.blocks, ms: Math.round(performance.now() - tIngest) };
    for (const [n, role] of roles) if (role && role !== 'owner') await owner.post(`${D}/members`, { user: `${n}@bench.test`, role });
    if (sc.agent !== false) await owner.post(`${D}/members`, { user: AGENT, role: 'commenter', agent: true });
    await owner.post('/api/notifications/read', {});

    const threads = {}; const proposals = {}; const pulls = {}; let link = null; let lastProposal = null;
    const head = async () => (await owner.get(D)).body;
    const allThreads = async () => (await owner.get(`${D}/comments`)).body;
    const thread = async (ref) => { const t = (await allThreads()).find((x) => x.id === threads[ref]); if (!t) throw new Error(`no thread "${ref}"`); return t; };
    const proposalId = async (ref) => {
      if (ref === 'last') return lastProposal;
      if (typeof ref === 'string') return proposals[ref] ?? (() => { throw new Error(`no proposal "${ref}"`); })();
      const ids = (await thread(ref.thread)).proposalIds; if (!ids.length) throw new Error(`thread "${ref.thread}" has no proposal`); return ids.at(-1);
    };
    const proposal = async (ref) => (await owner.get(`/api/proposals/${await proposalId(ref)}`)).body;
    const who = (s) => people[s.as ?? ownerName] ?? (() => { throw new Error(`no persona "${s.as}"`); })();

    for (const [i, s] of sc.steps.entries()) {
      const stepId = `${String(i + 1).padStart(2, '0')}-${s.do}`;
      const before = await head(); const html = before.html;
      const seenComments = new Set((await allThreads()).flatMap((t) => [t.id, ...t.replies.map((r) => r.id)]));
      const seenProposals = Object.fromEntries((await Promise.all((await allThreads()).flatMap((t) => t.proposalIds).map((id) => owner.get(`/api/proposals/${id}`)))).map((r) => [r.body.id, r.body.version]));
      cur.script = s.agent ?? null; cur.regen = s.regen ?? null; cur.calls = [];
      let res = null; let error = null; let stepThread = s.thread ? threads[s.thread] : null;
      const t1 = performance.now();
      try {
        const me = who(s);
        switch (s.do) {
          case 'comment': {
            res = await me.post(`${D}/comments`, { body: s.body_length ? 'x'.repeat(s.body_length) : s.body, blockId: s.at ? locate(html, s.at) : null, quote: s.quote ?? null });
            if (res.body?.comment) { stepThread = res.body.comment.threadId; if (s.name) threads[s.name] = stepThread; }
            break;
          }
          case 'reply': res = await me.post(`${D}/comments`, { body: s.body, threadId: threads[s.thread] }); break;
          case 'edit_comment': res = await me.post(`${D}/comments/${threads[s.thread]}/edit`, { body: s.body }); break;
          case 'delete_comment': res = await me.post(`${D}/comments/${threads[s.thread]}/delete`); break;
          case 'resolve': case 'reopen': res = await me.post(`${D}/comments/${threads[s.thread]}/${s.do}`); break;
          case 'propose': {
            res = await me.post(`${D}/proposals`, { intent: s.intent, kind: s.kind ?? null, ops: s.raw ? s.ops : resolveOps(html, s.ops), threadId: s.thread ? threads[s.thread] : null });
            if (res.body?.proposal) { lastProposal = res.body.proposal.id; if (s.name) proposals[s.name] = lastProposal; }
            break;
          }
          case 'accept': {
            const id = await proposalId(s.proposal); const seen = (await me.get(`/api/proposals/${id}`)).body?.version;
            res = await me.post(`/api/proposals/${id}/accept`, { seenVersion: s.seenVersion ?? seen, ...(s.items ? { items: s.items } : {}) });
            break;
          }
          case 'reject': res = await me.post(`/api/proposals/${await proposalId(s.proposal)}/reject`, { reason: s.reason ?? '' }); break;
          case 'refresh': res = await me.post(`/api/proposals/${await proposalId(s.proposal)}/refresh`); break;
          case 'preview': res = await me.get(`/api/proposals/${await proposalId(s.proposal)}/preview`); break;
          case 'edit': res = await me.post(`${D}/edit`, { ops: s.raw ? s.ops : resolveOps(html, s.ops) }); break;
          case 'pull': { res = await me.get(D); pulls[s.name] = { html: res.body.html, rev: res.body.rev }; res = { status: res.status, body: { rev: res.body.rev } }; break; }
          case 'push': {
            let next = s.file ? fs.readFileSync(path.join(sc.dir, s.file), 'utf8') : (s.from ? pulls[s.from].html : html);
            if (s.strip_ids) next = next.replace(/ data-b="b\d+"/g, '');
            for (const [f, r] of s.change ?? []) { if (!next.includes(f)) throw new Error(`push: "${f}" is not in the source`); next = next.replace(f, r); }
            if (s.propose) { res = await me.post(`${D}/proposals`, { intent: s.propose, ops: [{ op: 'rewrite', html: next }] }); if (res.body?.proposal) { lastProposal = res.body.proposal.id; if (s.name) proposals[s.name] = lastProposal; } }
            else res = await me.post(`${D}/rewrite`, { html: next, ...(s.force ? {} : { baseRev: s.from ? pulls[s.from].rev : before.rev }) });
            break;
          }
          case 'share': res = await me.post(`${D}/members`, { user: `${s.user}@bench.test`, role: s.role }); break;
          case 'unshare': res = await me.post(`${D}/members/remove`, { user: people[s.user].id }); break;
          case 'access': { res = await me.post(`${D}/access`, { company: s.company, link: s.link }); if (res.body?.link) link = new URL(res.body.link).pathname; break; }
          case 'open_link': res = await app.anonymous.get(`${link ?? '/s/aaaaaaaaaaaaaaaaaaaaaaaa'}${s.frame ? '/frame' : ''}`, s.frame ? { 'sec-fetch-dest': 'iframe' } : undefined); break;
          case 'revert': {
            const rev = s.rev === 'last' ? before.rev : s.rev;
            res = await me.post(`${D}/revert`, { rev, apply: !!s.apply });
            if (res.body?.proposal) { lastProposal = res.body.proposal.id ?? res.body.proposal; if (s.name) proposals[s.name] = lastProposal; }
            break;
          }
          case 'restore': res = await me.post(`${D}/restore`, { rev: s.rev }); break;
          case 'search': res = await me.get(`/api/docs?q=${encodeURIComponent(s.q)}`); break;
          case 'view': res = await me.get(s.frame ? `/frame/${doc}` : `/d/${doc}`, s.frame ? { 'sec-fetch-dest': 'iframe' } : undefined); break;
          case 'home': res = await me.get('/'); break;
          case 'read': res = await me.get(`${D}${s.path ?? ''}`); break;
          case 'collection': res = await me.post(`${D}/collection`, { name: s.name_is ?? null }); break;
          case 'check': break;
          default: throw new Error(`unknown step "${s.do}"`);
        }
      } catch (e) { error = `${e instanceof LocateError ? 'locator' : 'error'}: ${e.message}`; }
      await app.settle();
      const ms = Math.round((performance.now() - t1) * 10) / 10;
      const ctx = {
        res, docId: doc, revBefore: before.rev, nameOf: (id) => names[id] ?? id,
        html: async () => (await head()).html, rev: async () => (await head()).rev,
        thread, proposal, openProposals: async () => (await owner.get(`${D}/proposals`)).body,
        verify: async () => (await owner.get(`${D}/verify`)).body,
        notifications: async (n) => (await people[n].get('/api/notifications?all=1')).body.filter((x) => x.docId === doc || x.doc === doc),
        agentDid: async () => {
          const t = (await allThreads()).find((x) => x.id === stepThread); if (!t) return { replied: false, proposed: false, asks: false };
          const said = [t, ...t.replies].filter((x) => !seenComments.has(x.id) && x.author === AGENT && x.body);
          const ps = (await Promise.all(t.proposalIds.map((id) => owner.get(`/api/proposals/${id}`)))).map((r) => r.body);
          const proposed = ps.some((p) => p.author === AGENT && (seenProposals[p.id] ?? 0) < p.version);
          return { replied: said.length > 0, proposed, asks: !proposed && said.some((x) => x.body.includes('?')), said: said.map((x) => x.body) };
        },
      };
      const t2 = performance.now();
      const checks = error ? [{ key: 'ran', pass: false, got: error }] : await evaluate(s.expect ?? {}, ctx);
      const wishes = error || !s.wish ? [] : (await evaluate(s.wish.expect, ctx)).map((w) => ({ ...w, feature: s.wish.feature, why: s.wish.why }));
      for (const c of checks) result.checks.push({ id: `${sc.id}#${stepId}.${c.key}`, pass: c.pass, got: c.got, note: s.note });
      for (const w of wishes) result.wishes.push({ id: `${sc.id}#${stepId}.wish.${w.key}`, pass: w.pass, got: w.got, feature: w.feature, why: w.why });
      result.steps.push({ step: stepId, as: s.as ?? ownerName, note: s.note, sent: trim({ ...s, expect: undefined, wish: undefined, note: undefined }), answer: res && { status: res.status, body: trim(typeof res.body === 'string' ? res.body.slice(0, 200) : res.body) }, agent: cur.calls.length ? trim(cur.calls) : undefined, error, checks, wishes, ms, checkMs: Math.round(performance.now() - t2) });
    }
    const end = await head();
    result.final = { rev: end.rev, blocks: blocksOf(end.html).length, bytes: Buffer.byteLength(end.html), threads: (await allThreads()).length };
    result.finalHtml = end.html;
    const tv = performance.now(); result.final.verifyOk = (await owner.get(`${D}/verify`)).body.ok === true; result.final.verifyMs = Math.round(performance.now() - tv);
  } catch (e) {
    result.crashed = e.stack ?? String(e);
    result.checks.push({ id: `${sc.id}#run`, pass: false, got: String(e.message ?? e) });
  } finally { await app.close(); }
  result.ms = Math.round(performance.now() - t0);
  return result;
}

const scenarios = loadScenarios();
if (listOnly) { for (const s of scenarios) console.log(`${s.id.padEnd(28)} ${String(s.steps.length).padStart(3)} steps  ${s.kind}`); process.exit(0); }
if (!scenarios.length) { console.error('no scenario matches'); process.exit(2); }
const live = agentMode === 'replay' || agentMode === 'none' ? null : await liveAgent(agentMode);
const results = [];
for (const sc of scenarios) {
  const r = await play(sc, live);
  results.push(r);
  const bad = r.checks.filter((c) => !c.pass);
  console.log(`${bad.length ? '✗' : '✓'} ${r.id.padEnd(28)} ${String(r.checks.length - bad.length).padStart(3)}/${String(r.checks.length).padEnd(3)} checks  ${String(r.wishes.filter((w) => w.pass).length)}/${r.wishes.length} wishes  ${String(r.ms).padStart(5)} ms`);
  for (const c of bad) console.log(`    ${c.id}\n      got: ${c.got}${verbose && c.note ? `\n      (${c.note})` : ''}`);
}

// ---- report ----
const git = (() => { try { return execFileSync('git', ['-C', HERE, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } })();
const checks = Object.fromEntries(results.flatMap((r) => r.checks.map((c) => [c.id, c.pass ? 'pass' : 'fail'])));
const wishes = Object.fromEntries(results.flatMap((r) => r.wishes.map((c) => [c.id, c.pass ? 'pass' : 'fail'])));
const summary = {
  at: new Date().toISOString(), commit: git, agent: agentMode, node: process.version,
  totals: { scenarios: results.length, steps: results.reduce((n, r) => n + r.steps.length, 0), checks: Object.keys(checks).length, passed: Object.values(checks).filter((v) => v === 'pass').length, wishes: Object.keys(wishes).length, wishesMet: Object.values(wishes).filter((v) => v === 'pass').length, ms: results.reduce((n, r) => n + r.ms, 0) },
  scenarios: Object.fromEntries(results.map((r) => [r.id, { kind: r.kind, steps: r.steps.length, ms: r.ms, ingest: r.ingest, final: r.final, crashed: r.crashed ? true : undefined }])),
  checks, wishes,
};
const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
const comparable = base && base.agent === agentMode && !filters.length;
const diff = { regressions: [], fixed: [], added: [], removed: [], wishesMet: [], wishesLost: [], slower: [] };
if (base) {
  for (const [id, v] of Object.entries(checks)) { const was = base.checks[id]; if (was === undefined) diff.added.push(id); else if (was === 'pass' && v === 'fail') diff.regressions.push(id); else if (was === 'fail' && v === 'pass') diff.fixed.push(id); }
  if (!filters.length) for (const id of Object.keys(base.checks)) if (!(id in checks)) diff.removed.push(id);
  for (const [id, v] of Object.entries(wishes)) { const was = base.wishes?.[id]; if (was === 'fail' && v === 'pass') diff.wishesMet.push(id); if (was === 'pass' && v === 'fail') diff.wishesLost.push(id); }
  for (const [id, s] of Object.entries(summary.scenarios)) { const was = base.scenarios?.[id]?.ms; if (was && s.ms > 2 * was + 250) diff.slower.push(`${id}: ${was} ms -> ${s.ms} ms`); }
}
summary.againstBaseline = base ? { commit: base.commit, at: base.at, agent: base.agent, ...diff } : null;

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const r of results) {
  const d = path.join(outDir, r.id); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'final.html'), r.finalHtml ?? ''); delete r.finalHtml;
  fs.writeFileSync(path.join(d, 'transcript.json'), `${JSON.stringify(r, null, 1)}\n`);
}
fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 1)}\n`);
const failing = results.flatMap((r) => r.checks.filter((c) => !c.pass));
const openWishes = results.flatMap((r) => r.wishes.filter((c) => !c.pass));
const md = [
  `# Herculaneum benchmark, ${summary.at.slice(0, 16).replace('T', ' ')} UTC`, '',
  `Commit \`${git}\`, agent mode \`${agentMode}\`, ${process.version}.`, '',
  `**${summary.totals.passed}/${summary.totals.checks} checks pass** over ${summary.totals.scenarios} documents and ${summary.totals.steps} simulated actions, in ${summary.totals.ms} ms. ${summary.totals.wishesMet}/${summary.totals.wishes} wishes (behaviour the backlog plans) are met.`, '',
  ...(base ? [`Against the baseline (\`${base.commit}\`, agent \`${base.agent}\`): ${diff.regressions.length} regressions, ${diff.fixed.length} fixed, ${diff.added.length} new checks, ${diff.removed.length} removed, ${diff.wishesMet.length} wishes newly met.`, '', ...diff.regressions.map((x) => `- REGRESSION \`${x}\``), ...diff.fixed.map((x) => `- fixed \`${x}\``), ...diff.wishesMet.map((x) => `- wish met \`${x}\``), ...diff.slower.map((x) => `- slower: ${x}`), ''] : ['No baseline yet.', '']),
  '| Document | Kind | Size | Blocks | Steps | Checks | Wishes | Revisions | ms |', '|---|---|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.kind} | ${r.ingest ? `${(r.ingest.bytes / 1024).toFixed(1)} KB` : '?'} | ${r.ingest?.blocks ?? '?'} | ${r.steps.length} | ${r.checks.filter((c) => c.pass).length}/${r.checks.length} | ${r.wishes.filter((c) => c.pass).length}/${r.wishes.length} | ${r.final?.rev ?? '?'} | ${r.ms} |`), '',
  '## Failing checks', '', ...(failing.length ? failing.map((c) => `- \`${c.id}\`: ${c.got}${c.note ? ` (${c.note})` : ''}`) : ['None.']), '',
  '## Wishes not met yet', '', ...(openWishes.length ? openWishes.map((c) => `- ${c.feature ?? ''} \`${c.id}\`: ${c.why ?? ''} Got: ${c.got}`) : ['None.']), '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'summary.md'), md);
if (updateBaseline) { fs.writeFileSync(BASELINE, `${JSON.stringify(summary, null, 1)}\n`); console.log(`baseline written (${summary.totals.passed}/${summary.totals.checks})`); }

console.log(`\n${summary.totals.passed}/${summary.totals.checks} checks, ${summary.totals.wishesMet}/${summary.totals.wishes} wishes, ${summary.totals.steps} actions on ${summary.totals.scenarios} documents, ${summary.totals.ms} ms. Report: ${path.relative(process.cwd(), path.join(outDir, 'summary.md'))}`);
if (base) {
  if (!comparable) console.log(`(baseline is for agent "${base.agent}"${filters.length ? ', and this was a partial run' : ''}: compared for information only)`);
  for (const x of diff.regressions) console.log(`REGRESSION ${x}`);
  for (const x of diff.fixed) console.log(`fixed      ${x}`);
  for (const x of diff.wishesMet) console.log(`wish met   ${x}`);
  for (const x of diff.slower) console.log(`slower     ${x}`);
}
// With a baseline: fail on regressions only, so known failures do not hide new ones. Without: fail on any failure.
process.exit((base && comparable ? diff.regressions.length : failing.length) ? 1 : 0);
