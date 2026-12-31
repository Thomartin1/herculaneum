// The shapes of the two model answers. zod checks them here; the same shapes, as JSON schemas, are what the provider is asked for.
// Every field is required (a missing value is `null` or an empty list), since a strict JSON schema has no optional fields.
import { z } from 'zod';

const text = (max) => z.string().max(max);

export const TRIAGE = z.object({
  addressee: z.enum(['varro', 'person', 'nobody']),
  source: z.enum(['comment', 'page', 'calculation', 'outside']),
  kind: z.enum(['no-information', 'transform', 'new-information']),
  scope: z.enum(['local', 'global']),
  nature: z.enum(['shape', 'content']),
  clarity: z.enum(['clear', 'guessable', 'unclear']),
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
export const ITEM = z.object({ thread: z.string().min(1).max(40), title: text(120), summary: text(600), ops: z.array(OP).min(1).max(50), sources: z.array(SOURCE) }).strict();
export const REVISION = z.object({ unit: text(120), intent: text(600), kind: z.enum(['restyle', 'typo']).nullable(), items: z.array(ITEM).min(1).max(6) }).strict();

// `apply` is not a shape the model may answer with: only the server applies, and not in this part (design 3.2, 3.7).
export const EDITOR = z.object({
  type: z.enum(['answer', 'ask', 'propose', 'decline']),
  reply: text(2000),
  options: z.array(text(160)).max(3),
  revisions: z.array(REVISION).max(6),
}).strict();

/** The JSON schema a provider is asked to follow. The ops are free-form objects checked by validateShape, so that schema is not strict. */
export const jsonSchemaOf = (name, schema, { strict = true } = {}) => ({ name, schema: z.toJSONSchema(schema), strict });

/** One line saying what is wrong, without echoing the answer's content: it goes back to the model and into the ledger. */
export const issuesOf = (error) => error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`).join('; ');
