// Varro as the engine sees it (design 4.4): who may call it, one job per document that takes every request waiting, the ask flow, and the
// refresh of its own proposals. The engine reaches it only through `wants` and `request`; it reaches the engine only through the calls
// the pipeline makes (read the page and thread, propose and reply as Varro, set the waiting mark). It holds no route to accept, share,
// the page's policy or a workspace's switch.
import { retiringSoon } from './config.js';
import { Pipeline, LIMITS } from './pipeline.js';
import { regenerateVarro } from './refresh.js';
import { VARRO_ID, isVarroName } from './switch.js';

const DAY = 86_400_000;

export class VarroService {
  constructor({ engine, harness, pipeline = null, log = (m) => console.error(m) }) {
    Object.assign(this, { engine, harness, log });
    this.pipeline = pipeline ?? new Pipeline({ engine, harness, log });
    this.docs = new Map(); // docId -> { waiting: [{commentId, threadId, requester}], running: Promise|null }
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

  /** The comment is a call for Varro: it tags it, answers its question, or follows up where Varro has a proposal open. */
  wants(doc, c) {
    const { engine, harness } = this;
    if (!harness.enabled || !engine.varroAllowed(doc)) return false;
    if (c.mentions.some(isVarroName)) return true;
    const root = c.threadId === c.id ? null : engine.store.getComment(c.threadId);
    if (!root) return false;
    if (root.awaiting) {
      if (harness.now() - root.awaiting.at > LIMITS.waitDays * DAY) { engine.setAwaiting(root.id, null); return false; } // lapses without a message
      return true;
    }
    return engine.listProposals(doc.id).some((p) => p.author === VARRO_ID && engine._threadsOf(p).includes(root.id));
  }

  /** Queues the request on its document. A request that finds a job running waits for the next job. Resolves when its job ends. */
  request(docId, commentId) {
    const c = this.engine.store.getComment(commentId);
    if (!c) return Promise.resolve();
    const st = this.docs.get(docId) ?? { waiting: [], running: null };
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
        try {
          for (const it of items) this.engine.setAwaiting(it.threadId, null); // a reply resumes Varro: the mark goes, the count of questions stays
          await this.pipeline.run({ docId, items });
        } catch (e) { this.log(`varro: a job failed (${e?.name ?? 'error'})`); } finally { this._release(); }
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
    return n;
  }
}

const isVarro = (p) => p.author === VARRO_ID;
