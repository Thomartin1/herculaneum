// Varro as the engine sees it (design 4.4): who may call it, the saved waiting list, one job per document that a press starts over every waiting request, the ask flow, and the
// refresh of its own proposals. The engine reaches it through `wants`, `enqueue` and `request`, and the server through `start` and `state`; it reaches the engine only through the calls
// the pipeline makes (read the page and thread, propose and reply as Varro, set the waiting mark). It holds no route to accept, share,
// the page's policy or a workspace's switch.
import { retiringSoon } from './config.js';
import { REPLIES } from './harness.js';
import { Pipeline, LIMITS } from './pipeline.js';
import { regenerateVarro } from './refresh.js';
import { VARRO_ID, isVarroName } from './switch.js';

const DAY = 86_400_000;

export class VarroService {
  constructor({ engine, harness, pipeline = null, log = (m) => console.error(m) }) {
    Object.assign(this, { engine, harness, log });
    this.pipeline = pipeline ?? new Pipeline({ engine, harness, log });
    this.docs = new Map(); // docId -> { waiting: [{commentId, threadId, requester}], running: Promise|null, working: [threadId] }
    this.slots = [];
  }

  /** Connects Varro to the engine: the comment hook, the regenerator for its own proposals, and the start-up warnings. */
  attach() {
    const { engine } = this;
    engine.varro = this;
    const others = engine.regenerator;
    const regenerator = (args) => (isVarro(args.proposal) ? regenerateVarro(this, args) : others(args));
    regenerator.handles = (p) => (isVarro(p) ? this.harness.enabled && engine.varroMay(p.docId, p.requester) : !!others && (others.handles?.(p) ?? true));
    engine.regenerator = regenerator;
    for (const m of retiringSoon(this.harness.now())) this.log(`varro: model ${m.model} retires on ${m.retires}`);
    return this;
  }

  /**
   * How a comment calls Varro: 'answer' (the reply to a question it asked: resumes at once, alone), 'wait' (a tag, or a follow-up where it
   * has a proposal open: joins the waiting list and starts nothing), or false.
   */
  wants(doc, c) {
    const { engine, harness } = this;
    if (!harness.enabled || !engine.varroAllowed(doc)) return false;
    const root = c.threadId === c.id ? null : engine.store.getComment(c.threadId);
    if (root?.awaiting) {
      if (harness.now() - root.awaiting.at > LIMITS.waitDays * DAY) { engine.setAwaiting(root.id, null); return c.mentions.some(isVarroName) ? 'wait' : false; } // lapses without a message
      return 'answer';
    }
    if (c.mentions.some(isVarroName)) return 'wait';
    if (!root) return false;
    return engine.listProposals(doc.id).some((p) => p.author === VARRO_ID && engine._threadsOf(p).includes(root.id)) ? 'wait' : false;
  }

  /** Puts the comment on its page's waiting list (saved on the thread, so a restart keeps it). While Varro is paused it says so instead. */
  enqueue(doc, c) {
    // Outside the tagger's request channel, like every job: Varro's own words never carry 'browser' or 'pherc'.
    if (this.harness.pausedUntil()) { this.engine.channelStore.exit(() => this.pipeline.say(doc.id, c.threadId, REPLIES.paused)); return; }
    this.engine.setVarroWaiting(c.threadId, { commentId: c.id, requester: c.author, at: this.harness.now() });
  }

  /** The requests waiting on a page, oldest first. A request older than 14 days has lapsed and is dropped here, without a message. */
  waitingOn(docId) {
    const out = [];
    for (const root of this.engine.store.varroMarks(docId)) {
      const w = root.varroWaiting;
      if (!w) continue;
      if (root.status === 'resolved') { this.engine.setVarroWaiting(root.id, null); continue; } // resolving a thread withdraws its request
      if (this.harness.now() - w.at > LIMITS.waitDays * DAY) { this.engine.setVarroWaiting(root.id, null); continue; }
      out.push({ commentId: w.commentId, threadId: root.id, requester: w.requester, at: w.at });
    }
    return out;
  }

  /**
   * One press (3.5): one job over every request waiting on the page. Requests that arrive during the job wait for the next press.
   * Someone who may comment may press, because each item is charged to its own requester. Resolves with the result at once; the job runs on.
   */
  start(docId, user) {
    const { engine, harness } = this;
    const doc = engine.doc(docId);
    if (!doc || !harness.enabled || !engine.varroAllowed(doc)) return { ok: false, reason: 'invalid', message: 'Varro is not on for this page.' };
    if (!engine._atLeast(doc, user, 'commenter')) return { ok: false, reason: 'forbidden' };
    if (harness.pausedUntil()) return { ok: false, reason: 'closed', message: REPLIES.paused };
    const st = this.docs.get(docId);
    if (st?.running) return { ok: false, reason: 'closed', message: 'Varro is already working on this page. Press Start again when it is done.' };
    // A person who lost the right to comment, or a comment since deleted, no longer has a request.
    const items = [];
    for (const w of this.waitingOn(docId)) {
      engine.setVarroWaiting(w.threadId, null);
      if (engine.store.getComment(w.commentId) && !engine.store.getComment(w.commentId).deleted && engine.varroMay(docId, w.requester)) items.push({ commentId: w.commentId, threadId: w.threadId, requester: w.requester });
    }
    if (!items.length) return { ok: false, reason: 'closed', message: 'Nothing is waiting for Varro.' };
    const job = this.docs.get(docId) ?? { waiting: [], running: null, working: [] };
    this.docs.set(docId, job);
    job.waiting.push(...items);
    // Tracked outside the press's request channel: the job's replies and proposals carry no channel, like those of an answer-resumed request.
    job.running = engine._track(() => this._drain(docId, job));
    return { ok: true, started: items.length };
  }

  /** What the page's readers see (3.5): thread ids only, and nothing the person could not already read. */
  state(docId, user) {
    const { engine, harness } = this;
    const doc = engine.doc(docId);
    const none = { canCall: false, canStart: false, working: [], waiting: [], asked: [], pausedUntil: null };
    if (!doc || !harness.enabled || !engine.varroAllowed(doc)) return none;
    const may = engine._atLeast(doc, user, 'commenter');
    const asked = engine.store.varroMarks(docId).filter((r) => r.awaiting && harness.now() - r.awaiting.at <= LIMITS.waitDays * DAY).map((r) => r.id);
    const paused = harness.pausedUntil();
    return { canCall: may, canStart: may && !paused, working: [...(this.docs.get(docId)?.working ?? [])], waiting: this.waitingOn(docId).map((w) => w.threadId), asked, pausedUntil: paused || null };
  }

  /** Queues the request of an answer to a question on its document and runs it at once, alone, unless a job already runs on the page (it then follows that job). Resolves when its job ends. */
  request(docId, commentId) {
    const c = this.engine.store.getComment(commentId);
    if (!c) return Promise.resolve();
    const st = this.docs.get(docId) ?? { waiting: [], running: null, working: [] };
    this.docs.set(docId, st);
    // One item per comment thread: a newer comment of the thread replaces an older one still waiting.
    st.waiting = st.waiting.filter((w) => w.threadId !== c.threadId);
    st.waiting.push({ commentId, threadId: c.threadId, requester: c.author });
    st.running ??= this._drain(docId, st);
    return st.running;
  }

  async _drain(docId, st) {
    try {
      while (st.waiting.length) {
        await this._slot();
        const items = st.waiting.splice(0);
        st.working = items.map((it) => it.threadId);
        try {
          for (const it of items) this.engine.setAwaiting(it.threadId, null); // a reply resumes Varro: the mark goes, the count of questions stays
          await this.pipeline.run({ docId, items });
        } catch (e) { this.log(`varro: a job failed (${e?.name ?? 'error'})`); } finally { this._release(); st.working = []; }
      }
    } finally { st.running = null; if (!st.waiting.length) this.docs.delete(docId); }
  }

  /** Two jobs at a time across the server. */
  async _slot() { while (!this.harness.tryStartJob()) await new Promise((r) => this.slots.push(r)); }
  _release() { this.harness.endJob(); this.slots.shift()?.(); }

  /** Every job started so far has ended. */
  async idle() { while ([...this.docs.values()].some((s) => s.running)) await Promise.allSettled([...this.docs.values()].map((s) => s.running).filter(Boolean)); }

  /** Lets lapsed questions go (14 days), without a message. Returns how many. */
  sweep() {
    let n = 0;
    for (const root of this.engine.store.awaitingThreads()) {
      if (this.harness.now() - root.awaiting.at > LIMITS.waitDays * DAY) { this.engine.setAwaiting(root.id, null); n++; }
    }
    for (const root of this.engine.store.waitingThreads()) {
      if (this.harness.now() - root.varroWaiting.at > LIMITS.waitDays * DAY) { this.engine.setVarroWaiting(root.id, null); n++; }
    }
    return n;
  }
}

const isVarro = (p) => p.author === VARRO_ID;
