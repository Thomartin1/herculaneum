// From the editor's answer to an answer whose ops hold finished figures. The editor writes an empty shell, <figure data-herc-visual="ref"></figure>, in an
// op's html and a spec under the same ref; this fills each shell with the figure the server draws. It runs before the validator, so everything the
// validator reads (sizes, dry run, scripts) reads the real markup. Anything the model wrote inside a figure is thrown away: only the shell counts.
import { parseFragment } from 'parse5';
import { figuresIn, guardFigureHtml, strayProblem } from './guard.js';
import { drawFigure } from './figure.js';
import { parseSpec } from './specs.js';
import { askForNumbers, missingValues } from './datacheck.js';

export const LIMITS = { visualsPerAnswer: 4 };
const htmlOf = (op) => (typeof op.html === 'string' ? [op.html] : Array.isArray(op.html) ? op.html.filter((h) => typeof h === 'string') : []);

/** The text a reader of `html` would see, one line per text node. */
export function htmlTexts(html) {
  const out = [];
  const visit = (n) => { if (n.nodeName === '#text') out.push(n.value); for (const c of n.childNodes ?? []) visit(c); if (n.content) visit(n.content); };
  visit(parseFragment(String(html)));
  return out.join('\n');
}

/** Library syntax as page text (Mermaid's keywords are lowercase or camelCase: a heading that reads Timeline or Pie is a heading)  is never what a reader should see (HERC-309: four of four review proposals wrote it that way). */
const RAW = [
  /^\s*(?:graph|flowchart)\s+(?:TB|TD|BT|RL|LR)\b/m,
  /^\s*(?:sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|journey|pie(?:\s+showData)?|mindmap|quadrantChart|xychart(?:-beta)?|gitGraph|sankey-beta|block-beta|C4Context)\s*$/m,
  /^\s*timeline\s*$/m,
  /```\s*mermaid/i, /<pre[^>]*class="[^"]*\bmermaid\b/i, /<(?:div|pre|code)[^>]*class="[^"]*\b(?:vega|vega-lite)\b/i,
  /"\$schema"\s*:\s*"https?:\/\/vega\.github\.io/i, /"mark"\s*:\s*[{"][\s\S]{0,200}"encoding"\s*:/,
];
export const rawSyntaxProblem = (text) => (RAW.some((r) => r.test(text)) ? 'this is chart or diagram library syntax (Mermaid or Vega) written as page text: describe the visual in "visuals" and leave an empty <figure data-herc-visual="ref"></figure> shell in the op instead' : null);

/**
 * answer: the editor's answer (EDITOR shape, wire ops already turned back). page: the page's html. requests: Map(thread → request text).
 * Returns { ok: true, answer, drawn: [{ ref, kind, animated, html }] } | { ok: false, error } | { ok: false, asks: Map(thread → question) }. threads: the comment threads of this job, when known.
 * The answer is never changed when nothing in it is a visual.
 */
export async function fillVisuals({ answer, page, requests = new Map(), renderer, takenRefs = [], threads = null }) {
  const visuals = answer.visuals ?? [];
  const items = answer.type === 'propose' ? answer.revisions.flatMap((r) => r.items) : [];
  const shells = [];
  for (const it of items) for (const [oi, op] of it.ops.entries()) for (const [hi, h] of htmlOf(op).entries()) {
    for (const f of figuresIn(h)) shells.push({ it, op, oi, hi, h, ...f, empty: !(f.node.childNodes ?? []).length });
    const stray = strayProblem(h);
    if (stray) return { ok: false, error: `op html holds an svg the guard refuses: ${stray}` };
  }
  if (!visuals.length && !shells.length) return { ok: true, answer, drawn: [] };
  if (answer.type !== 'propose') return visuals.length ? { ok: false, error: 'visuals go with a propose answer whose ops hold their shells' } : { ok: true, answer, drawn: [] };
  if (visuals.length > LIMITS.visualsPerAnswer) return { ok: false, error: `more than ${LIMITS.visualsPerAnswer} visuals in one answer` };
  // A shell in an item of no request of this job could not be asked about or attributed: the editor must repair it.
  if (threads) for (const it of items) if (!threads.includes(it.thread)) return { ok: false, error: `item for ${String(it.thread).slice(0, 20)}: no such request in this job` };
  const byRef = new Map();
  for (const v of visuals) { if (byRef.has(v.ref)) return { ok: false, error: `two visuals share the ref ${v.ref}` }; byRef.set(v.ref, v); }
  for (const sh of shells) {
    if (!sh.empty) return { ok: false, error: `the figure ${sh.ref.slice(0, 24)} in an op is not an empty shell: write <figure data-herc-visual="ref"></figure> and nothing inside it` };
    if (!byRef.has(sh.ref)) return { ok: false, error: `the shell ${sh.ref.slice(0, 24)} has no entry in "visuals"` };
  }
  for (const ref of byRef.keys()) {
    const n = shells.filter((s) => s.ref === ref).length;
    if (n !== 1) return { ok: false, error: n ? `the ref ${ref} has ${n} shells: one each` : `the visual ${ref} has no shell in any op` };
  }
  // The refs already on the page, and in proposals still open, keep their figures: a new one of the same name is drawn under the next free name.
  const taken = new Set([...figuresIn(page).map((f) => f.ref), ...takenRefs]);
  const finalRef = (ref) => { let r = ref, k = 2; while (taken.has(r)) r = `${ref.slice(0, 20)}-${k++}`; taken.add(r); return r; };
  const drawn = [], edits = new Map();
  const missing = new Map(); // thread → the plotted values it lacks
  const parsed = new Map();
  for (const [ref, v] of byRef) {
    const p = parseSpec(v.spec);
    if (!p.ok) return { ok: false, error: `visual ${ref}: ${p.error}` };
    parsed.set(ref, p.spec);
    if (p.spec.family === 'chart') {
      const sh = shells.find((s) => s.ref === ref);
      const lacks = missingValues(p.spec, { page, request: requests.get(sh.it.thread) });
      if (lacks.length) missing.set(sh.it.thread, [...(missing.get(sh.it.thread) ?? []), ...lacks]);
    }
  }
  // Each request is asked only about its own chart: another person's request in the same job goes on.
  if (missing.size) return { ok: false, asks: new Map([...missing].map(([thread, m]) => [thread, askForNumbers(m)])) };
  for (const [ref, spec] of parsed) {
    const fin = finalRef(ref);
    const r = await drawFigure({ ref: fin, spec, page, renderer });
    if (!r.ok) return { ok: false, error: `visual ${ref}: ${r.error}` };
    const bad = guardFigureHtml(r.html, fin);
    if (bad) return { ok: false, error: `visual ${ref}: the drawing was refused by the visual guard (${bad})` };
    drawn.push({ ref: fin, kind: spec.kind, animated: !!spec.steps, html: r.html });
    const sh = shells.find((s) => s.ref === ref);
    (edits.get(sh.op) ?? edits.set(sh.op, []).get(sh.op)).push({ hi: sh.hi, start: sh.start, end: sh.end, html: r.html });
  }
  const out = structuredClone(answer);
  const items2 = out.revisions.flatMap((r) => r.items);
  items.forEach((it, ii) => it.ops.forEach((op, oi) => {
    const list = edits.get(op);
    if (!list) return;
    const target = items2[ii].ops[oi];
    const parts = typeof op.html === 'string' ? [op.html] : [...op.html];
    for (const e of list.sort((a, b) => b.start - a.start)) parts[e.hi] = parts[e.hi].slice(0, e.start) + e.html + parts[e.hi].slice(e.end);
    target.html = typeof op.html === 'string' ? parts[0] : parts;
  }));
  out.visuals = [];
  return { ok: true, answer: out, drawn };
}

const plain = (h) => h.replace(/ data-b="[^"]*"/g, '');
/**
 * After an edit is applied: every figure on the page must be one drawn in this answer or one the page already held, byte for byte (the engine's data-b
 * numbers aside). A transform, an op on a figure's inner blocks or a refreshed op can otherwise change a drawn value that no data check read.
 */
export function figureChangeProblem(before, after, rendered = new Set()) {
  if (!String(after).includes('data-herc-visual')) return null;
  const ok = new Set([...rendered].map(plain));
  for (const f of figuresIn(before)) ok.add(plain(before.slice(f.start, f.end)));
  for (const f of figuresIn(after)) if (!ok.has(plain(after.slice(f.start, f.end)))) return 'a drawn figure would change without being drawn again: only the server draws a figure, so change a visual by writing a new one (an empty shell and a spec in "visuals") and deleting the old figure';
  return null;
}
