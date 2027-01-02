// The bounded pipeline (design 4.2): gate, context, triage, research, edit, validate, policy, output, for one job on one document.
// The steps are an ordered list (I4): `research` answers no passages in this part and is never reached, because a request whose facts
// lie outside the page ends in a question or a decline before it. Nothing here loops on its own: attempts, tool calls and questions are counted.
import { ROUTING } from './config.js';
import { CapError } from './harness.js';
import { buildContext, renderContext, tokensOf } from './context.js';
import { Page } from './page.js';
import { EDIT_SYSTEM, EDIT_VERSION, REPAIR, TOOL_BUDGET_SPENT, TRIAGE_SYSTEM, TRIAGE_VERSION, VISUAL_REFERENCE } from './prompts.js';
import { PUBLIC_ERROR_REPLY, ProviderError } from './provider.js';
import { cleanReply, withOptions } from './reply.js';
import { WIRE_EDITOR, EDITOR, TRIAGE, issuesOf, jsonSchemaOf, fromWire } from './schemas.js';
import { VARRO_ID } from './switch.js';
import { createTools } from './tools.js';
import { validateEditorAnswer } from './validator.js';
import { figuresIn } from './visuals/guard.js';
import { fillVisuals } from './visuals/index.js';

export const STEPS = ['gate', 'context', 'triage', 'research', 'edit', 'validate', 'policy', 'output'];
export const LIMITS = { questionsPerThread: 2, editAttempts: 3, toolCalls: 8, inputTokens: 32_000, callMs: 60_000, editCallMs: 120_000, requestMs: 180_000, editTokens: 8000, waitDays: 14 };

export const TEXT = {
  cannotEdit: "I couldn't turn that into a valid edit.",
  tooLarge: 'This page is too large for me to work on in one go. Name the part of the page, or ask for a smaller change.',
  outside: "That needs facts I can't reach from this page. Can you paste them into a comment?",
  unclear: 'What would you like me to change? Please name the part of the page and what should be different.',
  noMore: "I still can't tell what you mean after two questions. Describe the change as one edit to a named part of the page and I will try again.",
  noEdit: "I didn't find an edit for this request.",
};

/** Words that ask for a drawing. Code reads them too, so one label of the triage model is never all that separates a drawing from a decline (HERC-309). */
const STRONG = /\b(?:charts?|graphs?|graphiques?|diagrams?|diagrammes?|flow ?charts?|organigrammes?|infographics?|visuali[sz]\w*|animat\w*|draw(?:s|n|ing|ings)?|dessin\w*|sketch(?:es|ed|ing)?|histogrammes?|camemberts?)\b/i;
// These words are ordinary prose ("a timeline for launch", "an example to illustrate"): they ask for a drawing only as what a making verb is to produce.
const WEAK = /\b(?:add|make|create|build|generate|produce|insert|show|include|put|ajoute\w*|fais|faire|cr[ée]e\w*|trace\w*|montre\w*|ins[èe]re\w*)\s+(?:(?:a|an|the|me|us|some|another|new|simple|small|quick|un|une|le|la|les|des)\s+|l['’]\s*){0,3}(?:illustrat\w*|plots?|timelines?|chronologies?|courbes?)\b/i;
// "Plot revenue by quarter": plot as the verb, at the start of the request or after a polite opening.
const PLOT_VERB = /(?:^|[.!?]\s+|\b(?:please|can you|could you|would you|will you|s'il te pla[iî]t|svp)[,\s]+)(?:@\w+[,\s]+)*plot\b/i;
export const DRAWING = { test: (r) => STRONG.test(r ?? '') || WEAK.test(r ?? '') || PLOT_VERB.test(r ?? '') };
export const wantsDrawing = (t, request) => (t.visual ?? 'none') !== 'none' || DRAWING.test(request ?? '');

/**
 * What the triage's answer makes Varro do, by rules in code (3.3.1, 3.4); the model's word alone decides nothing but its own dimensions.
 * A drawing request is never declined, answered in words or sent outside on the model's word: the editor draws it (or asks for its numbers).
 * A `next: "ask"` beside `clarity: "clear"` is the model disagreeing with itself: the request goes on as an edit, and `dropped` says so for the ledger.
 */
export function decideFromTriage(t, { asked = 0, request = '' } = {}) {
  const canAsk = asked < LIMITS.questionsPerThread;
  const draws = wantsDrawing(t, request);
  if (t.addressee !== 'varro') return { act: 'silent' };
  if (t.source === 'outside' && !draws) return canAsk ? { act: 'ask', text: t.reply || TEXT.outside, options: t.options } : { act: 'decline', text: TEXT.noMore };
  if (t.next === 'decline' && !draws) return { act: 'decline', text: t.reply || TEXT.cannotEdit };
  if (t.clarity === 'unclear') return canAsk ? { act: 'ask', text: t.reply || TEXT.unclear, options: t.options } : { act: 'decline', text: TEXT.noMore };
  if (t.next === 'answer' && t.reply && !draws) return { act: 'answer', text: t.reply };
  const dropped = t.next === 'ask' ? 'question dropped: the triage asked but judged the request clear' : null;
  return { act: 'edit', dropped, visual: draws ? (t.visual && t.visual !== 'none' ? t.visual : /\banimat\w*/i.test(request) ? 'animation' : /\b(?:diagrams?|diagrammes?|flows?|timelines?|organigrammes?|chronolog\w*)\b/i.test(request) ? 'diagram' : 'chart') : 'none' };
}

/**
 * The editor's class, which picks its first model. Code can raise it from what the targets are; the model's labels never lower it.
 * One drawing request in the job makes it `visual`, since the editor writes one answer for every item; a script still outranks it.
 */
export function editClass(triages, page) {
  const tags = triages.flatMap((t) => t.targets).map((id) => page.tag(id));
  if (triages.some((t) => t.needsScript) || tags.includes('script')) return 'script';
  if (triages.some((t) => (t.visual ?? 'none') !== 'none')) return 'visual';
  if (tags.includes('style')) return 'restyle';
  const small = triages.every((t) => t.kind === 'no-information' && t.scope === 'local' && t.nature === 'shape' && t.targets.length <= 3);
  return small ? 'typo' : 'restyle';
}

/**
 * The answer with the kind taken off every revision whose ops that kind does not allow. A kind is the editor's own label and only narrows what
 * a proposal may hold, and which proposals may ever apply on their own, so dropping it widens nothing; left on, the engine refuses the whole
 * answer for the label alone (the editor labels a figure insert "restyle").
 */
function fitKinds(engine, docId, answer) {
  const revisions = answer.revisions.map((rev) => (!rev.kind || engine.kindAllows(docId, rev.kind, rev.items.flatMap((it) => it.ops)) ? rev : { ...rev, kind: null }));
  return { ...answer, revisions };
}

const ledgerStep = (h, { docId, jobId, thread, step, outcome, verdict = null }) => h.ledger.trace({ at: h.now(), docId, jobId, item: thread, step, verdict, outcome });

export class Pipeline {
  constructor({ engine, harness, log = (m) => console.error(m), renderer = undefined }) { Object.assign(this, { engine, harness, log, renderer, seq: 0 }); }

  /** Says something in a thread as Varro. Silent when Varro was turned off since: a running job ends without a word. */
  say(docId, threadId, text) {
    const doc = this.engine.doc(docId);
    if (!doc || !this.engine.varroAllowed(doc) || !text) return false;
    return this.engine.addComment({ docId, user: VARRO_ID, body: cleanReply(text, doc.html), threadId }).ok;
  }

  /**
   * job: { docId, items: [{ commentId, threadId, requester }] }. Every item ends in a reply, a question, a proposal or silence; the
   * result lists each item's outcome. Never throws for a model or a cap: those end the item.
   */
  async run({ docId, items, jobId = `j${this.harness.now()}-${++this.seq}` }) {
    const h = this.harness;
    const started = h.now();
    const results = new Map();
    const finish = (it, outcome, say = null) => {
      results.set(it.threadId, outcome);
      if (say) this.say(docId, it.threadId, say);
      ledgerStep(h, { docId, jobId, thread: it.threadId, step: 'output', outcome });
    };
    const fail = (it, e) => {
      if (e instanceof CapError) return finish(it, `refused:${e.layer}`, e.reply);
      this.log(`varro: a request failed (${e instanceof ProviderError ? e.kind : e?.name ?? 'error'})`);
      return finish(it, 'failed', PUBLIC_ERROR_REPLY);
    };

    // 0. Gate
    const doc0 = this.engine.doc(docId);
    const live = [];
    for (const it of items) {
      const role = doc0 && this.engine.roleOf(doc0, it.requester);
      if (!doc0 || !this.engine.varroAllowed(doc0) || !role || role === 'viewer') { results.set(it.threadId, 'off'); continue; }
      const gate = h.beginRequest({ docId, workspaceId: doc0.workspaceId, requester: it.requester, threadId: it.threadId, jobId, stillAllowed: () => this.engine.varroMay(docId, it.requester) });
      if (!gate.ok) { finish(it, `refused:${gate.layer}`, gate.reply); continue; }
      live.push({ ...it, req: gate.request });
    }
    if (!live.length) return { jobId, results };

    // 1. Context
    const pack = buildContext({ engine: this.engine, doc: doc0, items: live });
    const page = new Page(doc0.html);

    // 2. Triage, one call per request: each request is judged on its own, so one cannot steer another's.
    const editable = [];
    for (const it of live) {
      try {
        if (h.now() - started > LIMITS.requestMs) throw new ProviderError('timeout');
        const t = await this.triage(it, pack, docId, jobId);
        const root = this.engine.store.getComment(it.threadId);
        const d = decideFromTriage(t, { asked: root?.varroAsked ?? 0, request: pack.items.find((x) => x.thread === it.threadId)?.request });
        if (d.dropped) ledgerStep(h, { docId, jobId, thread: it.threadId, step: 'triage', outcome: 'note', verdict: d.dropped });
        if (d.act === 'silent') finish(it, 'silent');
        else if (d.act === 'ask') this.ask(docId, it, d, finish);
        else if (d.act === 'answer') finish(it, 'answered', d.text);
        else if (d.act === 'decline') finish(it, 'declined', d.text);
        else editable.push({ ...it, triage: { ...t, visual: d.visual } });
      } catch (e) { fail(it, e); }
    }
    if (!editable.length) return { jobId, results };

    // 3 and 4. Edit and validate (I3: the editor runs on the items it is given, here all of them)
    let out;
    try { out = await this.edit({ docId, jobId, started }, { items: editable, passages: [], pack, page }); } catch (e) { for (const it of editable) fail(it, e); return { jobId, results }; }

    // 5 and 6. Policy and output: propose only
    // A request whose chart lacks numbers is asked for them alone; the other requests of the job were edited without it.
    const asked = out.asks ?? new Map();
    for (const [thread, text] of asked) { const it = editable.find((i) => i.threadId === thread); if (it) this.askAbout(docId, it, { text, options: [] }, finish); }
    const rest = editable.filter((i) => !asked.has(i.threadId));
    if (rest.length && !(out.ok && !out.answer)) {
      if (out.type === 'too-large') for (const it of rest) finish(it, 'declined', TEXT.tooLarge);
      else if (!out.ok) for (const it of rest) finish(it, 'failed', `${TEXT.cannotEdit} ${out.error ? `(${out.error.slice(0, 160)})` : ''}`.trim());
      else this.output({ docId, jobId, answer: out.answer, items: rest, finish });
    }
    return { jobId, results };
  }

  async triage(it, pack, docId, jobId) {
    const route = ROUTING.triage;
    const msg = renderContext(pack, { threads: [it.threadId] });
    const messages = [{ role: 'user', content: msg.text }];
    let model = route.model, reasoning = route.reasoning;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await it.req.complete({ step: attempt ? 'triage.retry' : 'triage', promptVersion: TRIAGE_VERSION, model, reasoning, system: TRIAGE_SYSTEM, messages, schema: jsonSchemaOf('triage', TRIAGE), maxTokens: route.maxTokens, timeoutMs: LIMITS.callMs, cacheKey: `varro:${docId}` });
      } catch (e) {
        if (!(e instanceof ProviderError && e.kind === 'bad-output') || attempt) throw e;
        messages.push({ role: 'user', content: REPAIR('your answer was not JSON') });
        ({ model, reasoning } = route.onFailure[0]);
        continue;
      }
      const parsed = TRIAGE.safeParse(res.json);
      if (parsed.success) { ledgerStep(this.harness, { docId, jobId, thread: it.threadId, step: 'triage', outcome: 'ok', verdict: 'valid' }); return parsed.data; }
      ledgerStep(this.harness, { docId, jobId, thread: it.threadId, step: 'triage', outcome: 'refused', verdict: issuesOf(parsed.error).slice(0, 200) });
      messages.push({ role: 'assistant', content: res.message }, { role: 'user', content: REPAIR(`the answer does not match the schema (${issuesOf(parsed.error)})`) });
      ({ model, reasoning } = route.onFailure[0]);
    }
    throw new ProviderError('bad-output', { message: 'triage unreadable twice' });
  }

  /** Asks within the two-question limit of the thread; past it the request is declined. */
  askAbout(docId, it, d, finish) {
    const asked = this.engine.store.getComment(it.threadId)?.varroAsked ?? 0;
    if (asked >= LIMITS.questionsPerThread) finish(it, 'declined', TEXT.noMore);
    else this.ask(docId, it, d, finish);
  }

  /** The names of the figures in proposals still open: a new figure never takes one of them, or two accepted figures would share styles and ids. */
  openRefs(docId) {
    const htmls = this.engine.listProposals(docId).flatMap((p) => [...(p.ops ?? []), ...(p.items ?? []).flatMap((i) => i.ops ?? [])]).flatMap((op) => [op.html, op.replace].flat()).filter((h) => typeof h === 'string');
    return htmls.flatMap((h) => figuresIn(h).map((f) => f.ref));
  }

  /** The waiting mark, the question and its numbered options. A person's reply, tagged or not, resumes Varro. */
  ask(docId, it, d, finish) {
    const root = this.engine.store.getComment(it.threadId);
    const asked = (root?.varroAsked ?? 0) + 1;
    this.engine.setAwaiting(it.threadId, { agent: VARRO_ID, question: d.text.slice(0, 500), round: asked, at: this.harness.now() }, { asked });
    finish(it, 'asked', withOptions(d.text, d.options ?? []));
  }

  /**
   * I3: edit(job, { items, passages }). The editor writes for `items` only. `passages` is the later research step's way in: a request that
   * read a company source reaches only the items of the requester who could read it. Phase 1 passes every item and no passage.
   * Returns { ok: true, answer } or { ok: false, error }.
   */
  async edit(job, { items, passages = [], pack, page }) {
    const h = this.harness;
    const threads = items.map((i) => i.threadId);
    const klass = editClass(items.map((i) => i.triage), page);
    const route = ROUTING[klass];
    const { text } = renderContext(pack, { threads });
    const body = passages.length ? `${text}\n${passages.map((p) => p.text).join('\n')}` : text;
    if (tokensOf(body) > LIMITS.inputTokens) return { type: 'too-large' };
    const first = items[0];
    const requesters = [...new Set(items.map((i) => i.requester))];
    const shares = requesters.length > 1 ? requesters.map((requester) => ({ requester, weight: items.filter((i) => i.requester === requester).length })) : null;
    const tools = createTools({ engine: this.engine, jobId: job.jobId, itemIds: threads, docId: job.docId, workspaceId: pack.workspaceId, requester: first.requester,
      trace: (t) => h.ledger.trace({ at: h.now(), docId: job.docId, jobId: job.jobId, item: threads.join(','), step: 'edit.tool', ...t }) });
    const requests = new Map(pack.items.map((i) => [i.thread, i.request]));
    const system = items.some((i) => i.triage.visual && i.triage.visual !== 'none') ? `${EDIT_SYSTEM}\n${VISUAL_REFERENCE}` : EDIT_SYSTEM;
    const messages = [{ role: 'user', content: body }];
    const attempts = [route, route, route.onFailure[0] ?? route]; // the second is the repair on the same model; the third escalates
    let toolCalls = 0, lastError = null;
    for (let n = 0; n < LIMITS.editAttempts; n++) {
      const step = n === 0 ? 'edit' : n === 1 ? 'edit.repair' : 'edit.escalate';
      let res = null;
      for (;;) {
        if (h.now() - job.started > LIMITS.requestMs) throw new ProviderError('timeout');
        if (!requesters.every((r) => this.engine.varroMay(job.docId, r))) throw new CapError('off', null);
        try {
          res = await first.req.complete({
            step, promptVersion: EDIT_VERSION, model: attempts[n].model, reasoning: attempts[n].reasoning, system, messages, shares,
            tools: tools.list().map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema })),
            schema: jsonSchemaOf('edit', WIRE_EDITOR), maxTokens: LIMITS.editTokens, timeoutMs: LIMITS.editCallMs, cacheKey: `varro:${job.docId}`,
          });
        } catch (e) {
          if (e instanceof ProviderError && e.kind === 'bad-output') { res = null; lastError = 'your answer was not valid JSON'; break; }
          throw e;
        }
        if (!res.toolCalls.length) break;
        messages.push({ role: 'assistant', content: res.message, toolCalls: res.toolCalls });
        for (const tc of res.toolCalls) {
          toolCalls++;
          const r = toolCalls > LIMITS.toolCalls ? { text: TOOL_BUDGET_SPENT } : tools.call(tc.name, tc.args);
          messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: r.text });
        }
      }
      if (res) {
        // The server draws every visual the answer specifies before the validator reads it, so it reads the real markup.
        let answer = fromWire(res.json), rendered = new Set(), v = null;
        const shape = EDITOR.safeParse(answer);
        if (shape.success) {
          const f = await fillVisuals({ answer: shape.data, page: page.html, requests, renderer: this.renderer, takenRefs: this.openRefs(job.docId), threads });
          if (f.asks) {
            h.ledger.settleTrace(res.traceId, { verdict: 'asked for the numbers' });
            const rest = items.filter((i) => !f.asks.has(i.threadId));
            const sub = rest.length ? await this.edit(job, { items: rest, passages, pack, page }) : { ok: true, answer: null };
            return { ...sub, asks: new Map([...(sub.asks ?? []), ...f.asks]) };
          }
          if (!f.ok) v = { ok: false, error: f.error };
          else { answer = fitKinds(this.engine, job.docId, f.answer); rendered = new Set(f.drawn.map((d) => d.html)); }
        }
        v ??= await validateEditorAnswer({ engine: this.engine, docId: job.docId, answer, threads, requests, rendered, scriptThreads: items.filter((i) => i.triage.needsScript).map((i) => i.threadId) });
        h.ledger.settleTrace(res.traceId, { verdict: v.ok ? 'valid' : `refused: ${v.error}`.slice(0, 300) });
        if (v.ok) return { ok: true, answer: v.answer };
        lastError = v.error;
        messages.push({ role: 'assistant', content: res.message });
      }
      messages.push({ role: 'user', content: REPAIR(lastError) });
    }
    return { ok: false, error: lastError };
  }

  output({ docId, jobId, answer, items, finish }) {
    if (answer.type === 'answer') { for (const it of items) finish(it, 'answered', answer.reply); return; }
    if (answer.type === 'decline') { for (const it of items) finish(it, 'declined', answer.reply); return; }
    if (answer.type === 'ask') { for (const it of items) this.askAbout(docId, it, { text: answer.reply, options: answer.options }, finish); return; }
    // Policy gate: Varro only proposes. `autoAccept: false` keeps even a page's own auto-accept setting from applying it.
    const byThread = new Map(items.map((i) => [i.threadId, i]));
    const done = new Set();
    for (const rev of answer.revisions) {
      const requester = byThread.get(rev.items[0].thread).requester;
      const r = this.engine.propose({
        docId, author: VARRO_ID, requester, kind: rev.kind, intent: rev.intent, unit: rev.unit, autoAccept: false,
        items: rev.items.map((it) => ({ threadId: it.thread, title: it.title, summary: it.summary, ops: it.ops })),
      });
      if (!r.ok) {
        for (const it of rev.items) { done.add(it.thread); finish(byThread.get(it.thread), 'declined', `I couldn't propose that: ${r.message ?? r.reason}`); }
        continue;
      }
      // Only this job's items get a row: an item kept from an earlier job (the engine can merge into an open proposal) keeps its own.
      (r.proposal.items ?? []).forEach((pi, index) => {
        const mine = byThread.get(pi.threadId);
        if (mine) this.engine.store.putVarroItem({ proposalId: r.proposal.id, index, jobId, requester: mine.requester });
      });
      this.engine.store.trimVarroItems(r.proposal.id, r.proposal.items?.length ?? 0);
      for (const it of rev.items) {
        done.add(it.thread);
        const note = answer.revisions.length === 1 && rev.items.length === 1 ? answer.reply : `${it.title}: ${it.summary}`;
        finish(byThread.get(it.thread), 'proposed', `${note}\n\nProposed as ${r.proposal.id}, for review. Nothing has changed on the page yet.`);
      }
    }
    for (const it of items) if (!done.has(it.threadId)) finish(it, 'declined', TEXT.noEdit);
  }
}
