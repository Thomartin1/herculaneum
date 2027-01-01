// The validator (design 4.2 step 4). No model. It decides whether the editor's answer may be handed to the engine at all, and its message
// is what goes back to the editor once (the repair). It reads shapes and sizes, never the meaning of the words.
import vm from 'node:vm';
import { parse } from 'parse5';
import { getAttr } from '../blocks.js';
import { EDITOR, issuesOf } from './schemas.js';
import { loadProblem } from './loadcheck.js';

const PLACEHOLDER = /\[(image|file) \d+ KB\]/;
export const LIMITS = { opsPerAnswer: 50, htmlPerOp: 20_000, bytesInAll: 60_000 };

// The fields each op may carry: the model writes none of the engine's own (`expect`, `keepIds`, `meta`). `rewrite` is refused outright.
const POSITION = ['after', 'appendTo', 'prependTo'];
const FIELDS = {
  replace: ['block', 'html'], patch: ['block', 'find', 'replace'], attr: ['block', 'set', 'remove'], insert: ['html', ...POSITION], delete: ['block'],
  move: ['block', ...POSITION], split: ['block', 'html'], merge: ['block', 'absorb', 'html'], transform: ['find', 'replace', 'scope'],
};

const stringBytes = (v) => (typeof v === 'string' ? Buffer.byteLength(v) : Array.isArray(v) ? v.reduce((n, x) => n + stringBytes(x), 0) : v && typeof v === 'object' ? Object.values(v).reduce((n, x) => n + stringBytes(x), 0) : 0);

/** The reason an op may not be proposed, or null. */
export function opProblem(op, at) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return `op ${at}: not an object`;
  if (op.op === 'rewrite') return `op ${at}: a whole-page rewrite is not allowed; propose per-part revisions instead`;
  const allowed = FIELDS[op.op];
  if (!allowed) return `op ${at}: unknown op ${String(op.op).slice(0, 20)}`;
  const extra = Object.keys(op).filter((k) => k !== 'op' && !allowed.includes(k));
  if (extra.length) return `op ${at} (${op.op}): fields not allowed: ${extra.slice(0, 3).join(', ')}`;
  if (stringBytes(op) > LIMITS.htmlPerOp) return `op ${at}: more than ${LIMITS.htmlPerOp / 1000} KB`;
  return null;
}

/** Scripts a browser would run as classic code: no src, no module, importmap or data type. Keyed by block id. */
function classicScripts(html) {
  const out = new Map();
  const visit = (n) => {
    if (n.tagName === 'script' && getAttr(n, 'src') === undefined && /^(|text\/javascript|application\/javascript|text\/ecmascript)$/i.test(getAttr(n, 'type') ?? '')) {
      out.set(getAttr(n, 'data-b') ?? `n${out.size}`, (n.childNodes ?? []).map((c) => c.value ?? '').join(''));
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/**
 * Every classic script the edit changed or added must parse (`vm.Script` only parses, never runs), and the page's scripts, run once in the contained
 * engine as the page loads, must raise no error they did not raise before the edit. Parsing alone let `$$` be used above its declaration through.
 * A module script is neither parsed nor run here.
 */
export async function scriptProblem(before, after) {
  const was = classicScripts(before), now = classicScripts(after);
  // Removing a script or moving one is a change too: it can leave a later script without the names it uses.
  const order = (m) => JSON.stringify([...m]);
  let changed = order(was) !== order(now);
  for (const [id, code] of now) {
    if (was.get(id) === code) continue;
    try { new vm.Script(code, { filename: 'varro-script' }); } catch (e) { return `the script ${id} no longer parses: ${String(e.message).slice(0, 120)}`; }
  }
  return changed ? loadProblem([...was.values()], [...now.values()]) : null;
}

/**
 * answer: what the model returned. `threads`: the comment threads of this job's items. Returns { ok: true, answer } or { ok: false, error }.
 * `engine.dryRunProposal` proves, against the head, that every item applies alone and in every combination.
 */
export async function validateEditorAnswer({ engine, docId, answer, threads }) {
  const parsed = EDITOR.safeParse(answer);
  if (!parsed.success) return { ok: false, error: `the answer does not match the schema (${issuesOf(parsed.error)})` };
  const a = parsed.data;
  const no = (error) => ({ ok: false, error: String(error).slice(0, 500) });
  if (a.type !== 'propose') {
    if (a.revisions.length) return no(`a ${a.type} answer carries no revisions`);
    if (!a.reply.trim()) return no(`a ${a.type} answer needs reply text`);
    return { ok: true, answer: a };
  }
  if (!a.revisions.length) return no('a propose answer needs at least one revision');
  const seen = new Set();
  let ops = 0, bytes = 0, n = 0;
  for (const rev of a.revisions) {
    for (const it of rev.items) {
      if (!threads.includes(it.thread)) return no(`item for ${it.thread.slice(0, 20)}: no such request in this job`);
      if (seen.has(it.thread)) return no(`two items answer ${it.thread}: one item per request`);
      seen.add(it.thread);
      if (it.sources.length) return no('sources must be empty: no passage exists to cite');
      for (const op of it.ops) {
        const bad = opProblem(op, ++n) ?? (PLACEHOLDER.test(JSON.stringify(op)) ? `op ${n}: [image N KB] and [file N KB] stand for embedded files you cannot see; never write them into an edit` : null);
        if (bad) return no(bad);
        ops++; bytes += stringBytes(op);
      }
    }
  }
  if (ops > LIMITS.opsPerAnswer) return no(`more than ${LIMITS.opsPerAnswer} ops in all`);
  if (bytes > LIMITS.bytesInAll) return no(`more than ${LIMITS.bytesInAll / 1000} KB of HTML in all`);
  for (const rev of a.revisions) {
    const r = engine.dryRunProposal({ docId, kind: rev.kind, unit: rev.unit, items: rev.items.map((it) => ({ threadId: it.thread, title: it.title, summary: it.summary, ops: it.ops })) });
    if (!r.ok) return no(r.message);
    const s = await scriptProblem(r.before, r.after);
    if (s) return no(s);
  }
  return { ok: true, answer: a };
}
