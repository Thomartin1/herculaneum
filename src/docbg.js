// The background a document gives its page, read from its text without running anything: the first paint of the viewer takes this colour,
// and the viewer's bridge then reports the browser's own computed one (see BRIDGE_JS in ui.js). Both mean the same thing: the colour of <html>
// when it is opaque, otherwise the colour of <body>, since a browser hands an unset <html> the body's background. Anything this reader cannot
// settle (a gradient, color-mix(), a rule inside a width query, a class a script sets) reads as no background: the viewer then keeps its own colours.
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { NAMED } from './colour-names.js';
import { rewriteSchemes, toneOf, invertRgb } from './look.js';

// A reading runs on the server's one thread, for every viewer and every read-only link request, on text anyone can upload. Every scan below is a
// linear scan (the node walk is iterative; rule scanning recurses into @media, @supports and @layer at most MAX_NEST levels, each body scanned once per level; no regex has a lookahead that rescans), and these caps keep what is left bounded.
const MAX_HTML = 1_000_000; // only the start of a page is read: its rules and root attributes come first
const MAX_CSS = 400_000; // a document with more style than this reads as none
const MAX_VALUE = 2000; // a longer declaration is one this reader will not settle
const MAX_SELECTOR = 120;
const MAX_NEST = 4;

function* nodes(root) {
  const stack = [root];
  while (stack.length) { const n = stack.pop(); yield n; const kids = n.childNodes || []; for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]); if (n.content) stack.push(n.content); }
}
/** `s` cut at each `sep` (a character, or 'space') that sits outside parentheses, in one pass. */
function splitTop(s, sep) {
  const out = []; let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++; else if (c === ')') { if (depth) depth--; }
    else if (!depth && (sep === 'space' ? /\s/.test(c) : c === sep)) { out.push(s.slice(from, i)); from = i + 1; }
  }
  out.push(s.slice(from)); return out;
}
function stripComments(css) {
  let out = '', i = 0;
  for (;;) {
    const a = css.indexOf('/*', i); if (a < 0) return out + css.slice(i);
    out += css.slice(i, a); const b = css.indexOf('*/', a + 2); if (b < 0) return out; i = b + 2;
  }
}
const attr = (n, k) => n.attrs?.find((a) => a.name === k)?.value;
const text = (n) => (n.childNodes || []).map((c) => c.value ?? '').join('');

/** A media query without the always-true conditions that a shown look puts in place of prefers-color-scheme (see SCHEME_TOKENS in look.js): `screen and (min-width:0.0001px)` reads as `screen`. */
const plainMedia = (q) => q.replace(/\(\s*min-width\s*:\s*0\.000[12]px\s*\)/gi, ' ').replace(/^\s*and\b|\band\s*$/gi, '').trim();

/** Rules as { selectors, decls } from a style sheet's text: comments out, @media screen and @supports and @layer blocks entered, every other at-rule skipped. */
function rules(css, out = [], nest = 0) {
  if (!nest) css = stripComments(css);
  let i = 0, open = css.indexOf('{'), semi = css.indexOf(';');
  while (i < css.length) {
    // The next brace and semicolon are looked for again only once i has passed them, so the scans never overlap.
    if (open >= 0 && open < i) open = css.indexOf('{', i);
    if (semi >= 0 && semi < i) semi = css.indexOf(';', i);
    if (open < 0) break;
    if (semi >= 0 && semi < open && css.slice(i, semi).trim().startsWith('@')) { i = semi + 1; continue; }
    let depth = 1, j = open + 1;
    while (j < css.length && depth) { const c = css[j]; if (c === '"' || c === "'") { const e = css.indexOf(c, j + 1); j = e < 0 ? css.length : e; } else if (c === '{') depth++; else if (c === '}') depth--; j++; }
    const head = css.slice(i, open).trim(), body = css.slice(open + 1, j - 1);
    if (head.startsWith('@')) {
      const m = /^@(\w+)\s*([^]*)$/.exec(head);
      if (m && ((m[1] === 'media' && /^(only\s+)?(screen|all)?$/i.test(plainMedia(m[2]))) || m[1] === 'supports' || m[1] === 'layer')) { if (nest < MAX_NEST) rules(body, out, nest + 1); }
    } else if (head.length <= MAX_SELECTOR) {
      const selectors = head.split(',').map((x) => x.trim().replace(/\s*>\s*/g, ' > ').replace(/\s+/g, ' ').toLowerCase());
      if (selectors.some((x) => selectorHit(x))) out.push({ selectors, decls: declarations(body) });
    }
    i = j;
  }
  return out;
}
function declarations(body) {
  const out = [];
  for (const d of splitTop(body, ';')) {
    const k = d.indexOf(':'); if (k < 0) continue;
    const name = d.slice(0, k).trim().toLowerCase(); let value = d.slice(k + 1).trim(); if (value.length > MAX_VALUE) value = '';
    const important = /!\s*important\s*$/i.test(value);
    value = value.replace(/!\s*important\s*$/i, '').trim();
    if (name) out.push({ name, value, important });
  }
  return out;
}

// Which element a selector names, and how specific it is. Only these shapes are read; any other selector (a class, an attribute, :not) is skipped.
// The one condition read beyond these shapes: the root element without an attribute (`:root:not([data-theme="light"])`), which is how a page keeps a manual light switch beside its dark design.
const NOT_ATTR = /^(html|:root|html:root)(?::not\(\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\]\))$/;
function selectorHit(sel) {
  if (SELECTORS[sel]) return SELECTORS[sel];
  const m = NOT_ATTR.exec(sel);
  return m ? [SELECTORS[m[1]][0], SELECTORS[m[1]][1] + 10, { name: m[2], value: m[3] ?? m[4] ?? m[5] }] : null;
}
const SELECTORS = { html: ['html', 1], ':root': ['html', 10], 'html:root': ['html', 11], 'body': ['body', 1], 'html body': ['body', 2], 'html > body': ['body', 2], ':root body': ['body', 11], ':root > body': ['body', 11] };

function parseColour(v, vars, depth = 0) {
  if (v == null || depth > 5) return null;
  v = v.trim().toLowerCase();
  const vr = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^]*))?\)$/.exec(v);
  if (vr) return parseColour(vars[vr[1]] ?? vr[2], vars, depth + 1);
  if (v === 'transparent') return [0, 0, 0, 0];
  if (NAMED[v]) return [...NAMED[v], 1];
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1]; if (![3, 4, 6, 8].includes(h.length)) return null;
    if (h.length < 6) h = [...h].map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
  }
  m = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v);
  if (!m) return null;
  const parts = m[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const num = (s, pct) => (s.endsWith('%') ? parseFloat(s) * pct / 100 : parseFloat(s));
  const alpha = parts[3] === undefined ? 1 : Math.min(1, Math.max(0, num(parts[3], 1)));
  if ([...parts].some((p) => Number.isNaN(parseFloat(p)))) return null;
  if (m[1].startsWith('rgb')) return [0, 1, 2].map((k) => Math.round(Math.min(255, Math.max(0, num(parts[k], 255))))).concat([alpha]);
  const h = (((parseFloat(parts[0]) % 360) + 360) % 360) / 360, s = num(parts[1], 1) / (parts[1].endsWith('%') ? 100 : 1), l = num(parts[2], 1) / (parts[2].endsWith('%') ? 100 : 1);
  const a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)].map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).concat([alpha]);
}

/** The colour a `background` shorthand sets: its last layer's colour, or transparent when it names none. A gradient colour stop is never taken for it. */
function shorthandColour(v, vars) {
  const layers = splitTop(v, ','); const last = layers[layers.length - 1].trim();
  const tokens = splitTop(last.replace(/(?:linear|radial|conic|repeating-linear|repeating-radial|repeating-conic)-gradient\((?:[^()]|\([^()]*\))*\)|url\([^)]*\)/gi, ' '), 'space').filter(Boolean);
  let found = null;
  for (const t of tokens) { const c = parseColour(t, vars); if (c) found = c; else if (/^var\(/.test(t)) return undefined; else if (/^(color-mix|light-dark)\(/.test(t)) return undefined; }
  return found || [0, 0, 0, 0];
}

/** The declarations that reach one element, in cascade order inputs: rule order, specificity, then the style attribute last. */
function declarationsFor(which, sheets, element) {
  const out = []; let order = 0;
  for (const r of sheets) for (const sel of r.selectors) { const hit = selectorHit(sel); if (hit && hit[0] === which && !(hit[2] && element && attr(element, hit[2].name) !== undefined && (hit[2].value === undefined || attr(element, hit[2].name).toLowerCase() === hit[2].value))) for (const d of r.decls) out.push({ ...d, spec: hit[1], order: order++ }); }
  const inline = element && attr(element, 'style');
  if (inline) declarations(inline).forEach((d, k) => out.push({ ...d, spec: 1000, order: 1e6 + k }));
  return out;
}
/** The declaration of `names` that wins the cascade: !important first, then specificity (a style attribute counts highest), then the later one. */
function winner(decls, names) {
  let best = null;
  for (const d of decls) {
    if (!names.includes(d.name)) continue;
    if (!best || [Number(d.important) - Number(best.important), d.spec - best.spec, d.order - best.order].find((x) => x) > 0) best = d;
  }
  return best;
}

/** "rgb(r, g, b)" for the document's opaque page background, or null. */
export function docBackground(html) {
  if (typeof html !== 'string' || !html) return null;
  let doc; try { doc = parse(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html); } catch { return null; }
  const el = { html: null, body: null }; const sheets = []; let total = 0;
  for (const n of nodes(doc)) {
    if (n.tagName === 'html' && !el.html) el.html = n; else if (n.tagName === 'body' && !el.body) el.body = n;
    else if (n.tagName === 'style' && !/print/i.test(attr(n, 'media') || '')) { const t = text(n); total += t.length; if (total > MAX_CSS) return null; rules(t, sheets); }
  }
  const rootVars = {};
  for (const which of ['html', 'body']) {
    const decls = declarationsFor(which, sheets, el[which]);
    const vars = which === 'html' ? rootVars : { ...rootVars };
    for (const d of decls) if (d.name.startsWith('--')) vars[d.name] = d.value;
    const w = winner(decls, ['background', 'background-color']);
    let c;
    if (w) c = w.name === 'background' ? shorthandColour(w.value, vars) : parseColour(w.value, vars);
    else if (which === 'body' && el.body) { const bg = (attr(el.body, 'bgcolor') || '').trim().toLowerCase(); if (bg) c = parseColour(NAMED[bg] || /^[0-9a-f]{6}$/.test(bg) || /^#/.test(bg) ? (/^[0-9a-f]{6}$/.test(bg) ? `#${bg}` : bg) : null, {}); }
    if (!c) { if (w) return null; continue; } // a rule this reader cannot settle: no reading
    if (c[3] === 1) return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  }
  return null;
}

// A revision's text never changes, so its reading is made once and kept (the newest 2000: Home reads every document it lists). The text's length is in the key so two servers in one process, whose first documents share an id, do not share readings. Without this, each request for a page would read the whole document again.
const READ = new Map();
/** docBackground for a document at its head revision; `d` has id, rev and html. */
export function headBackground(d) {
  if (d?.id == null || d.rev == null) return docBackground(d?.html);
  const key = `${d.id}@${d.rev}:${d.html.length}`;
  if (READ.has(key)) return READ.get(key);
  const v = docBackground(d.html);
  READ.set(key, v); if (READ.size > 2000) READ.delete(READ.keys().next().value);
  return v;
}

/** What a document looks like once the picked look is applied: its text with the prefers-color-scheme conditions rewritten, whether the colour invert is still needed
 * (the shown page is in the other tone), and the page colour that results, as "rgb(r, g, b)" or null. `look` null leaves the document as made. */
export function lookOf(html, look) {
  if (!look) return { html, invert: false, bg: docBackground(html) };
  const { html: own, changed } = rewriteSchemes(html, look);
  // The reading is the costly part, so it is kept by the rewritten text's hash: a frame request for a text already read (a revision never changes) skips it.
  const key = `${createHash('sha1').update(own).digest('base64')}:${own.length}:${look}`;
  let v = DECIDED.get(key);
  if (!v) { v = decide(own, changed, look); DECIDED.set(key, v); if (DECIDED.size > 2000) DECIDED.delete(DECIDED.keys().next().value); }
  return { html: own, ...v };
}
const DECIDED = new Map();
function decide(own, changed, look) {
  const shown = docBackground(own);
  // A document with a design of its own whose background this reader cannot settle (a variable set on a class, say) is trusted to follow it; the viewer's bridge reads the real colour.
  if (!shown && changed) return { invert: false, bg: null };
  const rgb = shown ? shown.match(/\d+/g).map(Number) : null;
  if (toneOf(rgb) === look) return { invert: false, bg: shown };
  const [r, g, b] = invertRgb(rgb || [255, 255, 255]);
  return { invert: true, bg: `rgb(${r}, ${g}, ${b})` };
}
/** The page colour the viewer takes for a document at its head revision under `look`: Home's tiles and the viewer's first paint read it. */
export function shownBackground(d, look) {
  if (!look) return headBackground(d);
  const key = `${d.id}@${d.rev}:${d.html.length}:${look}`;
  if (SHOWN.has(key)) return SHOWN.get(key);
  const v = lookOf(d.html, look).bg;
  SHOWN.set(key, v); if (SHOWN.size > 2000) SHOWN.delete(SHOWN.keys().next().value);
  return v;
}
const SHOWN = new Map();
