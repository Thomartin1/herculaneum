// A server's worth of Varro for the tests: a real engine and store, the real harness, pipeline and service, and a scripted stand-in model.
// Pages and comments are realistic text; only the model's answers are written by the test.
import { SqliteStore } from '../src/store.js';
import { Engine } from '../src/engine.js';
import { RateLimit } from '../src/limits.js';
import { Harness } from '../src/varro/harness.js';
import { Ledger } from '../src/varro/ledger.js';
import { VarroService } from '../src/varro/service.js';
import { Pipeline } from '../src/varro/pipeline.js';
import { standInProvider } from '../src/varro/standin.js';

export const NOW = Date.parse('2027-01-15T10:00:00Z');
export const PAGE = `<h1>Quarterly report</h1>
<section><h2>Summary</h2><p>Revenue grew by twelve percent in the third quarter, driven by the new subscription plan.</p><p>Costs stayed flat across all teams.</p></section>
<section><h2>Outlook</h2><p>We expect the growth to continue through the winter.</p><button id="go">Show details</button></section>
<script>document.getElementById('go').onclick = () => { document.title = 'details'; };</script>`;

export const triage = (o = {}) => ({
  addressee: 'varro', source: 'page', kind: 'no-information', scope: 'local', nature: 'shape', clarity: 'clear', reasons: [], targets: [], needsFullPage: false, needsScript: false,
  riskFlags: [], next: 'edit', reply: null, options: [], ...o,
});
export const item = (thread, ops, o = {}) => ({ thread, title: 'Reword the summary', summary: 'The first sentence reads more simply.', ops, sources: [], ...o });
export const proposal = (items, o = {}) => ({ type: 'propose', reply: 'Here is a simpler wording.', options: [], revisions: [{ unit: 'the summary', intent: 'simplify', kind: null, items, ...o }] });
export const reply = (type, text, options = []) => ({ type, reply: text, options, revisions: [] });

/** `script`: an array of answers, or a function of (request, n). A string answer-name picks the schema: triage vs edit by request. */
export function varroEnv({ script = [], caps = {}, env = {}, now = { t: NOW }, enable = true, fullText = false, html = PAGE, renderer = undefined } = {}) {
  const store = new SqliteStore(':memory:');
  const engine = new Engine({ store, now: () => now.t });
  const provider = standInProvider(script, { endpointFactor: 1.1 });
  const harness = new Harness({ store, provider, ledger: new Ledger(store, { fullText }), now: () => now.t, rates: new RateLimit(() => now.t), env, caps, sleep: async () => {}, log: () => {}, backoffMs: 0 });
  const service = new VarroService({ engine, harness, log: () => {}, pipeline: renderer ? new Pipeline({ engine, harness, log: () => {}, renderer }) : undefined }).attach();
  const doc = engine.createDoc({ title: 'Quarterly report', html, owner: 'ana' });
  engine.addMember(doc.id, 'bob', 'commenter');
  engine.addMember(doc.id, 'cleo', 'editor');
  engine.addMember(doc.id, 'vic', 'viewer');
  if (enable) store.setVarroWorkspace(doc.workspaceId, { enabled: true });
  const block = (text) => new RegExp(`<[a-z0-9]+ data-b="(b\\d+)">${text}`).exec(engine.doc(doc.id).html)?.[1];
  // A tag joins the waiting list and starts nothing (design 3.5); `ask` then presses Start for it, as a person would, unless `hold` is true.
  const ask = async (user, body, { hold = false, ...o } = {}) => {
    const r = engine.addComment({ docId: doc.id, user, body, ...o });
    await engine.settle();
    if (!hold && r.ok && service.waitingOn(doc.id).some((w) => w.threadId === r.comment.threadId)) { service.start(doc.id, user); await engine.settle(); }
    return r;
  };
  const press = async (user = 'bob') => { const r = service.start(doc.id, user); await engine.settle(); return r; };
  const thread = (id) => engine.listComments(doc.id).find((t) => t.id === id);
  const said = (id) => thread(id).replies.filter((r) => r.author === 'varro').map((r) => r.body);
  const usage = () => store.db.prepare('SELECT * FROM varro_usage ORDER BY id').all().map((r) => ({ ...r }));
  return { store, engine, provider, harness, service, doc, block, ask, press, thread, said, usage, now };
}

/** A script that answers each request by the schema it carries. */
export const byStep = ({ triage: t = [triage()], edit: e = [] } = {}) => {
  const q = { triage: [...t], edit: [...e] };
  return (req) => {
    const which = req.schema?.name === 'triage' ? 'triage' : 'edit';
    const next = q[which].shift();
    return next === undefined ? undefined : typeof next === 'function' ? next(req) : next.error || next.toolCalls || next.message ? next : { json: next };
  };
};
