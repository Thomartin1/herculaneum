// The specs a visual is drawn from (plan HERC-299, tier 1). The model writes one of these; it never writes SVG, CSS, Mermaid or Vega. Two shapes:
// WIRE_SPEC is the one flat object the strict answer schema can hold (every key present, null or [] when unused); parseSpec turns it into the
// strict per-kind shape below, which is what the renderers, the data check and the stored `data-herc-spec` read.
import { z } from 'zod';

export const CHART_KINDS = ['bar', 'grouped', 'stacked', 'line', 'area', 'scatter', 'donut', 'small-multiples'];
export const DIAGRAM_KINDS = ['flow', 'sequence', 'timeline', 'cycle'];
export const LIMITS = { series: 8, points: 40, totalPoints: 160, nodes: 20, edges: 32, events: 12, steps: 8, targets: 6, title: 100, label: 40, caption: 120, value: 1e12 };

// Plain words only: no markup, no quote, bracket, brace, pipe, backslash, hash or semicolon, so no label can become Mermaid or HTML syntax.
const WORDS = /^[\p{L}\p{N}][\p{L}\p{N} .,:!?%€$£+\-–—/()&'’_=*]*$/u;
const words = (max) => z.string().min(1).max(max).regex(WORDS, 'plain words only (letters, numbers and simple punctuation)');
const ident = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,19}$/, 'an id of letters, digits, - and _');
const num = z.number().finite().min(-LIMITS.value).max(LIMITS.value);

const Point = z.object({ label: words(LIMITS.label), x: num.optional(), y: num }).strict();
const Series = z.object({ name: words(LIMITS.label), points: z.array(Point).min(1).max(LIMITS.points) }).strict();
const Step = z.object({ caption: words(LIMITS.caption), targets: z.array(words(LIMITS.label)).min(1).max(LIMITS.targets) }).strict();
const steps = z.array(Step).min(2).max(LIMITS.steps).optional();
const unitOf = z.string().min(1).max(12).regex(/^[\p{L}\p{Sc}%°/ ]+$/u).optional();

const Chart = z.object({
  family: z.literal('chart'), kind: z.enum(CHART_KINDS), title: words(LIMITS.title),
  xTitle: words(LIMITS.label).optional(), yTitle: words(LIMITS.label).optional(), unit: unitOf,
  panelMark: z.enum(['bar', 'line']).optional(), show: z.enum(['total', 'share', 'difference', 'mean']).optional(),
  series: z.array(Series).min(1).max(LIMITS.series), steps,
}).strict();

const Node = z.object({ id: ident, label: words(LIMITS.label), shape: z.enum(['box', 'round', 'diamond']).optional() }).strict();
const Edge = z.object({ from: ident, to: ident, label: words(LIMITS.label).optional() }).strict();
const Event = z.object({ when: words(LIMITS.label), label: words(LIMITS.label) }).strict();
const Diagram = z.object({
  family: z.literal('diagram'), kind: z.enum(DIAGRAM_KINDS), title: words(LIMITS.title), direction: z.enum(['LR', 'TB']).optional(),
  nodes: z.array(Node).max(LIMITS.nodes).optional(), edges: z.array(Edge).max(LIMITS.edges).optional(), events: z.array(Event).max(LIMITS.events).optional(), steps,
}).strict();

export const SPEC = z.discriminatedUnion('family', [Chart, Diagram]);

const nullable = (t) => t.nullable();
export const WIRE_SPEC = z.object({
  kind: z.enum([...CHART_KINDS, ...DIAGRAM_KINDS]),
  title: z.string().max(LIMITS.title * 2),
  xTitle: nullable(z.string().max(80)), yTitle: nullable(z.string().max(80)), unit: nullable(z.string().max(12)),
  panelMark: nullable(z.enum(['bar', 'line'])), show: nullable(z.enum(['total', 'share', 'difference', 'mean'])), direction: nullable(z.enum(['LR', 'TB'])),
  series: z.array(z.object({ name: z.string().max(80), points: z.array(z.object({ label: z.string().max(80), x: nullable(z.number()), y: z.number() }).strict()).max(LIMITS.points * 2) }).strict()).max(LIMITS.series * 2),
  nodes: z.array(z.object({ id: z.string().max(40), label: z.string().max(80), shape: nullable(z.enum(['box', 'round', 'diamond'])) }).strict()).max(LIMITS.nodes * 2),
  edges: z.array(z.object({ from: z.string().max(40), to: z.string().max(40), label: nullable(z.string().max(80)) }).strict()).max(LIMITS.edges * 2),
  events: z.array(z.object({ when: z.string().max(80), label: z.string().max(80) }).strict()).max(LIMITS.events * 2),
  steps: z.array(z.object({ caption: z.string().max(LIMITS.caption * 2), targets: z.array(z.string().max(80)).max(LIMITS.targets * 2) }).strict()).max(LIMITS.steps * 2),
}).strict();

export const VISUAL = z.object({ ref: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/, 'a ref of lowercase letters, digits and -'), spec: WIRE_SPEC }).strict();

const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
/** The strict per-kind spec from the wire form, or { ok: false, error } naming what is wrong (it goes back to the editor once). */
export function parseSpec(wire) {
  const w = WIRE_SPEC.safeParse(wire);
  if (!w.success) return { ok: false, error: issues(w.error) };
  const s = w.data;
  const steps = s.steps.length ? { steps: s.steps } : {};
  const chart = CHART_KINDS.includes(s.kind);
  const raw = chart
    ? drop({ family: 'chart', kind: s.kind, title: s.title, xTitle: s.xTitle, yTitle: s.yTitle, unit: s.unit, panelMark: s.panelMark, show: s.show, series: s.series.map((x) => ({ name: x.name, points: x.points.map(drop) })), ...steps })
    : drop({ family: 'diagram', kind: s.kind, title: s.title, direction: s.direction, nodes: s.nodes.length ? s.nodes.map(drop) : null, edges: s.edges.length ? s.edges.map(drop) : null, events: s.events.length ? s.events.map(drop) : null, ...steps });
  if (chart && (s.nodes.length || s.edges.length || s.events.length || s.direction)) return { ok: false, error: `a ${s.kind} chart takes series only: leave nodes, edges, events and direction empty` };
  if (!chart && (s.series.length || s.xTitle || s.yTitle || s.unit || s.panelMark || s.show)) return { ok: false, error: `a ${s.kind} diagram takes nodes, edges or events only: leave series, axis titles, unit, panelMark and show empty` };
  const p = SPEC.safeParse(raw);
  if (!p.success) return { ok: false, error: issues(p.error) };
  const problem = relations(p.data);
  return problem ? { ok: false, error: problem } : { ok: true, spec: p.data };
}

const issues = (e) => e.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'spec'}: ${i.message}`).join('; ');
const dup = (xs) => xs.find((x, i) => xs.indexOf(x) !== i);

/** What the shape alone cannot say: the kinds' own rules and that every step names something the visual shows. */
function relations(s) {
  if (s.family === 'chart') {
    const n = s.series.reduce((a, x) => a + x.points.length, 0);
    if (n > LIMITS.totalPoints) return `more than ${LIMITS.totalPoints} points in all`;
    if (dup(s.series.map((x) => x.name))) return `two series are both named ${dup(s.series.map((x) => x.name))}`;
    const one = ['bar', 'donut'].includes(s.kind);
    if (one && s.series.length !== 1) return `a ${s.kind} chart has exactly one series`;
    if (['grouped', 'stacked'].includes(s.kind) && s.series.length < 2) return `a ${s.kind} chart needs two series or more`;
    if (s.kind === 'small-multiples' && s.series.length < 2) return 'small multiples need two series or more, one panel each';
    if (s.kind !== 'small-multiples' && s.panelMark) return 'panelMark is only for small multiples';
    for (const x of s.series) if (dup(x.points.map((p) => p.label))) return `series ${x.name} repeats the label ${dup(x.points.map((p) => p.label))}`;
    if (s.kind === 'scatter') { if (s.series.some((x) => x.points.some((p) => p.x === undefined))) return 'every scatter point needs an x'; }
    else if (s.series.some((x) => x.points.some((p) => p.x !== undefined))) return 'only a scatter chart takes x: give each point a label';
    if (['stacked', 'area', 'donut'].includes(s.kind) && s.series.some((x) => x.points.some((p) => p.y < 0))) return `a ${s.kind} chart takes no negative value`;
    if (s.kind === 'donut' && (s.series[0].points.length < 2 || s.series[0].points.length > 8)) return 'a donut shows 2 to 8 slices';
    if (['grouped', 'stacked'].includes(s.kind)) {
      const first = s.series[0].points.map((p) => p.label).join('\u0000');
      if (s.series.some((x) => x.points.map((p) => p.label).join('\u0000') !== first)) return 'every series of a grouped or stacked chart lists the same labels in the same order';
    }
    if (s.show === 'share' && !['donut', 'stacked', 'bar'].includes(s.kind)) return 'show share is for donut, stacked and bar charts';
    if ((s.show === 'difference' || s.show === 'mean') && (!['bar', 'line', 'area'].includes(s.kind) || s.series.length !== 1)) return 'show difference and show mean are for a bar, line or area chart of one series';
    if (s.show === 'total' && !['stacked', 'grouped', 'bar'].includes(s.kind)) return 'show total is for bar, grouped and stacked charts';
    return stepProblem(s, new Set([...s.series.map((x) => x.name), ...s.series.flatMap((x) => x.points.map((p) => p.label))]));
  }
  if (s.kind === 'timeline') {
    if ((s.events?.length ?? 0) < 2) return 'a timeline needs two events or more';
    if (s.nodes || s.edges) return 'a timeline takes events only';
    return stepProblem(s, new Set(s.events.map((e) => e.when)));
  }
  if (s.events) return `a ${s.kind} diagram takes nodes and edges, not events`;
  const nodes = s.nodes ?? [];
  const ids = nodes.map((x) => x.id);
  if (dup(ids)) return `two nodes share the id ${dup(ids)}`;
  const edges = s.edges ?? [];
  if (edges.some((e) => !ids.includes(e.from) || !ids.includes(e.to))) return 'every edge names the ids of two nodes';
  if (s.kind === 'flow' && (nodes.length < 2 || !edges.length)) return 'a flow needs two nodes or more and an edge';
  if (s.kind === 'cycle') { if (nodes.length < 3 || nodes.length > 8) return 'a cycle has 3 to 8 nodes'; if (edges.length) return 'a cycle takes nodes only: the server closes the ring in order'; }
  if (s.kind === 'sequence') {
    if (nodes.length < 2 || nodes.length > 6) return 'a sequence has 2 to 6 actors (nodes)';
    if (!edges.length || edges.some((e) => !e.label)) return 'a sequence needs messages (edges), each with a label';
  }
  return stepProblem(s, new Set(ids));
}
function stepProblem(s, known) {
  for (const st of s.steps ?? []) for (const t of st.targets) if (!known.has(t)) return `step target ${t} is not in the visual: name ${s.family === 'chart' ? 'a series or a label' : s.kind === 'timeline' ? 'an event\u2019s when' : 'a node id'}`;
  return null;
}
