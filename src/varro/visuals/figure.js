// The figure a visual becomes: the library's drawing, a title and description the server writes, one scoped stylesheet, the pause control of an
// animation, and the text version (a data table, a steps list) every visual carries. Nothing the model wrote reaches this markup except words
// specs.js already limited to plain text, which are escaped here all the same.
import { serializeOuter } from 'parse5';
import { chartSpec, chartLayouts, tableOf, rowsOf, valueText, meanOf, signed } from './chart.js';
import { mermaidSource, mermaidTheme, outlineOf, nid, directionsOf, MERMAID_CONFIG } from './diagram.js';
import { themeOf } from './palette.js';
import { render } from './pool.js';
import { prepare, repairFills, walk, chartStepMatcher, diagramStepMatcher, layoutProblem, contrastProblem, attr, setAttr, kids } from './svg.js';
import { parseFragment } from 'parse5';
import { KIND_NAMES } from './names.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const kindName = (spec) => KIND_NAMES[spec.kind];
const STEP_S = 2.6, HOLD = 2.2;

/** The description the server writes from the spec: what kind, what it shows, its extremes. */
export function describe(spec) {
  const name = kindName(spec);
  const steps = spec.steps ? ` It animates in ${spec.steps.length} steps and rests on its final state.` : '';
  if (spec.family === 'diagram') return `${name} titled ${spec.title}. ${outlineOf(spec).slice(0, 6).join('; ')}${outlineOf(spec).length > 6 ? `; and ${outlineOf(spec).length - 6} more` : ''}.${steps}`;
  const { rows, whole } = rowsOf(spec);
  const hi = rows.reduce((a, b) => (b.y > a.y ? b : a)), lo = rows.reduce((a, b) => (b.y < a.y ? b : a));
  const ext = rows.length > 1 ? ` Highest: ${hi.label}${spec.series.length > 1 ? ` (${hi.series})` : ''}, ${hi.value}. Lowest: ${lo.label}${spec.series.length > 1 ? ` (${lo.series})` : ''}, ${lo.value}.` : '';
  const ys = spec.series[0].points.map((p) => p.y);
  const derived = spec.show === 'mean' ? ` Mean: ${valueText(meanOf(ys), spec.unit)}.` : spec.show === 'difference' && ys.length > 1 ? ` Change from ${spec.series[0].points[0].label} to ${spec.series[0].points.at(-1).label}: ${signed(ys.at(-1) - ys[0], spec.unit)}.` : '';
  const total = spec.kind === 'donut' ? ` The slices add up to ${valueText(whole, spec.unit)}.` : '';
  return `${name} titled ${spec.title}. ${rows.length} value${rows.length === 1 ? '' : 's'} in ${spec.series.length} series.${ext}${total}${derived}${steps}`;
}

/** The three rules that hide the pause control's own parts: the checkbox, and the label that is not showing. changes.js leaves exactly these out of the hidden-text reading. */
export const pauseRules = (ref) => {
  const S = `figure[data-herc-visual="${ref}"]`;
  return [`${S} .hv-pausebox{opacity:0;width:1px;height:1px;margin:0}`, `${S} .hv-pausebox:not(:checked) ~ .hv-pause .hv-on{display:none}`, `${S} .hv-pausebox:checked ~ .hv-pause .hv-off{display:none}`];
};
/** The pause control of an animated figure, its ids starting with `prefix`. */
export const pauseControl = (prefix) => `<input type="checkbox" class="hv-pausebox" id="${prefix}pause"><label class="hv-pause" for="${prefix}pause"><span class="hv-off">Pause</span><span class="hv-on">Paused: press to play</span></label>`;

/** The stylesheet, every rule scoped to the figure. Motion exists only inside the no-preference query, so the resting figure shows its final state. */
export function stylesheet(ref, spec, theme, width) {
  const S = `figure[data-herc-visual="${ref}"]`;
  const css = [];
  const rule = (sel, body) => css.push(`${sel}{${body}}`);
  const mono = 'font:13px/1.45 Arial,Helvetica,sans-serif';
  rule(S, `margin:1.5em 0;padding:${theme.panel ? '12px' : '0'};${theme.panel ? `background:${theme.bg};border-radius:6px;` : ''}color:${theme.ink};${mono}`);
  rule(`${S} svg`, `display:block;width:100%;max-width:${Math.ceil(width)}px;height:auto;margin:0 auto`);
  rule(`${S} figcaption`, `margin-top:.5em;color:${theme.ink};${mono}`);
  css.push(pauseRules(ref)[0]);
  rule(`${S} .hv-pause`, `display:inline-block;margin:.5em 4px;padding:.25em .7em;border:1px solid ${theme.muted};border-radius:4px;color:${theme.ink};cursor:pointer;${mono}`);
  rule(`${S} .hv-pausebox:focus-visible ~ .hv-pause`, `outline:2px solid ${theme.edge};outline-offset:2px`);
  css.push(pauseRules(ref)[1]);
  css.push(pauseRules(ref)[2]);
  rule(`${S} .hv-steps`, `margin:.5em 0 0 1.4em;padding:0;color:${theme.ink};${mono}`);
  rule(`${S} details`, `margin:.6em 4px 4px;color:${theme.ink};${mono}`);
  rule(`${S} table`, `border-collapse:collapse;margin-top:.4em;color:${theme.ink};${mono}`);
  rule(`${S} th, ${S} td`, `border:1px solid ${theme.muted};padding:.2em .6em;text-align:left`);
  if (spec.steps) {
    const n = spec.steps.length, total = n * STEP_S + HOLD;
    const at = (i) => ((i * STEP_S) / total) * 100;
    const inner = [];
    const ks = [];
    spec.steps.forEach((_, i) => {
      const a = at(i), b = Math.min(a + 2, 97);
      inner.push(`${S} .hv-s${i}{animation:hv-${ref}-k${i} ${total}s linear infinite}`);
      ks.push(`@keyframes hv-${ref}-k${i}{0%,${a.toFixed(2)}%{opacity:.18}${b.toFixed(2)}%,96%{opacity:1}100%{opacity:.18}}`);
      inner.push(`${S} .hv-steps li:nth-child(${i + 1}){animation:hv-${ref}-l${i} ${total}s linear infinite}`);
      const e = i === n - 1 ? 100 : at(i + 1);
      ks.push(`@keyframes hv-${ref}-l${i}{0%,${Math.max(0, a - 0.01).toFixed(2)}%{font-weight:normal;color:${theme.muted}}${a.toFixed(2)}%,${Math.max(a, e - 0.01).toFixed(2)}%{font-weight:bold;color:${theme.ink}}${e.toFixed(2)}%,100%{font-weight:normal;color:${theme.muted}}}`);
    });
    inner.push(`${S} .hv-pausebox:checked ~ *,${S} .hv-pausebox:checked ~ svg *,${S} .hv-pausebox:checked ~ .hv-steps li{animation-play-state:paused}`);
    css.push(`@media (prefers-reduced-motion: no-preference){${inner.join('')}${ks.join('')}}`);
  }
  return css.join('\n');
}

const cell = (tag, v) => `<${tag}>${esc(v)}</${tag}>`;
function tableHtml(t) {
  return `<table><thead><tr>${t.head.map((h) => cell('th', h)).join('')}</tr></thead><tbody>${t.body.map((r) => `<tr>${r.map((v, i) => cell(i ? 'td' : 'th', v)).join('')}</tr>`).join('')}</tbody>${t.foot ? `<tfoot><tr>${t.foot.map((v) => cell('th', v)).join('')}</tr></tfoot>` : ''}</table>`;
}

/**
 * Draws one spec. page: the page's HTML (its background sets the colours). Returns { ok: true, html } or { ok: false, error }.
 * The error says what to change in the spec; it goes back to the editor.
 */
export async function drawFigure({ ref, spec, page, renderer = render }) {
  const theme = themeOf(page);
  const prefix = `hv-${ref}-`;
  const ids = spec.family === 'diagram' ? nid(spec) : null;
  const tagger = spec.steps ? (spec.family === 'chart' ? chartStepMatcher(spec) : diagramStepMatcher(spec, ids)) : null;
  // Each layout (chartLayouts, directionsOf) is drawn in turn until one passes the layout check; only the last one's problem goes back to the editor.
  const layouts = spec.family === 'chart' ? chartLayouts(spec) : directionsOf(spec);
  let prep, problem;
  for (const layout of layouts) {
    let raw;
    try {
      raw = spec.family === 'chart'
        ? await renderer({ job: 'chart', spec: chartSpec(spec, theme, layout) })
        : await renderer({ job: 'diagram', source: mermaidSource(spec, layout), domId: `${prefix}m`, theme: mermaidTheme(theme), font: 'Arial, Helvetica, sans-serif', config: MERMAID_CONFIG });
    } catch (e) { return { ok: false, error: `the ${kindName(spec).toLowerCase()} could not be drawn (${String(e.message).slice(0, 120)}): simplify it` }; }
    prep = prepare(raw.svg, { prefix, tagger });
    if (!prep.ok) return { ok: false, error: prep.error };
    // Mermaid draws a timeline's guide lines in the colour of the text on its boxes, which is the opposite of the page's: they take the axis colour.
    if (spec.kind === 'timeline') for (const n of walk(prep.root)) for (const k of ['stroke', 'fill']) if (['line', 'path'].includes(n.tagName) && (attr(n, k) ?? '').toLowerCase() === theme.label) setAttr(n, k, theme.muted);
    if (spec.family === 'diagram') repairFills(prep.root);
    problem = layoutProblem(prep.root, prep.box);
    if (!problem) break;
  }
  problem ??= contrastProblem(prep.root, theme);
  if (problem) return { ok: false, error: `the ${kindName(spec).toLowerCase()} was not drawn: ${problem}` };
  if (spec.steps) {
    const lit = new Set();
    const scan = (n) => { for (const c of /hv-s(\d+)/g[Symbol.matchAll]((attr(n, 'class') ?? '')) ) lit.add(Number(c[1])); for (const k of kids(n)) scan(k); };
    scan(prep.root);
    const missing = spec.steps.findIndex((_, i) => !lit.has(i));
    if (missing >= 0) return { ok: false, error: `step ${missing + 1} lights nothing in the drawing: its targets must name a series, a label, or a node id that is drawn` };
  }
  const [, , vw, vh] = prep.box;
  const svg = prep.root;
  setAttr(svg, 'role', 'img'); setAttr(svg, 'aria-labelledby', `${prefix}t ${prefix}d`); setAttr(svg, 'focusable', 'false');
  const head = parseFragment(`<title id="${prefix}t">${esc(spec.title)}</title><desc id="${prefix}d">${esc(describe(spec))}</desc>`);
  svg.childNodes.unshift(...head.childNodes.map((c) => Object.assign(c, { parentNode: svg })));
  const cap = spec.title;
  const steps = spec.steps ? `<ol class="hv-steps">${spec.steps.map((s) => `<li>${esc(s.caption)}</li>`).join('')}</ol>` : '';
  const pause = spec.steps ? pauseControl(prefix) : '';
  const text = spec.family === 'chart' ? tableHtml(tableOf(spec)) : `<ul>${outlineOf(spec).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
  const json = JSON.stringify(spec);
  const html = `<figure class="hv" style="contain:paint" data-herc-visual="${ref}" data-herc-kind="${spec.kind}" data-herc-spec="${esc(json)}"><style>${stylesheet(ref, spec, theme, Math.min(vw, 720))}</style>${pause}${serializeOuter(svg)}<figcaption>${esc(cap)}</figcaption>${steps}<details><summary>${spec.family === 'chart' ? 'Data table' : 'As text'}</summary>${text}</details></figure>`;
  return { ok: true, html, theme: { panel: theme.panel, dark: theme.dark } };
}
