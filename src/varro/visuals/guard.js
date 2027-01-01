// The visual guard: the last check on every figure and every <svg> a proposal would put on a page. It reads a parse5 tree with the allowlists of
// runner/guard.js (the guard that stands between a document and the sealed frame), and is stricter where a figure needs less: no links, no foreign
// content, no animation element (SMIL), one stylesheet that is scoped to the figure, and no motion outside the no-preference query. A figure passes
// only if serialising it and parsing it again gives the same tree, which is what a mutation attack (markup that parses differently the second time) cannot do.
import { parseFragment, serializeOuter } from 'parse5';
import { SVG_OK, attributeVerdict, cssAddressRefused, elementAllowed } from '../../../runner/guard.js';

const SVG_NS = 'http://www.w3.org/2000/svg', HTML_NS = 'http://www.w3.org/1999/xhtml';
export const MAX = { bytes: 200_000, nodes: 6000, attr: 4000, style: 24_000 };
const INSIDE = new Set('figure figcaption style label input ol ul li details summary table thead tbody tfoot tr th td caption p span'.split(' '));
// The svg attributes that run, focus or edit; attributeVerdict passes every other svg attribute, so these are named here.
const SVG_DENY = new Set('tabindex autofocus contenteditable popover inert draggable accesskey hidden slot part is'.split(' '));
const ANIM = /^(animation|transition)/;

// What a scoped stylesheet may set: layout and text of a figure, and the animation of a visual.
const PROPS = new Set(`margin margin-top margin-bottom margin-left margin-right padding padding-top padding-bottom padding-left padding-right background border border-radius color font
  display width max-width height opacity cursor outline outline-offset text-align font-weight border-collapse list-style font-size line-height
  animation animation-play-state`.split(/\s+/));

export const words = (s) => String(s).replace(/\s+/g, ' ').trim();
const kids = (n) => n.childNodes ?? [];
const attrOf = (n, k) => n.attrs?.find((a) => a.name === k)?.value;
const isEl = (n) => typeof n.tagName === 'string';
function* walk(n) { yield n; for (const c of kids(n)) yield* walk(c); if (n.content) yield* walk(n.content); }

// The server's one style on the figure: paint containment clips whatever a figure's rules draw (outline, overflowing child) to its own box; `contain` is not an allowed property, so no rule can undo it.
const CONTAIN = /^\s*contain\s*:\s*paint\s*;?\s*$/i;

/** A figure's name is put in selectors and ids: it is a short lowercase word or nothing is built from it. */
export const REF = /^[a-z][a-z0-9-]{0,23}$/;

/** The problem with a figure's stylesheet, or null. */
export function cssProblem(css, ref) {
  if (!REF.test(String(ref))) return 'a figure name that is not ours';
  if (css.length > MAX.style) return 'the stylesheet is too large';
  if (/[\\<>]|\/\*|@import|@font-face|@charset|@namespace|expression\s*\(|-moz-binding|behavior\s*:/i.test(css)) return 'the stylesheet uses a construct a figure may not';
  if (cssAddressRefused(css)) return 'the stylesheet reaches an outside address';
  const scope = `figure[data-herc-visual="${ref}"]`;
  const kf = new RegExp(`^hv-${ref}-[a-z0-9-]+$`);
  let i = 0;
  const block = (s, from) => { let d = 0; for (let j = from; j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && !--d) return j; } return -1; };
  function rules(s, inMotion) {
    let k = 0;
    while (k < s.length) {
      if (/\s/.test(s[k])) { k++; continue; }
      const o = s.indexOf('{', k);
      if (o < 0) return 'a rule without a block';
      const head = s.slice(k, o).trim(), close = block(s, o);
      if (close < 0) return 'a block that never closes';
      const body = s.slice(o + 1, close);
      if (head.startsWith('@')) {
        if (/^@media \(prefers-reduced-motion: (no-preference|reduce)\)$/.test(head)) {
          if (inMotion) return 'a query inside a query';
          const p = rules(body, head.includes('no-preference') ? 'yes' : 'reduce'); if (p) return p;
        } else if (head.startsWith('@keyframes ')) {
          if (inMotion !== 'yes') return 'keyframes outside the no-preference query';
          if (!kf.test(head.slice(11))) return 'keyframes not named for the figure';
          let rest = body;
          for (const m of body.matchAll(/([\d.%,\s]+)\{([^{}]*)\}/g)) { const pr = decls(m[2], true); if (pr) return pr; rest = rest.replace(m[0], ''); }
          if (rest.trim()) return 'keyframes of an unreadable shape';
        } else return `the at-rule ${head.split(/\s/)[0]} is not allowed`;
      } else {
        if (!/^[\w\s.#>+~*:\-[\]="'(),|^$]+$/.test(head)) return 'a selector with a character not allowed';
        const sels = head.split(',').map((x) => x.trim());
        // After the scope only the end of the selector, a space or a child combinator may follow: `.hv ~ *` or `[attr] + *` would reach the page's own blocks after the figure.
        for (const sel of sels) if (!sel.startsWith(scope) || !/^(\s|>|$)/.test(sel.slice(scope.length)) || /^\s*[~+]/.test(sel.slice(scope.length))) return `a selector outside the figure: ${sel.slice(0, 40)}`;
        const pr = decls(body, inMotion === 'yes'); if (pr) return pr;
      }
      k = close + 1;
    }
    return null;
  }
  function decls(body, motion) {
    for (const d of body.split(';')) {
      const t = d.trim();
      if (!t) continue;
      const c = t.indexOf(':');
      if (c < 0) return 'a declaration without a colon';
      const name = t.slice(0, c).trim().toLowerCase(), value = t.slice(c + 1);
      if (!PROPS.has(name)) return `the property ${name.slice(0, 30)} is not allowed`;
      if (ANIM.test(name) && !motion) return 'motion outside the no-preference query';
      if (/@|url\(|image-set|var\(/i.test(value)) return `a value that reaches outside (${name})`;
      if (name === 'display' && !/^\s*(block|inline-block|none)\s*$/i.test(value)) return 'a display value a figure may not use';
      // Up to 4px: the pause label's 2px focus ring with its 2px offset, inside the figure's paint containment.
      if (name === 'outline' && !/^\s*(?:(\d*\.?\d+)px)?(?:\s+(?:solid|dashed|dotted|none))?(?:\s+(?:#[0-9a-f]{3,8}|[a-z]+))?\s*$/i.test(value)) return 'an outline a figure may not draw';
      if (name === 'outline' && Number(/(\d*\.?\d+)px/.exec(value)?.[1] ?? 0) > 4) return 'an outline wider than the focus ring';
      if (name === 'outline-offset' && !(/^\s*(\d*\.?\d+)px\s*$/.test(value) && parseFloat(value) <= 4)) return 'an outline offset wider than the focus ring';
      if (name.startsWith('margin') && !value.trim().split(/\s+/).every((v) => v === 'auto' || /^\d*\.?\d+(px|em|rem|%)?$/.test(v))) return 'a margin that is not a plain non-negative length';
    }
    return null;
  }
  return rules(css, false);
}

/**
 * root: a parse5 element (a `figure` the server made). Returns a problem, or null. `ref` is the figure's own name.
 */
export function figureProblem(root, ref) {
  if (!REF.test(String(ref)) || root.tagName !== 'figure' || attrOf(root, 'data-herc-visual') !== ref) return 'not a visual figure';
  const idPrefix = `hv-${ref}-`;
  // The figure's own attributes are the four the server writes (and the engine's block id): a style, id or handler here would sit outside every other check.
  for (const a of root.attrs) if (!['class', 'data-herc-visual', 'data-herc-kind', 'data-herc-spec', 'data-b'].includes(a.name) && !(a.name === 'style' && CONTAIN.test(a.value))) return `the figure carries ${a.name.slice(0, 20)}`;
  if (!CONTAIN.test(attrOf(root, 'style') ?? '')) return 'a figure without the server\'s paint containment';
  const seen = new Set(), links = [];
  let nodes = 0, styles = 0;
  for (const n of walk(root)) {
    if (n === root) continue;
    nodes++;
    if (nodes > MAX.nodes) return 'more elements than a figure may hold';
    if (n.nodeName === '#comment') return 'a comment';
    if (n.nodeName === '#documentType' || n.nodeName === 'template') return 'markup a figure may not hold';
    if (!isEl(n)) continue;
    const ns = n.namespaceURI === SVG_NS ? 1 : n.namespaceURI === HTML_NS ? 0 : -1;
    if (ns < 0) return `foreign content (${n.tagName})`;
    const p = n.parentNode;
    if (ns === 1 && p && p.namespaceURI === HTML_NS && n.tagName !== 'svg') return `${n.tagName} is outside its svg`;
    if (ns === 0 && p && p.namespaceURI === SVG_NS) return `${n.tagName} breaks out of the svg`;
    const tag = n.tagName;
    if (ns === 0 && tag === 'figure') return 'a figure inside the figure';
    if (ns === 0 && !INSIDE.has(tag)) return `the element ${tag} is not allowed in a figure`;
    if (ns === 1 && (!SVG_OK.has(tag) || tag === 'style' || tag === 'use')) return `the svg element ${tag} is not allowed`;
    if (!elementAllowed(ns, tag)) return `the element ${tag} is refused`;
    if (ns === 0 && tag === 'style') { styles++; if (styles > 1 || p !== root) return 'a figure holds one stylesheet, directly in it'; const css = kids(n).map((c) => c.value ?? '').join(''); const bad = cssProblem(css, ref); if (bad) return bad; }
    for (const a of n.attrs) {
      if (a.name.length > 60 || a.value.length > MAX.attr && a.name !== 'data-herc-spec' && a.name !== 'd' && a.name !== 'points') return `the attribute ${a.name.slice(0, 20)} is too long`;
      const low = a.name.toLowerCase();
      if (a.prefix || a.namespace) return `the namespaced attribute ${a.name}`;
      if (/^xmlns|^xlink/.test(low)) return 'a namespace attribute';
      if (ns === 1 && SVG_DENY.has(low)) return `the svg attribute ${low}`;
      if (low.startsWith('data-') && !low.startsWith('data-herc-')) return `the attribute ${low}`;
      if (ns === 0 && tag === 'input' && low === 'type' && a.value !== 'checkbox') return 'an input that is not a checkbox';
      const probe = { namespaceURI: n.namespaceURI, localName: tag };
      const bad = attributeVerdict(probe, a.name, a.value);
      if (bad) return `${a.name} on ${tag}: ${bad}`;
      // The server writes no style attribute on an html element or on an svg placed in html; one there could lift a box out of the page flow, which no stylesheet rule may.
      if (low === 'style' && (ns === 0 || (tag === 'svg' && p?.namespaceURI === HTML_NS))) return `a style attribute on ${tag}`;
      if (a.name === 'style' && /[\\]|expression|behavior|-moz-binding/i.test(a.value)) return 'a style attribute that uses a construct a figure may not';
      if (low === 'id') { if (!a.value.startsWith(idPrefix) || !/^[\w-]+$/.test(a.value) || seen.has(a.value)) return `an id outside the figure's own: ${a.value.slice(0, 30)}`; seen.add(a.value); }
      if (low === 'class' && !/^[\w -]*$/.test(a.value)) return 'a class of odd characters';
      if (low === 'href') links.push(a.value.slice(1));
      if ((low === 'for' || low === 'aria-labelledby') && !a.value.split(/\s+/).every((x) => x.startsWith(idPrefix))) return `${low} names an id outside the figure`;
    }
    if (ns === 0 && tag === 'input' && attrOf(n, 'type') !== 'checkbox') return 'an input that is not a checkbox';
  }
  for (const l of links) if (!seen.has(l)) return `a link to #${l.slice(0, 30)}, which the figure does not hold`;
  return null;
}

/** A parse5 fragment of `html`, with source offsets. */
export const fragmentOf = (html) => parseFragment(html, { sourceCodeLocationInfo: true });

/** The top-level visual figures of an html string: [{ node, start, end, ref }]; a figure inside another is not looked for (the guard refuses it). */
export function figuresIn(html) {
  const out = [];
  for (const n of walk(fragmentOf(html))) if (isEl(n) && n.tagName === 'figure' && attrOf(n, 'data-herc-visual') !== undefined) out.push({ node: n, start: n.sourceCodeLocation.startOffset, end: n.sourceCodeLocation.endOffset, ref: attrOf(n, 'data-herc-visual') });
  return out;
}

/**
 * The server's figure, guarded: the problem or null. A figure passes only when it is valid and survives serialise then parse unchanged (no mutation),
 * and when it is the only thing in `html`.
 */
export function guardFigureHtml(html, ref) {
  if (Buffer.byteLength(html) > MAX.bytes) return 'the figure is too large';
  const frag = fragmentOf(html);
  const top = kids(frag).filter((n) => n.nodeName !== '#text' || n.value.trim());
  if (top.length !== 1 || !isEl(top[0])) return 'a figure is one element';
  const p = figureProblem(top[0], ref);
  if (p) return p;
  const once = serializeOuter(top[0]);
  const again = kids(parseFragment(once)).find(isEl);
  if (!again || serializeOuter(again) !== once) return 'the figure does not survive being parsed twice';
  const p2 = figureProblem(again, ref);
  return p2 ? `after a second parse: ${p2}` : null;
}

/** Model-written <svg> that is not a server figure: element, attribute and address rules only. */
export function strayProblem(html) {
  const frag = fragmentOf(html);
  for (const n of walk(frag)) {
    if (!isEl(n)) continue;
    if (n.tagName === 'figure' && attrOf(n, 'data-herc-visual') !== undefined) continue;
    if (n.namespaceURI !== SVG_NS) continue;
    let inside = false;
    for (let p = n.parentNode; p; p = p.parentNode) if (isEl(p) && p.tagName === 'figure' && attrOf(p, 'data-herc-visual') !== undefined) inside = true;
    if (inside) continue;
    if (!SVG_OK.has(n.tagName) || n.tagName === 'style') return `the svg element ${n.tagName} is not allowed`;
    for (const a of n.attrs) {
      const low = a.name.toLowerCase();
      if (SVG_DENY.has(low)) return `the svg attribute ${low}`;
      const bad = attributeVerdict({ namespaceURI: n.namespaceURI, localName: n.tagName }, a.name, a.value);
      if (bad) return `${a.name} on ${n.tagName}: ${bad}`;
    }
  }
  return null;
}
