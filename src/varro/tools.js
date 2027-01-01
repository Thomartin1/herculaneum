// I1: the editor's tools, behind one registry. A spec is {name, description, inputSchema}, written here and never by a source; a result is
// {text, refs: [{kind, id}], bytes}. Every tool reads as ctx.requester (I2) and only the page the job is on: no tool takes a document id.
import { z } from 'zod';
import { asData } from './data.js';
import { Page } from './page.js';

const id = z.string().min(1).max(40);
const SPECS = [
  { name: 'get_blocks', description: 'The HTML of up to 10 blocks of the page, by block id.', schema: z.object({ ids: z.array(id).min(1).max(10) }).strict() },
  { name: 'get_part_lines', description: 'Numbered lines of a style or script part of the page.', schema: z.object({ id, from: z.number().int().min(1), to: z.number().int().min(1) }).strict() },
  { name: 'search_text', description: 'Blocks of the page whose text holds a word or phrase: block ids and short snippets.', schema: z.object({ query: z.string().min(1).max(200) }).strict() },
  { name: 'get_outline', description: 'Headings and top-level blocks of the page, with block ids.', schema: z.object({ depth: z.number().int().min(0).max(3) }).strict() },
  { name: 'get_neighbours', description: 'A block, its parent, and the blocks before and after it.', schema: z.object({ id }).strict() },
];
const MAX_RESULT = 12_000;

export const toolSpecs = () => SPECS.map((s) => ({ name: s.name, description: s.description, inputSchema: z.toJSONSchema(s.schema) }));

/** ctx = { engine, jobId, itemIds, docId, workspaceId, requester, budget, trace }. */
export function createTools(ctx) {
  const result = (name, text, refs) => {
    const wrapped = asData('result', { tool: name }, text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}…` : text).text;
    return { text: wrapped, refs, bytes: Buffer.byteLength(wrapped) };
  };
  const failure = (message) => ({ text: `error: ${message}`, refs: [], bytes: 0, error: true });
  const run = {
    get_blocks: (page, a) => { const found = a.ids.filter((x) => page.has(x)); return result('get_blocks', a.ids.map((x) => (page.has(x) ? page.block(x) : `[no block ${x}]`)).join('\n'), found.map((x) => ({ kind: 'block', id: x }))); },
    get_part_lines: (page, a) => { const r = page.partLines(a.id, a.from, a.to); return r ? result('get_part_lines', `${r.total} lines\n${r.lines.join('\n')}`, [{ kind: 'block', id: a.id }]) : failure(`no style or script part ${a.id}`); },
    search_text: (page, a) => { const r = page.search(a.query); return result('search_text', r.length ? r.map((x) => `${x.id} <${x.tag}> ${x.snippet}`).join('\n') : 'no match', r.map((x) => ({ kind: 'block', id: x.id }))); },
    get_outline: (page, a) => { const o = page.outline({ depth: a.depth }); return result('get_outline', `${o.rows.map((x) => `${'  '.repeat(x.depth)}${x.id} <${x.tag}> ${x.text}`).join('\n')}${o.more ? `\n… ${o.more} more` : ''}`, o.rows.map((x) => ({ kind: 'block', id: x.id }))); },
    get_neighbours: (page, a) => { const r = page.neighbours(a.id); if (!r) return failure(`no block ${a.id}`); return result('get_neighbours', JSON.stringify(r), [r.block, r.parent, r.previous, r.next].filter(Boolean).map((x) => ({ kind: 'block', id: x.id }))); },
  };
  return {
    list: toolSpecs,
    /** Never throws: an unknown tool, bad arguments or a lost right is an error result, which the caller counts like any other call. */
    call(name, args) {
      const spec = SPECS.find((s) => s.name === name);
      if (!spec) return failure(`no tool named ${String(name).slice(0, 40)}`);
      const parsed = spec.schema.safeParse(args);
      if (!parsed.success) return failure(`bad arguments for ${name}`);
      const doc = ctx.engine.doc(ctx.docId);
      // The right to read is checked at every call: a requester who lost it since the job began gets nothing.
      if (!doc || !ctx.engine.canRead(doc, ctx.requester)) return failure('you may not read this page');
      const out = run[name](new Page(doc.html), parsed.data);
      ctx.trace?.({ tool: name, bytes: out.bytes, outcome: out.error ? 'error' : 'ok' });
      return out;
    },
  };
}
