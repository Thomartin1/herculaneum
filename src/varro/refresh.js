// Refreshing a stale proposal of Varro's (design 3.8). The engine calls this as its regenerator for proposals Varro wrote. It goes to the
// small model first, escalates once like an edit, counts against the page's cap, and happens at most 3 times a day per proposal: after that
// the proposal waits for a person (the engine shows the error it is given).
import { z } from 'zod';
import { ROUTING } from './config.js';
import { asData } from './data.js';
import { REFRESH_SYSTEM, REFRESH_VERSION, REPAIR } from './prompts.js';
import { ProviderError } from './provider.js';
import { issuesOf, jsonSchemaOf } from './schemas.js';
import { opProblem, scriptProblem, stringBytes, visualOpProblem } from './validator.js';
import { figureChangeProblem } from './visuals/index.js';
import { figuresIn } from './visuals/guard.js';
import { placeholders } from './page.js';
import { refusal } from '../scan.js';

const REFRESH = z.object({ obsolete: z.string().max(200).nullable(), items: z.array(z.object({ item: z.number().int().min(0), ops: z.array(z.record(z.string(), z.unknown())).min(1).max(50).nullable() }).strict()).max(6) }).strict();

export async function regenerateVarro({ engine, harness }, { proposal, staleItemNumbers, blocks }) {
  if (!engine.varroMay(proposal.docId, proposal.requester)) throw new Error('Varro may no longer work on this page for the person who asked; the revision waits for a person');
  if (!harness.allowRefresh(proposal.id)) throw new Error('Varro has already refreshed this revision three times today; it waits for a person');
  const doc = engine.doc(proposal.docId);
  const thread = proposal.items?.[0]?.threadId ?? proposal.threadId ?? null;
  const gate = harness.beginRequest({ docId: proposal.docId, workspaceId: doc.workspaceId, requester: proposal.requester, threadId: thread, jobId: `refresh-${proposal.id}`, stillAllowed: () => engine.varroMay(proposal.docId, proposal.requester) });
  if (!gate.ok) throw new Error(`Varro could not refresh this revision (${gate.layer})`);
  if (!proposal.items) throw new Error('only a revision with items can be refreshed by Varro');
  const body = [
    `Stale item numbers: ${JSON.stringify(staleItemNumbers)}.`,
    asData('revision', { unit: proposal.unit ?? '' }, JSON.stringify({ intent: proposal.intent, items: proposal.items.map((it) => ({ ...it, ops: it.ops?.map((op) => mapHtml(op, placeholders)) })) })).text,
    asData('page', { part: 'current blocks' }, JSON.stringify(blocks, (k, v) => (typeof v === 'string' ? placeholders(v) : v))).text,
  ].join('\n');
  const route = ROUTING.refresh;
  const messages = [{ role: 'user', content: body }];
  let model = route.model, reasoning = route.reasoning, error = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await gate.request.complete({ step: attempt ? 'refresh.retry' : 'refresh', promptVersion: REFRESH_VERSION, model, reasoning, system: REFRESH_SYSTEM, messages, schema: jsonSchemaOf('refresh', REFRESH, { strict: false }), maxTokens: 6000, timeoutMs: 60_000, cacheKey: `varro:${proposal.docId}` });
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === 'bad-output') || attempt) throw e;
      error = 'your answer was not valid JSON';
    }
    if (res) {
      const p = REFRESH.safeParse(res.json);
      if (p.success) {
        // The figures the revision already holds were drawn by the server; a refreshed op may carry them as they are and nothing else.
        const held = heldFigures(proposal), byRef = heldByRef(proposal);
        let unknown = null;
        // The model saw each held figure as a placeholder; it goes back in as the server's own markup, and a placeholder for a figure the revision does not hold is refused.
        for (const i of p.data.items) i.ops = i.ops?.map((op) => mapHtml(op, (h) => h.replace(PLACEHOLDER_FIGURE, (m, ref) => byRef.get(ref) ?? (unknown ??= ref, m))));
        let bad = unknown ? `op html holds a placeholder for the figure ${unknown.slice(0, 24)}, which this revision does not hold: a placeholder stands for a figure already in the revision and is written back as it is` : null;
        bad ??= p.data.items.flatMap((i) => i.ops ?? []).map((op, k) => {
          const v = visualOpProblem(op, { rendered: held, request: '' });
          return typeof v === 'string' ? `op ${k + 1}: ${v}` : opProblem(op, k + 1, { own: stringBytes(op) - v });
        }).find(Boolean);
        if (!bad && !p.data.obsolete) bad = await scriptsBreak(engine, proposal, p.data.items, held);
        if (!bad) {
          if (p.data.obsolete) return { obsolete: p.data.obsolete };
          return { itemOps: Object.fromEntries(p.data.items.map((i) => [String(i.item), i.ops])) };
        }
        error = bad;
      } else error = `the answer does not match the schema (${issuesOf(p.error)})`;
      messages.push({ role: 'assistant', content: res.message });
    }
    messages.push({ role: 'user', content: REPAIR(error) });
    ({ model, reasoning } = route.onFailure[0]);
  }
  throw new Error('Varro could not turn the new page into a valid refresh; the revision waits for a person');
}

const PLACEHOLDER_FIGURE = /<figure\b[^>]*>\[visual [a-z-]+ \d+ KB, ref ([a-z][a-z0-9-]*)\][\s\S]*?<\/figure>/g;
/** The op with `fn` applied to every html string it writes. */
const mapHtml = (op, fn) => {
  const out = { ...op };
  if (typeof out.html === 'string') out.html = fn(out.html); else if (Array.isArray(out.html)) out.html = out.html.map((h) => (typeof h === 'string' ? fn(h) : h));
  if (typeof out.replace === 'string') out.replace = fn(out.replace);
  return out;
};
const heldByRef = (proposal) => { const m = new Map(); for (const op of [...(proposal.items ?? []).flatMap((it) => it.ops ?? []), ...(proposal.ops ?? [])]) for (const h of [op.html, op.replace].flat()) if (typeof h === 'string') for (const f of figuresIn(h)) m.set(f.ref, h.slice(f.start, f.end)); return m; };
const heldFigures = (proposal) => new Set(heldByRef(proposal).values());

/** The same refusals and load check as a fresh edit gets, on the refreshed ops (and the items left as they were) against the page as it is now. A script is let through only for an item that already carried one: a refresh never asks a new request's permission. Where the items do not apply to the head at all, the engine's own refresh refuses them. */
async function scriptsBreak(engine, proposal, items, held) {
  const ops = new Map(items.map((i) => [String(i.item), i.ops]));
  const all = proposal.items.map((it, k) => ({ threadId: it.threadId, title: it.title, summary: it.summary, ops: ops.has(String(k)) ? ops.get(String(k)) ?? [] : it.ops ?? [] })).filter((it) => it.ops.length);
  const old = engine._withOps(proposal);
  const args = { docId: proposal.docId, kind: proposal.kind ?? null, unit: proposal.unit };
  const r = engine.dryRunProposal({ ...args, items: all });
  if (!r.ok) return r.refused ? r.message : null;
  for (const it of all) {
    const alone = engine.dryRunProposal({ ...args, items: [it] });
    const hadScript = (old.find((o) => o.threadId === it.threadId)?.ops ?? []).some((op) => /<script/i.test(JSON.stringify(op)));
    const refused = alone.ok ? refusal(alone.before, alone.after, { allowScript: hadScript }) : null;
    if (refused) return refused;
  }
  return figureChangeProblem(r.before, r.after, held) ?? scriptProblem(r.before, r.after);
}
