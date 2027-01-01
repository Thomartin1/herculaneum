// The shapes of the two model answers. zod checks them here; the same shapes, as JSON schemas, are what the provider is asked for.
// Every field is required (a missing value is `null` or an empty list), since a strict JSON schema has no optional fields.
import { z } from 'zod';
import { VISUAL } from './visuals/specs.js';

const text = (max) => z.string().max(max);

export const TRIAGE = z.object({
  addressee: z.enum(['varro', 'person', 'nobody']),
  source: z.enum(['comment', 'page', 'calculation', 'outside']),
  kind: z.enum(['no-information', 'transform', 'new-information']),
  scope: z.enum(['local', 'global']),
  nature: z.enum(['shape', 'content']),
  clarity: z.enum(['clear', 'guessable', 'unclear']),
  // A request for a drawing: none, or the kind the editor gets a reference for (HERC-299). Code, not this label alone, decides a drawing request is in scope.
  visual: z.enum(['none', 'chart', 'diagram', 'animation']).default('none'),
  reasons: z.array(text(200)).max(3),
  targets: z.array(z.string().min(1).max(40)).max(20),
  needsFullPage: z.boolean(),
  needsScript: z.boolean(),
  riskFlags: z.array(text(80)).max(5),
  next: z.enum(['edit', 'answer', 'ask', 'decline']),
  reply: text(600).nullable(),
  options: z.array(text(160)).max(3),
}).strict();

export const SOURCE = z.object({ passage: text(100), quote: text(500) }).strict();
export const OP = z.record(z.string(), z.unknown());
const itemOf = (op) => z.object({ thread: z.string().min(1).max(40), title: text(120), summary: text(600), ops: z.array(op).min(1).max(50), sources: z.array(SOURCE) }).strict();
const revisionOf = (item) => z.object({ unit: text(120), intent: text(600), kind: z.enum(['restyle', 'typo']).nullable(), items: z.array(item).min(1).max(6) }).strict();
// `apply` is not a shape the model may answer with: only the server applies, and not in this part (design 3.2, 3.7).
const editorOf = (revision) => z.object({
  type: z.enum(['answer', 'ask', 'propose', 'decline']),
  reply: text(2000),
  options: z.array(text(160)).max(3),
  revisions: z.array(revision).max(6),
  // The specs the server draws; an op's html names each by an empty shell <figure data-herc-visual="ref">. An answer without the key reads as none.
  visuals: z.array(VISUAL).max(4).default([]),
}).strict();

export const ITEM = itemOf(OP);
export const REVISION = revisionOf(ITEM);
export const EDITOR = editorOf(REVISION);

// The edit call's strict form. A strict JSON schema has no free-form object and no optional key, so an op is one object naming every key an op can
// take, with null for the ones it does not use, and `set` is a list of pairs. fromWire turns an answer in this form back into the ops EDITOR checks.
const nullable = (t) => t.nullable();
export const WIRE_OP = z.object({
  op: z.enum(['replace', 'patch', 'attr', 'insert', 'delete', 'move', 'split', 'merge', 'transform']),
  block: nullable(z.string()), after: nullable(z.string()), appendTo: nullable(z.string()), prependTo: nullable(z.string()),
  html: nullable(z.union([z.string(), z.array(z.string())])),
  find: nullable(z.string()), replace: nullable(z.string()),
  set: nullable(z.array(z.object({ name: z.string(), value: z.string() }).strict())), remove: nullable(z.array(z.string())),
  absorb: nullable(z.array(z.string())),
  scope: nullable(z.object({ within: nullable(z.string()), blocks: nullable(z.array(z.string())) }).strict()),
}).strict();
export const WIRE_EDITOR = editorOf(revisionOf(itemOf(WIRE_OP)));

const dropNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
function fromWireOp(op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return op;
  const out = dropNulls(op);
  if (Array.isArray(out.set)) out.set = Object.fromEntries(out.set.map((p) => [p.name, p.value]));
  if (out.scope && typeof out.scope === 'object') out.scope = dropNulls(out.scope);
  return out;
}
/** The answer with each op of the strict form turned back into the op the validators and the engine read; anything that is not that form is left as it is. */
export function fromWire(answer) {
  if (!answer || !Array.isArray(answer.revisions)) return answer;
  const revisions = answer.revisions.map((r) => (r && Array.isArray(r.items) ? { ...r, items: r.items.map((it) => (it && Array.isArray(it.ops) ? { ...it, ops: it.ops.map(fromWireOp) } : it)) } : r));
  return { ...answer, revisions };
}

/** The JSON schema a provider is asked to follow. The refresh answer carries free-form ops, so its schema is not strict; the edit answer uses WIRE_EDITOR, which is. */
export const jsonSchemaOf = (name, schema, { strict = true } = {}) => ({ name, schema: withoutDefaults(z.toJSONSchema(schema)), strict });
// `default` marks a key optional when the answer is read, which a strict JSON schema does not take: the key stays required there.
const withoutDefaults = (j) => (Array.isArray(j) ? j.map(withoutDefaults) : j && typeof j === 'object' ? Object.fromEntries(Object.entries(j).filter(([k]) => k !== 'default').map(([k, v]) => [k, withoutDefaults(v)])) : j);

/** One line saying what is wrong, without echoing the answer's content: it goes back to the model and into the ledger. */
export const issuesOf = (error) => error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`).join('; ');
