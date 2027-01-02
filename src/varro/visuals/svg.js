// What the renderers hand back is library output: this file makes it ours. It resolves the library's CSS variables to colours, prefixes every id with the
// figure's own, drops the library's stylesheet and background, tags the marks a step lights, and measures the layout and the contrast it finds.
import { parseFragment, serializeOuter } from 'parse5';
import { contrast } from './palette.js';

export const MIN_TEXT = 11;      // px at the page column width
export const COLUMN = 640;       // the width a figure is read at; a wider drawing is scaled down to it
const EM = 0.5;                  // the advance of one character in em the layout check assumes; the diagram worker sizes boxes with a wider 0.56 so they are never tighter than this estimate

const attr = (n, k) => n.attrs?.find((a) => a.name === k)?.value;
const setAttr = (n, k, v) => { const a = n.attrs.find((x) => x.name === k); if (a) a.value = v; else n.attrs.push({ name: k, value: v }); };
const delAttr = (n, k) => { n.attrs = n.attrs.filter((a) => a.name !== k); };
const kids = (n) => n.childNodes ?? [];
const isEl = (n) => typeof n.tagName === 'string';
export function* walk(n) { yield n; for (const c of kids(n)) yield* walk(c); if (n.content) yield* walk(n.content); }
const textOf = (n) => [...walk(n)].filter((x) => x.nodeName === '#text').map((x) => x.value).join('');

// ---- CSS variables -------------------------------------------------------------------------------------------------------------------------
function varEnd(s, i) { let d = 0; for (let j = i; j < s.length; j++) { if (s[j] === '(') d++; else if (s[j] === ')' && !--d) return j; } return -1; }
function declarations(style) {
  const out = new Map();
  let d = 0, from = 0;
  for (let i = 0; i <= style.length; i++) {
    const c = style[i];
    if (c === '(') d++; else if (c === ')') d--;
    else if ((c === ';' && !d) || i === style.length) { const part = style.slice(from, i); from = i + 1; const k = part.indexOf(':'); if (k > 0) out.set(part.slice(0, k).trim(), part.slice(k + 1).trim()); }
  }
  return out;
}
/** `value` with every var(--x, fallback) replaced by what `vars` or its fallback says; null when one cannot be settled. */
function resolve(value, vars, depth = 0) {
  if (depth > 12) return null;
  let s = value;
  for (let guard = 0; guard < 200; guard++) {
    const i = s.indexOf('var(');
    if (i < 0) return s;
    const j = varEnd(s, i + 3);
    if (j < 0) return null;
    const inner = s.slice(i + 4, j);
    let comma = -1, d = 0;
    for (let k = 0; k < inner.length; k++) { if (inner[k] === '(') d++; else if (inner[k] === ')') d--; else if (inner[k] === ',' && !d) { comma = k; break; } }
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? null : inner.slice(comma + 1).trim();
    const v = vars.has(name) ? resolve(vars.get(name), vars, depth + 1) : fallback !== null ? resolve(fallback, vars, depth + 1) : null;
    if (v === null) return null;
    s = s.slice(0, i) + v + s.slice(j + 1);
  }
  return null;
}

// ---- colours ---------------------------------------------------------------------------------------------------------------------------------
const NAMED = { white: [255, 255, 255], black: [0, 0, 0] };
export function colourOf(v) {
  if (v == null) return undefined;
  const s = String(v).trim().toLowerCase();
  if (!s) return undefined;
  if (s === 'none' || s === 'transparent') return null;
  if (NAMED[s]) return NAMED[s];
  let m = /^#([0-9a-f]{3})$/.exec(s); if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s); if (m) return m[2] && parseInt(m[2], 16) < 128 ? null : [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^rgba?\(\s*(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)(?:[ ,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) { const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]); return a < 0.5 ? null : [m[1], m[2], m[3]].map(Number); }
  return undefined;
}
const blend = (fg, bg, a) => fg.map((v, i) => v * a + bg[i] * (1 - a));
const styleProp = (n, k) => { const s = attr(n, 'style'); return s ? declarations(s).get(k) : undefined; };
const prop = (n, k) => styleProp(n, k) ?? attr(n, k);
const inherited = (n, k) => { for (let p = n; p && isEl(p); p = p.parentNode) { const v = prop(p, k); if (v !== undefined && v !== 'inherit') return v; } return undefined; };

// ---- transforms ------------------------------------------------------------------------------------------------------------------------------
const I = [1, 0, 0, 1, 0, 0];
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
function matrixOf(t) {
  let m = I;
  if (!t) return m;
  for (const f of t.matchAll(/(translate|rotate|scale|matrix)\(([^)]*)\)/g)) {
    const a = f[2].split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some(Number.isNaN)) return null;
    if (f[1] === 'translate') m = mul(m, [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]);
    else if (f[1] === 'scale') m = mul(m, [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]);
    else if (f[1] === 'rotate') { const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); m = mul(m, [c, s, -s, c, 0, 0]); if (a.length === 3) m = mul(mul([1, 0, 0, 1, a[1], a[2]], m), [1, 0, 0, 1, -a[1], -a[2]]); }
    else if (a.length === 6) m = mul(m, a);
  }
  return m;
}
const lengthOf = (v, fs) => { if (v == null) return 0; const m = /^(-?[\d.]+)(em|px)?$/.exec(String(v).trim()); return m ? parseFloat(m[1]) * (m[2] === 'em' ? fs : 1) : 0; };

// ---- prepare ---------------------------------------------------------------------------------------------------------------------------------
/**
 * svgText: one library drawing. Returns { ok: true, root (a parse5 element), width, height } or { ok: false, error }.
 * `root` is detached from the library's ids and styles; the caller adds the title, the description and the tags.
 */
export function prepare(svgText, { prefix, tagger = null }) {
  const frag = parseFragment(String(svgText));
  const root = kids(frag).find((n) => n.tagName === 'svg');
  if (!root) return { ok: false, error: 'the drawing has no svg' };
  const vb = (attr(root, 'viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0) return { ok: false, error: 'the drawing has no usable viewBox' };
  const vars = declarations(attr(root, 'style') ?? '');
  for (const k of [...vars.keys()]) if (!k.startsWith('--')) vars.delete(k);
  // The library's own stylesheet, background and namespaces go; everything visual is in attributes, which the variables below settle.
  for (const n of [...walk(root)]) if (isEl(n) && n.tagName === 'style') n.parentNode.childNodes = kids(n.parentNode).filter((c) => c !== n);
  const ids = new Set();
  for (const n of walk(root)) if (isEl(n)) { const i = attr(n, 'id'); if (i) ids.add(i); }
  for (const n of walk(root)) {
    if (!isEl(n)) continue;
    // A mark stays lit once a step lights it, so its earliest step is the only class it needs: several classes would leave only the last animation applying.
    const hit = tagger ? tagger(n, attr(n, 'data-id')) : [];
    if (hit.length) addClass(n, `hv-s${Math.min(...hit)}`);
    n.attrs = n.attrs.filter((a) => !/^xmlns/.test(a.name) && a.prefix !== 'xmlns' && !a.name.startsWith('data-') && a.name !== 'aria-roledescription' && a.name !== 'version');
    for (const a of n.attrs) {
      if (a.name === 'style' && n === root) continue;
      if (a.value.includes('var(')) { const r = resolve(a.value, vars); if (r === null) return { ok: false, error: `the drawing uses a style value that cannot be settled (${a.name})` }; a.value = r; }
      a.value = a.value.replace(/url\(\s*['"]?#([^)'"]+)['"]?\s*\)/g, (m, id) => (ids.has(id) ? `url(#${prefix}${id})` : m));
      if ((a.name === 'href' || a.name === 'xlink:href') && a.value.startsWith('#') && ids.has(a.value.slice(1))) a.value = `#${prefix}${a.value.slice(1)}`;
      if (a.name === 'id') a.value = `${prefix}${a.value}`;
    }
  }
  // A Vega drawing starts with a background rectangle and a frame path of its own.
  for (const n of [...walk(root)]) if (isEl(n) && ((n.tagName === 'rect' && attr(n, 'width') === attr(root, 'width') && attr(n, 'height') === attr(root, 'height') && n.parentNode === root) || /(^|\s)background(\s|$)/.test(attr(n, 'class') ?? ''))) n.parentNode.childNodes = kids(n.parentNode).filter((c) => c !== n);
  delAttr(root, 'style'); delAttr(root, 'id'); delAttr(root, 'width'); delAttr(root, 'height'); delAttr(root, 'role'); delAttr(root, 'font-family');
  return { ok: true, root, box: vb };
}

// ---- tagging ---------------------------------------------------------------------------------------------------------------------------------
export function addClass(n, c) { const cur = attr(n, 'class'); setAttr(n, 'class', cur ? `${cur} ${c}` : c); }

/** Vega names each mark by its data in aria-label ("label: Q1; y: 10"); a step lights the marks whose label or series it names. */
export function chartStepMatcher(spec) {
  return (n) => {
    const a = attr(n, 'aria-label');
    if (!a || !/^[\w]+: /.test(a) || n.tagName === 'g') return [];
    const fields = new Map(a.split('; ').map((p) => { const k = p.indexOf(': '); return [p.slice(0, k), p.slice(k + 2)]; }));
    const hit = [];
    spec.steps.forEach((st, i) => { if (st.targets.some((t) => fields.get('label') === t || fields.get('series') === t)) hit.push(i); });
    return hit;
  };
}
/** Mermaid names its nodes n0…, its edges L_n0_n1_0, its messages m:n0>n1, its periods per:1 and events ev:1.1 in data-id, which prepare() drops: read it before. */
export function diagramStepMatcher(spec, ids) {
  const target = (t) => ids.get(t) ?? t;
  const index = spec.kind === 'timeline' ? new Map(spec.events.map((e, i) => [e.when, i + 1])) : null;
  return (n, dataId) => {
    if (!dataId) return [];
    const hit = [];
    spec.steps.forEach((st, i) => {
      for (const t of st.targets) {
        if (index) { const k = index.get(t); if (dataId === `per:${k}` || dataId.startsWith(`ev:${k}.`)) hit.push(i); continue; }
        const m = target(t);
        if (dataId === m || new RegExp(`^L_n\\d+_${m}_\\d+$`).test(dataId) || (dataId.startsWith('m:') && dataId.split('>').at(-1) === m)) hit.push(i);
      }
    });
    return [...new Set(hit)];
  };
}

// ---- measuring -------------------------------------------------------------------------------------------------------------------------------
function textBox(t, root) {
  let fs = 16;
  const f = inherited(t, 'font-size'); if (f) fs = lengthOf(f, 16) || 16;
  const lines = [...walk(t)].filter((x) => isEl(x) && x.tagName === 'tspan');
  const strings = lines.length > 1 ? lines.map(textOf) : [textOf(t)];
  const chars = Math.max(0, ...strings.map((s) => [...s].length));
  if (!chars && !strings.some(Boolean)) return null;
  const w = chars * fs * EM, h = fs * 1.15 * strings.length;
  const anchor = inherited(t, 'text-anchor') ?? 'start';
  let m = I;
  const chain = []; for (let p = t; p && p !== root.parentNode; p = p.parentNode) if (isEl(p)) chain.unshift(p);
  for (const p of chain) { const mm = matrixOf(attr(p, 'transform')); if (!mm) return { bad: 'a transform this check cannot read' }; m = mul(m, mm); }
  // A label Mermaid wraps puts its position on each line's tspan and none on the text: the first line's is where the text starts.
  const at = (k) => attr(t, k) ?? (lines.length ? attr(lines[0], k) : undefined);
  const x = lengthOf(at('x'), fs), y = lengthOf(at('y'), fs) + lengthOf(attr(t, 'dy'), fs);
  const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  const base = inherited(t, 'dominant-baseline') ?? inherited(t, 'alignment-baseline');
  const y0 = /middle|central/.test(base ?? '') ? y - h / 2 : /hanging|text-before/.test(base ?? '') ? y : y - fs * 0.85;
  const corners = [[x0, y0], [x0 + w, y0], [x0, y0 + h], [x0 + w, y0 + h]].map(([cx, cy]) => [m[0] * cx + m[2] * cy + m[4], m[1] * cx + m[3] * cy + m[5]]);
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  const rot = Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6;
  const quarter = !rot || (Math.abs(m[0]) < 1e-6 && Math.abs(m[3]) < 1e-6);
  // The box in the text's own turned frame, moved by its offset taken back through the turn: two texts turned alike compare exactly there.
  const det = m[0] * m[3] - m[1] * m[2];
  const u = (m[3] * m[4] - m[2] * m[5]) / det, v = (m[0] * m[5] - m[1] * m[4]) / det;
  const frame = Math.abs(det) > 1e-9 ? { x0: x0 + u, x1: x0 + w + u, y0: y0 + v, y1: y0 + h + v } : null;
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), fs: fs * Math.hypot(m[0], m[1]), quarter, turn: m.slice(0, 4), frame, text: strings.join(' ').slice(0, 30) };
}

/** The drawing's own layout check: text inside the viewBox, at least MIN_TEXT at the column width, no two texts over each other. Returns a problem or null. */
export function layoutProblem(root, box) {
  const [vx, vy, vw, vh] = box;
  const scale = Math.min(1, COLUMN / vw);
  const boxes = [];
  for (const t of walk(root)) {
    if (!isEl(t) || t.tagName !== 'text') continue;
    const b = textBox(t, root);
    if (!b) continue;
    if (b.bad) return b.bad;
    if (b.fs * scale < MIN_TEXT) return `text "${b.text}" would be ${(b.fs * scale).toFixed(1)} px at the page's width (${MIN_TEXT} px is the least): show fewer items or shorter labels`;
    const slack = 2;
    if (b.x0 < vx - slack || b.x1 > vx + vw + slack || b.y0 < vy - slack || b.y1 > vy + vh + slack) return `text "${b.text}" falls outside the drawing: show fewer items or shorter labels`;
    boxes.push(b);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    // Texts turned alike, such as an axis's slanted labels, are compared in their shared frame; a turned text and a text turned otherwise are not.
    const alike = boxes[i].frame && boxes[j].frame && boxes[i].turn.every((k, n) => Math.abs(k - boxes[j].turn[n]) < 1e-6);
    if (!alike && (!boxes[i].quarter || !boxes[j].quarter)) continue;
    const [a, b] = alike ? [boxes[i].frame, boxes[j].frame] : [boxes[i], boxes[j]];
    const sx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), sy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const shrink = 0.2 * Math.min(a.x1 - a.x0, b.x1 - b.x0), shrinkY = 0.25 * Math.min(a.y1 - a.y0, b.y1 - b.y0);
    if (sx > shrink && sy > shrinkY) return `the labels "${boxes[i].text}" and "${boxes[j].text}" overlap: show fewer items or shorter labels`;
  }
  return null;
}

// What a text sits on: a shape drawn before it, in the nearest group that has one (a node's box, an edge label's plate); null when it is the page.
function shapeUnder(t, root) {
  let child = t;
  for (let p = t.parentNode; p && isEl(p) && p !== root.parentNode; child = p, p = p.parentNode) {
    for (const c of kids(p)) {
      if (c === child) break;
      if (!isEl(c) || !['rect', 'path', 'polygon', 'circle', 'ellipse'].includes(c.tagName) || /arrowhead|marker/.test(attr(c, 'class') ?? '')) continue;
      if (colourOf(prop(c, 'fill'))) return c;
    }
  }
  return null;
}
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

/** Mermaid lightens some of its own boxes (a timeline's events) so their text falls short: each such box is mixed away from its text until the text reads at 4.6:1. */
export function repairFills(root) {
  for (const t of walk(root)) {
    if (!isEl(t) || t.tagName !== 'text' || !textOf(t).trim()) continue;
    const fg = colourOf(inherited(t, 'fill') ?? '#000');
    const box = shapeUnder(t, root);
    const bg = box && colourOf(prop(box, 'fill'));
    if (!fg || !bg || contrast(fg, bg) >= 4.5) continue;
    const away = fg.reduce((a, b) => a + b, 0) > 382 ? [0, 0, 0] : [255, 255, 255];
    for (let k = 1; k <= 20; k++) { const m = bg.map((v, i) => v + (away[i] - v) * (k / 20)); if (contrast(fg, m) >= 4.6) { setAttr(box, 'fill', hexOf(m)); break; } }
  }
}

/** Text 4.5:1 against what it sits on, marks 3:1 against the page: read from the resolved colours of the drawing. Returns a problem or null. */
export function contrastProblem(root, theme) {
  const page = theme.rgb.bg;
  const under = (t) => { const box = shapeUnder(t, root); return (box && colourOf(prop(box, 'fill'))) || page; };
  for (const t of walk(root)) {
    if (!isEl(t)) continue;
    if (t.tagName === 'text') {
      if (!textOf(t).trim()) continue;
      const raw = inherited(t, 'fill');
      const fg = raw === undefined ? [0, 0, 0] : colourOf(raw);
      if (fg === undefined) continue;
      if (fg === null) return `the text "${textOf(t).slice(0, 20)}" has no colour`;
      const bg = under(t);
      const c = contrast(fg, bg);
      if (c < 4.5) return `the text "${textOf(t).slice(0, 20)}" has contrast ${c.toFixed(1)}:1 (4.5:1 is the least)`;
    } else if (['rect', 'path', 'polygon', 'circle', 'ellipse', 'line', 'polyline'].includes(t.tagName)) {
      if (/axis-grid|axis-domain|axis-tick|role-axis|background|mark-area|node-line/.test(ancestry(t))) continue;
      const fill = colourOf(inherited(t, 'fill') ?? (t.tagName === 'line' || t.tagName === 'polyline' ? 'none' : '#000'));
      const stroke = colourOf(inherited(t, 'stroke'));
      const op = parseFloat(prop(t, 'fill-opacity') ?? prop(t, 'opacity') ?? '1');
      const seen = [];
      if (fill) seen.push(contrast(op < 1 ? blend(fill, page, op) : fill, page));
      if (stroke) seen.push(contrast(stroke, page));
      if (!seen.length) continue;
      if (Math.max(...seen) < 3) return `a ${t.tagName} mark (${attr(t, 'class') ?? 'no class'}, fill ${prop(t, 'fill')}) has contrast ${Math.max(...seen).toFixed(1)}:1 against the page (3:1 is the least)`;
    }
  }
  return null;
}
function ancestry(n) { let s = ''; for (let p = n; p && isEl(p); p = p.parentNode) s += ` ${attr(p, 'class') ?? ''}`; return s; }

export const serialize = (n) => serializeOuter(n);
export { attr, setAttr, delAttr, kids, isEl, textOf };
