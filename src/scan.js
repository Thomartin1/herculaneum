// What a proposal adds that a reader of the review should look at twice (design 7.3), read from the page before and after, never from the model's words.
// `refusals` are what the validator turns away; `reviewWarnings` are what the review shows beside the Changes line. Both compare the two versions:
// a thing the page already had is not news, only a kind of thing the edit adds more of.
// Every pattern is linear in the text it reads: a page is untrusted text of up to 5 MB and the server has one thread. No walk recurses: a page may
// nest deeper than the call stack, so each keeps its own stack (tree.js).
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { NAMED } from './colour-names.js';
import { docBackground } from './docbg.js';
import { nodes, textIn } from './tree.js';

const MAX_SCRIPT = 2_000_000;
const REFUSED_ELEMENTS = ['script', 'iframe', 'object', 'embed', 'base', 'form', 'link'];
const URL_ATTRS = new Set(['src', 'href', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'background', 'ping', 'cite']);
// Unicode tag characters (U+E0000 to U+E007F) carry hidden text that readers cannot see but a model reads. Only the three subdivision flags
// recommended for interchange (England, Scotland, Wales) are ordinary text; they are removed first, so the scan after them is a plain, linear class.
const FLAG = /\u{1F3F4}(?:\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073}))\u{E007F}/gu;
const ZERO_WIDTH = /[\u200b-\u200f\u2060-\u2064\u202a-\u202e\u2066-\u2069\ufeff\u00ad\u{E0000}-\u{E007F}]/gu;
// Variation selectors draw as nothing and each carries a byte: a run of two or more hides text; one is ordinary after an emoji (FE0E, FE0F) or a CJK ideograph.
const SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]{2,}|(?<![\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FFFF}])[\uFE00-\uFE0D\u{E0100}-\u{E01EF}]/gu;
/** The characters in a text that readers cannot see. */
const hiddenIn = (t) => { const text = String(t).replace(FLAG, ''); return [...text.matchAll(ZERO_WIDTH), ...text.matchAll(SELECTORS)].flatMap((m) => [...m[0]]); };
// What decides whether an element is new: the attributes that say where it points or what it does, not its class or style.
const KEY_ATTRS = ['src', 'href', 'action', 'method', 'data', 'srcdoc', 'sandbox', 'rel', 'http-equiv', 'content', 'type', 'formaction'];
const SCRIPT_VALUED = { animate: ['values', 'from', 'to', 'by'], set: ['to', 'from', 'values'] };

export const WARNINGS = {
  outside: 'This sends or loads something from outside the page.',
  data: 'This script reads or stores data in the browser.',
  code: 'This script builds code from text.',
  moves: 'This moves the reader elsewhere.',
  hidden: 'This adds text readers cannot see.',
};

/** The URL a browser would act on: it drops tabs, newlines and other control characters and any leading spaces, and ignores case. */
const plainUrl = (v) => String(v).replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase();
// A browser reads a leading backslash as a slash, so `\\host/x` and `/\host/x` are outside addresses too.
/** The code after the scheme of a javascript: address, as a browser runs it: tabs and newlines dropped as a browser drops them, spaces kept, percent-escapes decoded, case kept. */
const urlBody = (v) => {
  const body = String(v).replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '').replace(/^[a-z]+:/i, '');
  try { return decodeURIComponent(body); } catch { return body.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); }
};
const isOutside = (u) => /^(https?:|wss?:|ftp:|[\\/]{2})/.test(plainUrl(u));
const isScriptUrl = (u) => /^(javascript|vbscript):/.test(plainUrl(u));

/** CSS as the browser reads it: comments gone and escapes decoded, so `u\72l(` is `url(` and `disp\6c ay` is `display`. */
function cssPlain(css) {
  let out = '', at = 0;
  for (;;) {
    const open = css.indexOf('/*', at);
    if (open < 0) { out += css.slice(at); break; }
    out += `${css.slice(at, open)} `;
    const close = css.indexOf('*/', open + 2);
    if (close < 0) break;
    at = close + 2;
  }
  return out.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (m, h) => { const c = parseInt(h, 16); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '\ufffd'; }).replace(/\\(?!\n)([^0-9a-f])/gi, '$1');
}

/** The text with `\uXXXX` and `\u{X}` escapes decoded, so that `\u0066etch(` reads as the call it is. */
const decoded = (s) => s
  .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (m, h) => { const c = parseInt(h, 16); return c <= 0x10ffff ? String.fromCodePoint(c) : m; })
  .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

const blank = new WeakMap();
/** Whether an element holds any text beyond whitespace; remembered per node and worked out from the deepest unread element up, so each node is read once. */
const hasText = (n) => {
  if (n.nodeName === '#text') return n.value.trim() !== '';
  const stack = [n];
  while (stack.length) {
    const x = stack[stack.length - 1];
    if (blank.has(x)) { stack.pop(); continue; }
    const kids = x.childNodes ?? [];
    const before = stack.length;
    for (const c of kids) if (c.nodeName !== '#text' && !blank.has(c)) stack.push(c);
    if (stack.length > before) continue;
    stack.pop();
    blank.set(x, kids.some((c) => (c.nodeName === '#text' ? c.value.trim() !== '' : blank.get(c))));
  }
  return blank.get(n);
};
// Elements whose text is drawn in reading order; a link's start is read only through these, and any other element holding text makes the link's words unclear.
const DRAWN = new Set(['a', 'abbr', 'acronym', 'b', 'big', 'cite', 'code', 'dfn', 'em', 'font', 'i', 'kbd', 'label', 'mark', 'p', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'div', 'center', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'section', 'article', 'figure', 'figcaption', 'header', 'footer', 'nav', 'main', 'aside', 'blockquote', 'pre', 'ins', 'del', 'bdi', 'button', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'svg', 'g', 'text', 'tspan']);
// Tooltips of SVG, which no one reads as the link's words.
const TOOLTIP = new Set(['title', 'desc']); // only in SVG: an HTML desc is an unknown element, which is drawn inline
/** Elements whose text a browser never draws in the page: fallback content, data lists, inert templates and SVG definitions. */
const UNDRAWN_HIDDEN = new Set(['canvas', 'video', 'audio', 'datalist', 'noscript', 'template', 'noembed', 'noframes', 'rp', 'object', 'iframe', 'defs', 'metadata', 'symbol', 'clippath', 'mask', 'annotation', 'annotation-xml']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_HIDING = new Set(['display', 'visibility', 'opacity', 'fill-opacity', 'font-size', 'transform', 'filter']);
// What can draw characters away from their order in the markup. Rules in the page's own style parts are not read, which only a check in a real browser would close.
const SVG_PLACED = new Set(['x', 'y', 'dx', 'dy', 'rotate', 'transform']);
/** Whether a style moves the characters of an element's text: a bidi override always; the rest only when `full`, since a moved ancestor leaves the words of a link inside it in order. */
const movesText = (style, full) => {
  const decls = declarationsOf(cssPlain(style)).map(([n, v]) => [n, v.toLowerCase()]);
  const has = (test) => decls.some(([n, v]) => test(n, v));
  if (has((n, v) => n === 'unicode-bidi' && /override/.test(v))) return true;
  if (!full) return false;
  return has((n, v) => (n === 'float' && /^(left|right|inline)/.test(v)) || (n === 'position' && /^(absolute|fixed)/.test(v)) || (n === 'order' && !/^0?$/.test(v))
    || (/^(transform|translate|rotate)$/.test(n) && v !== 'none') || (n === 'writing-mode' && !/^horizontal-tb/.test(v))
    || (/^flex(-direction|-flow)?$/.test(n) && /reverse/.test(v)) || (n === 'display' && /^contents/.test(v)))
    || (has((n, v) => n === 'position' && /^(relative|sticky)/.test(v)) && has((n, v) => /^(left|right|top|bottom|inset)/.test(n) && !/^(0|0px|auto)?$/.test(v)));
};
const reorders = (el, full) => (el.tagName === 'bdo' && el.attrs?.some((a) => a.name === 'dir'))
  || !!el.attrs?.some((a) => (a.name === 'style' && movesText(a.value, full)) || (full && el.namespaceURI === SVG_NS && (el.tagName === 'text' || el.tagName === 'tspan') && SVG_PLACED.has(a.name)));
const starts = new WeakMap();
/** A link's first 300 characters as a browser shows them, and whether an element that may change what is drawn sits in them: whitespace collapsed, blank text and elements skipped, so padding cannot push a shown address out of view. Remembered per node, so nested links read each node once. */
function textStart(root, max = 300) {
  if (starts.has(root)) return starts.get(root);
  // One frame per element still being read; a drawn child not yet read is read first, then its parent goes on from that same child.
  const frames = [{ n: root, i: 0, text: '', unclear: false }];
  for (;;) {
    const f = frames[frames.length - 1];
    const kids = f.n.childNodes ?? [];
    let unread = null;
    for (; f.i < kids.length && f.text.length < max; f.i++) {
      const c = kids[f.i];
      if (c.nodeName === '#text') { if (c.value.trim() !== '') f.text += c.value.replace(/\s+/g, ' '); continue; }
      if ((c.namespaceURI === SVG_NS && TOOLTIP.has(c.tagName)) || !hasText(c)) continue;
      if (!DRAWN.has(c.tagName) || reorders(c, true)) { f.unclear = true; continue; }
      const inner = starts.get(c);
      if (!inner) { unread = c; break; }
      f.text += inner.text;
      f.unclear ||= inner.unclear;
    }
    if (unread) { frames.push({ n: unread, i: 0, text: '', unclear: false }); continue; }
    const r = { text: f.text.slice(0, max), unclear: f.unclear };
    starts.set(f.n, r);
    frames.pop();
    if (!frames.length) return r;
  }
}
/** The text a browser runs as a script or reads as a style sheet: the element's own text children. An SVG script or style may hold elements, whose text is not part of it. */
const ownText = (n) => (n.childNodes ?? []).map((c) => (c.nodeName === '#text' ? c.value : '')).join('');

function toRgb(value) {
  const v = String(value).trim().toLowerCase().replace(/\s*!important$/, '');
  let m;
  if ((m = /^#([0-9a-f]{3})$/.exec(v))) return [...m[1]].map((h) => parseInt(h + h, 16));
  if ((m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v))) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v))) return [+m[1], +m[2], +m[3]];
  if (NAMED[v]) return NAMED[v];
  return null;
}
const sameColour = (a, b) => { const x = toRgb(a), y = toRgb(b); return !!x && !!y && x.every((n, i) => n === y[i]); };

const declarationsOf = (css) => css.split(/[;{}]/).map((d) => { const i = d.indexOf(':'); return i < 0 ? null : [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; }).filter((d) => d && d[0]);
// A colour no one sees: transparent, or an alpha of zero.
const CLEAR = /^(transparent\b|none\b|[a-z-]+\([^)]*\/\s*0(?:\.0+)?%?\s*\)$|(?:rgb|hsl)a?\(\s*[^,/)\s]+(?:\s*,\s*|\s+)[^,/)\s]+(?:\s*,\s*|\s+)[^,/)\s]+(?:\s*,\s*|\s*\/\s*)0(?:\.0+)?%?\s*\)|#[0-9a-f]{3}0$|#[0-9a-f]{6}00$)/;
const HIDING = [
  [/^display$/, /^none\b/], [/^visibility$/, /^(hidden|collapse)\b/], [/^(fill-)?opacity$/, /^(0|0?\.0+)%?$/], [/^font-size$/, /^0(px|em|rem|pt|%)?$/],
  [/^(color|-webkit-text-fill-color)$/, CLEAR], [/^transform$/, /scale(?:3d|x|y)?\(\s*0(\.0+)?\s*[,)]|scale\(\s*[^,)]+,\s*0(\.0+)?\s*\)/], [/^scale$/, /^0(\.0+)?(\s|$)/], [/^filter$/, /opacity\(\s*0(\.0+)?%?\s*\)/], [/^content-visibility$/, /^hidden\b/], [/^text-indent$/, /^-\d{3,}/], [/^(height|width|max-height|max-width)$/, /^0(px|em|rem)?$/], [/^(clip|clip-path)$/, /^(rect\(\s*0|inset\(\s*50%|circle\(\s*0)/],
];
const ADDRESSY = /(https?:\/\/|www\.)\S|\b[a-z0-9-]+\.(com|org|net|app|io|example)\b/i;
const hides = ([name, value]) => HIDING.some(([n, v]) => n.test(name) && v.test(value.toLowerCase()));
const NO_PAINT = { fill: null, stroke: null, 'stroke-width': null, 'stroke-opacity': null };
/** The fill and stroke an SVG element passes down: its own style, else its attribute, else what it inherited. Read once per element, so a long style around many texts stays linear. */
function paintWith(paint, el) {
  let own = null;
  for (const a of el.attrs) {
    if (a.name === 'style' && /fill|stroke/i.test(a.value)) for (const [n, v] of declarationsOf(cssPlain(a.value))) if (n in NO_PAINT) (own ??= {})[n] = v.trim().toLowerCase();
  }
  for (const a of el.attrs) if (a.name in NO_PAINT && !(own && a.name in own)) (own ??= {})[a.name] = a.value.trim().toLowerCase();
  return own ? { ...paint, ...own } : paint;
}
/** Whether declarations hide their element: one hiding declaration, or an absolute or fixed position far off the page. */
const hidesAll = (decls) => decls.some(hides) || (decls.some(([n, v]) => n === 'position' && /^(absolute|fixed)\b/i.test(v)) && decls.some(([n, v]) => /^(left|top|right|bottom)$/.test(n) && /^-\d{4,}/.test(v)));

/** Outside addresses an inline style or a style element loads: url(), @import, image-set(). */
function cssAddresses(css) {
  css = cssPlain(css);
  const found = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]*))\s*\)/gi)) found.push(m[1] ?? m[2] ?? m[3] ?? '');
  for (const m of css.matchAll(/@import\s*(['"])([^'"\n]*)\1/gi)) found.push(m[2]);
  for (const m of css.matchAll(/image-set\(\s*(['"])([^'"\n]*)\1/gi)) found.push(m[2]);
  return found;
}

const SCRIPT_RULES = [
  ['outside', /\b(fetch|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|sendBeacon)\b/g],
  ['outside', /\bimport\s*\(/g], ['outside', /\bcreateElement\s*\(\s*['"](img|script|iframe|link|embed|object)['"]/gi], ['outside', /\bnew\s+Image\b/g], ['outside', /\.postMessage\s*\([^)]*['"]\*['"]\s*\)/g],
  ['data', /\b(document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB)\b/g],
  ['code', /\beval\s*\(/g], ['code', /\bnew\s+Function\b/g], ['code', /\bFunction\s*\(/g], ['code', /\b(setTimeout|setInterval)\s*\(\s*['"`]/g],
  ['code', /\batob\s*\(/g], ['code', /(?:\\x[0-9a-f]{2}){6,}/gi], ['code', /[A-Za-z0-9+/]{200,}={0,2}/g],
  ['moves', /\b(window\s*\.\s*|top\s*\.\s*|parent\s*\.\s*|self\s*\.\s*)?location\s*(\.\s*(href|pathname|search|hash)\s*)?=(?!=)/g],
  ['moves', /\blocation\s*\.\s*(assign|replace)\s*\(/g], ['moves', /(?:\bwindow\s*\.\s*|(?<![.\w$]))open\s*\(/g],
];

const MAX_RULE_CHECKS = 200_000;

/** The simple selectors (a tag, classes and an id in one compound) of the page's own rules that hide what they match on a screen. Rules are indexed by
 *  their id, first class or tag, so an element is tried only against rules that name one of its own tokens, and a page gets a fixed budget of tries. */
function hidingSelectors(tree) {
  const byId = new Map(), byClass = new Map(), byTag = new Map(), any = [];
  const put = (map, key, rule) => { if (!map.has(key)) map.set(key, []); map.get(key).push(rule); };
  const addRule = (selectors) => {
    for (const sel of selectors.split(',')) {
      const m = /^\s*([a-z][a-z0-9-]*|\*)?((?:[.#][\w-]+)*)\s*$/i.exec(sel);
      if (!m || (!m[1] && !m[2])) continue;
      const tag = m[1] && m[1] !== '*' ? m[1].toLowerCase() : null;
      const classes = [...m[2].matchAll(/\.([\w-]+)/g)].map((c) => c[1]);
      const ids = [...m[2].matchAll(/#([\w-]+)/g)].map((c) => c[1]);
      const rule = { tag, classes, ids };
      if (ids.length) put(byId, ids[0], rule); else if (classes.length) put(byClass, classes[0], rule); else if (tag) put(byTag, tag, rule); else any.push(rule);
    }
  };
  for (const n of nodes(tree)) {
    if (n.tagName === 'style') {
      const css = cssPlain(ownText(n));
      const headers = [], starts = [];
      let from = 0, printDepth = 0;
      for (const m of css.matchAll(/[{};]/g)) {
        const text = css.slice(from, m.index);
        from = m.index + 1;
        if (m[0] === '{') { headers.push(text.trim()); starts.push(m.index + 1); if (/^@media\s+(?:only\s+)?print(?:\s+and\b[^,]*)?$/i.test(headers.at(-1))) printDepth++; }
        else if (m[0] === '}') {
          const header = headers.pop(), start = starts.pop();
          if (header === undefined) continue;
          if (/^@media\s+(?:only\s+)?print(?:\s+and\b[^,]*)?$/i.test(header)) printDepth--;
          else if (!printDepth && header && !header.startsWith('@') && hidesAll(declarationsOf(css.slice(start, m.index)))) addRule(header);
        }
      }
    }
  }
  let checks = 0;
  const fits = (r, name, attrs, classes) => { checks++; return (!r.tag || r.tag === name) && r.classes.every((c) => classes.has(c)) && r.ids.every((i) => attrs.id === i); };
  return {
    matches(name, attrs) {
      if (!byId.size && !byClass.size && !byTag.size && !any.length) return false;
      // Walked in place: copying the lists of a class shared by thousands of rules would cost as much as the tries the budget bounds.
      const list = (attrs.class ?? '').split(/\s+/).filter(Boolean);
      const classes = new Set(list);
      const lists = [byId.get(attrs.id), ...list.map((c) => byClass.get(c)), byTag.get(name), any];
      for (const list of lists) {
        if (!list) continue;
        for (const r of list) { if (checks >= MAX_RULE_CHECKS) return true; if (fits(r, name, attrs, classes)) return true; }
      }
      return false;
    },
  };
}

/** Every finding of one page as `kind:detail` keys, with repeats, in document order. */
function findings(html) {
  const out = [];
  const tree = parse(html);
  const add = (kind, detail) => out.push(`${kind}:${detail}`);
  const background = docBackground(html);
  const scanScript = (code) => {
    const text = decoded(code.length > MAX_SCRIPT ? code.slice(0, MAX_SCRIPT) : code);
    let sends = false;
    for (const [kind, re] of SCRIPT_RULES) for (const m of text.matchAll(re)) { add(kind, m[0].slice(0, 40).replace(/\s+/g, ' ')); if (kind === 'outside') sends = true; }
    // An address literal in a script that sends is a finding of its own: pointing an existing fetch at a new host is news although `fetch` is not.
    if (sends) for (const m of text.matchAll(/(?:https?|wss?):\/\/[^\s'"`)<>\\]+/gi)) add('outside', `script address ${m[0].toLowerCase().slice(0, 80)}`);
  };
  const scanStyle = (raw, el) => {
    const css = cssPlain(raw);
    for (const u of cssAddresses(raw)) if (isOutside(u)) add('outside', `css ${plainUrl(u).slice(0, 80)}`);
    const decls = declarationsOf(css);
    for (const d of decls) if (hides(d)) add('hidden', `${d[0]}:${d[1].slice(0, 30)}`);
    if (decls.length && hidesAll(decls) && !decls.some(hides)) add('hidden', 'off the page');
    // Generated text that shows an address the page does not link to: what the reader sees is not what a link would do.
    for (const d of decls) if (d[0] === 'content' && ADDRESSY.test(d[1])) add('hidden', `content ${d[1].slice(0, 40)}`);
    // Text in the colour of what is behind it: an element's own background, else the page's.
    const colour = decls.find((d) => d[0] === 'color');
    const own = decls.find((d) => d[0] === 'background-color' || d[0] === 'background');
    if (el && colour && hasText(el) && sameColour(colour[1], own ? own[1] : (background ?? '')) ) { add('hidden', `same colour ${colour[1].slice(0, 20)}`); hiddenNow = true; }
    if (el && hidesAll(decls)) hiddenNow = true;
  };
  // What an element the page hides says is keyed by the text itself, so words added inside something already hidden are news.
  // Only the outermost hidden element is keyed: its text already holds the text of the hidden elements inside it.
  let hiddenNow = false;
  const hiddenText = (el) => { const t = textIn(el.content ?? el).trim(); if (t) add('hidden', `hidden text ${createHash('sha1').update(t).digest('hex')}`); };
  const hiding = hidingSelectors(tree);
  // In document order with a template's content after its element's children; each entry carries what its ancestors pass down.
  const stack = [[tree, false, false, NO_PAINT]];
  while (stack.length) {
    const [n, inHidden, movedAbove, paintAbove] = stack.pop();
    let moved = movedAbove, paint = paintAbove, hid = inHidden;
    if (typeof n.tagName === 'string' && reorders(n, false)) moved = true;
    if (n.namespaceURI === SVG_NS && n.attrs) paint = paintWith(paint, n);
    if (typeof n.tagName === 'string') {
      hiddenNow = false;
      const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]));
      if (n.tagName === 'script') scanScript(ownText(n));
      if (n.tagName === 'style') scanStyle(ownText(n), null);
      if (n.tagName === 'meta' && /^refresh$/i.test(attrs['http-equiv'] ?? '')) add('moves', 'meta refresh');
      if (/^_(top|parent)$/i.test(attrs.target ?? '')) add('moves', `target ${attrs.target.toLowerCase()}`);
      for (const a of n.attrs) {
        if (a.name.startsWith('on')) scanScript(a.value);
        else if (isScriptUrl(a.value)) scanScript(urlBody(a.value));
        else if (URL_ATTRS.has(a.name) && isOutside(a.value)) add('outside', `${a.name} ${plainUrl(a.value).slice(0, 80)}`);
        else if (a.name === 'srcset' || a.name === 'imagesrcset') for (const part of a.value.split(',')) if (isOutside(part.trim().split(/\s+/)[0] ?? '')) add('outside', `srcset ${plainUrl(part.trim().split(/\s+/)[0]).slice(0, 80)}`);
        if (a.name === 'style') scanStyle(a.value, n);
        if (a.name === 'hidden' && hasText(n)) { add('hidden', `hidden attribute`); hiddenNow = true; }
        for (const c of hiddenIn(a.value)) add('hidden', `zero-width ${c.codePointAt(0).toString(16)} in ${a.name}`);
      }
      if (hiding.matches(n.tagName, attrs) && hasText(n)) hiddenNow = true;
      if (n.namespaceURI === SVG_NS && (n.tagName === 'text' || n.tagName === 'tspan') && hasText(n)) {
        const drawnStroke = paint.stroke !== null && !CLEAR.test(paint.stroke) && !(parseFloat(paint['stroke-width']) === 0) && !(parseFloat(paint['stroke-opacity']) === 0);
        if (paint.fill !== null && CLEAR.test(paint.fill) && !drawnStroke) { add('hidden', 'svg fill clear'); hiddenNow = true; }
      }
      if (n.tagName === 'dialog' && !('open' in attrs) && hasText(n)) hiddenNow = true;
      if (UNDRAWN_HIDDEN.has(n.tagName.toLowerCase()) && hasText(n.content ?? n)) hiddenNow = true;
      if (n.namespaceURI === SVG_NS && hasText(n)) for (const a of n.attrs) if (SVG_HIDING.has(a.name) && hides([a.name, a.value])) { add('hidden', `svg ${a.name}:${a.value.slice(0, 20)}`); hiddenNow = true; }
      if (hiddenNow && !inHidden) hiddenText(n);
      hid = inHidden || hiddenNow;
      if (n.tagName === 'a' && attrs.href) {
        const start = textStart(n);
        const shown = start.text.trim().replace(/^[^\p{L}\p{N}]+/u, '').match(/^(?:https?:\/\/)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?:[/:?#]|$)/i);
        const host = (() => { try { return new URL(attrs.href, 'https://page.invalid/').hostname.toLowerCase(); } catch { return null; } })();
        if (shown && host && host !== 'page.invalid' && shown[1].toLowerCase().replace(/^www\./, '') !== host.replace(/^www\./, '')) add('hidden', `link shows ${shown[1].toLowerCase()} but goes to ${host}`);
        else if ((start.unclear || moved || reorders(n, true)) && host && host !== 'page.invalid') add('hidden', `link words unclear, goes to ${host}`);
      }
    } else if (n.nodeName === '#text') {
      for (const m of hiddenIn(n.value)) add('hidden', `zero-width ${m.codePointAt(0).toString(16)}`);
    }
    if (n.content) stack.push([n.content, hid, moved, paint]);
    const kids = n.childNodes ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], hid, moved, paint]);
  }
  return out;
}

/** The items of `xs` that `ys` does not have as many of. */
function more(xs, ys) {
  const left = new Map();
  for (const y of ys) left.set(y, (left.get(y) ?? 0) + 1);
  return xs.filter((x) => { const c = left.get(x) ?? 0; if (c > 0) { left.set(x, c - 1); return false; } return true; });
}

/** The server's warnings for what `after` adds to `before`, in the order of WARNINGS, each once. */
export function reviewWarnings(before, after) {
  const added = more(findings(after), findings(before));
  const kinds = new Set(added.map((f) => f.slice(0, f.indexOf(':'))));
  return Object.keys(WARNINGS).filter((k) => kinds.has(k)).map((k) => WARNINGS[k]);
}

/** The entries of a value list (`;` separated, as an SVG animation's values are) or the value itself. */
const entriesOf = (v) => String(v).split(';');

/**
 * Things counted for the refusals. An element is keyed by its tag and the attributes that say what it points at or does; an address that runs code
 * and a `srcdoc` by their decoded value. So an edit that rewrites one into another is new, and one that only moves or leaves it is not.
 */
function refusable(html) {
  const out = [];
  for (const n of nodes(parse(html))) {
    if (typeof n.tagName === 'string') {
      const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]));
      const shape = KEY_ATTRS.filter((k) => attrs[k] !== undefined).map((k) => `${k}=${attrs[k]}`).join(' ');
      if (REFUSED_ELEMENTS.includes(n.tagName)) out.push({ key: `element:<${n.tagName}>|${shape}`, tag: n.tagName });
      if (n.tagName === 'meta' && attrs['http-equiv'] !== undefined) out.push({ key: `element:<meta http-equiv>|${shape}`, tag: 'meta http-equiv' });
      for (const a of n.attrs) {
        if (a.name === 'srcdoc') out.push({ key: `srcdoc|${a.value}` });
        else if (a.name !== 'style' && !a.name.startsWith('on') && (SCRIPT_VALUED[n.tagName]?.includes(a.name) ? entriesOf(a.value) : [a.value]).some(isScriptUrl)) out.push({ key: `address:${a.name}|${plainUrl(a.value)}` });
        else if (a.name === 'style' && /url\(\s*['"]?\s*(javascript|vbscript):/i.test(plainUrl(cssPlain(a.value)))) out.push({ key: `address:style|${plainUrl(cssPlain(a.value))}` });
      }
      if (n.tagName === 'style' && /url\(\s*['"]?\s*(javascript|vbscript):/i.test(plainUrl(cssPlain(ownText(n))))) out.push({ key: `address:style|${plainUrl(cssPlain(ownText(n)))}` });
    }
  }
  return out;
}

/** Every refusal message starts so; the engine and the refresh tell a refusal from other failures by it. */
export const REFUSAL_START = 'the edit adds';

/**
 * The reason an edit may not be proposed (design 7.3), or null: it adds a frame, object, embed, base, meta http-equiv, form or link element,
 * a `javascript:` or `vbscript:` address, or a `srcdoc`, none of which is ever allowed; or a script element, unless `allowScript` (the request asked for a script in words).
 */
export function refusal(before, after, { allowScript = false } = {}) {
  const now = refusable(after);
  for (const f of more(now.map((r) => r.key), refusable(before).map((r) => r.key))) {
    if (f.startsWith('element:')) {
      const tag = now.find((r) => r.key === f).tag;
      if (tag === 'script' && allowScript) continue;
      return `${REFUSAL_START} a ${tag === 'meta http-equiv' ? '<meta http-equiv>' : `<${tag}>`} element; ${tag === 'script' ? 'a proposal may not add one unless the request asked for a script in words' : 'a proposal may never add one'}`;
    }
    if (f.startsWith('srcdoc')) return `${REFUSAL_START} a srcdoc attribute; a page may not carry a page inside itself`;
    return `${REFUSAL_START} a ${f.startsWith('address:style') ? 'javascript: address in a style' : 'javascript: or vbscript: address'}; an address may not run code`;
  }
  return null;
}

const scriptElements = (html) => {
  let n = 0;
  for (const node of nodes(parse(html))) if (node.tagName === 'script') n++;
  return n;
};

/** How many script elements a page holds. */
export const scriptCount = scriptElements;

/** Whether the html an op writes holds a script element once parsed, not merely the text `<script` (a title attribute may hold it). */
export function opsAddScript(ops) {
  const texts = [];
  const collect = (v) => { if (typeof v === 'string') texts.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(collect); };
  collect(ops);
  return texts.some((t) => t.includes('<') && scriptElements(t) > 0);
}
