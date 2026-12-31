// Refreshing a stale proposal of Varro's (design 3.8). The engine calls this as its regenerator for proposals Varro wrote. It goes to the
// small model first, escalates once like an edit, counts against the page's cap, and happens at most 3 times a day per proposal: after that
// the proposal waits for a person (the engine shows the error it is given).
import { z } from 'zod';
import { ROUTING } from './config.js';
import { asData } from './data.js';
import { REFRESH_SYSTEM, REFRESH_VERSION, REPAIR } from './prompts.js';
import { ProviderError } from './provider.js';
import { issuesOf, jsonSchemaOf } from './schemas.js';
import { opProblem, scriptProblem } from './validator.js';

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
    asData('revision', { unit: proposal.unit ?? '' }, JSON.stringify({ intent: proposal.intent, items: proposal.items })).text,
    asData('page', { part: 'current blocks' }, JSON.stringify(blocks)).text,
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
        let bad = p.data.items.flatMap((i) => i.ops ?? []).map((op, k) => opProblem(op, k + 1)).find(Boolean);
        if (!bad && !p.data.obsolete) bad = await scriptsBreak(engine, proposal, p.data.items);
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

/** The same load check as a fresh edit gets, on the refreshed ops (and the items left as they were) against the page as it is now. Where the items do not apply to the head at all, the engine's own refresh refuses them. */
async function scriptsBreak(engine, proposal, items) {
  const ops = new Map(items.map((i) => [String(i.item), i.ops]));
  const r = engine.dryRunProposal({ docId: proposal.docId, kind: proposal.kind ?? null, unit: proposal.unit, items: proposal.items.map((it, k) => ({ threadId: it.threadId, title: it.title, summary: it.summary, ops: ops.has(String(k)) ? ops.get(String(k)) ?? [] : it.ops ?? [] })).filter((it) => it.ops.length) });
  return r.ok ? scriptProblem(r.before, r.after) : null;
}
