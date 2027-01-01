// What a proposal may not get approved by its own requester: a change to anything that runs or leaves the page.
import { parse, serializeOuter } from 'parse5';
import { cssAddressRefused } from '../runner/guard.js';

const ACTIVE_TAGS = new Set(['script', 'style']);
// Attributes that run code or point the page somewhere else; every on* handler counts too.
const ACTIVE_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'srcdoc']);
const SVG_NS = 'http://www.w3.org/2000/svg';
// A style attribute and an SVG element's presentation attributes (fill, filter, mask...) are CSS: a url() other than #id, an image-set() or a
// src() in one loads what it names, and a downloaded copy runs without the viewer's seal. Every SVG attribute is read, as the runner's guard reads them.
const loadsThroughCss = (el, a) => (a.name === 'style' || el.namespaceURI === SVG_NS) && cssAddressRefused(a.value);

// Each part with what it changes (script, style or links), decided here from the element and the attribute: the joined string cannot be read back,
// since an element's name may hold a hyphen (a custom element), an @ or an =.
function parts(html) {
  const out = [];
  const visit = (n) => {
    if (typeof n.tagName === 'string') {
      if (ACTIVE_TAGS.has(n.tagName)) out.push({ text: serializeOuter(n), kind: n.tagName });
      for (const a of n.attrs) {
        const handler = a.name.startsWith('on');
        if (ACTIVE_ATTRS.has(a.name) || handler || loadsThroughCss(n, a)) out.push({ text: `${n.tagName}@${a.name}=${a.value}`, kind: handler || (n.tagName === 'script' && a.name === 'src') ? 'script' : 'links' });
      }
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/** Every script/style element and every sensitive attribute of a document, one string each, in document order. */
export function activeParts(html) {
  return parts(html).map((p) => p.text);
}

/** True when the two versions of a document differ in any script, style or sensitive attribute (added, removed, edited or reordered). */
export function touchesActive(before, after) {
  const a = activeParts(before), b = activeParts(after);
  return a.length !== b.length || a.some((x, i) => x !== b[i]);
}

const COLOUR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\boklch\(|\bcolor\b|\bbackground|\bfill\b|\bstroke\b|--[\w-]+\s*:/i;
const declarations = (part) => part.replace(/<\/?style[^>]*>/gi, '').split(/[;{}]/).map((s) => s.trim()).filter(Boolean);
const only = (xs, ys, key = (x) => x) => { const left = ys.map(key); return xs.filter((x) => { const i = left.indexOf(key(x)); if (i < 0) return true; left.splice(i, 1); return false; }); };

/**
 * What a change to a page touches among the things a reader may want to look at twice, in words for a person:
 * { colours, styles, script, links }, each true when some script, style or sensitive attribute differs.
 * A differing declaration that names a colour sets colours, any other sets styles, so one item can set both; script and links are the ones that warrant a warning.
 */
export function activeChanges(before, after) {
  const a = parts(before), b = parts(after);
  const gone = only(a, b, (p) => p.text), added = only(b, a, (p) => p.text);
  const out = { colours: false, styles: false, script: false, links: false };
  for (const part of [...gone, ...added]) if (part.kind === 'script') out.script = true; else if (part.kind === 'links') out.links = true;
  const styleA = gone.filter((x) => x.kind === 'style').map((x) => x.text), styleB = added.filter((x) => x.kind === 'style').map((x) => x.text);
  if (styleA.length || styleB.length) {
    const da = styleA.flatMap(declarations), db = styleB.flatMap(declarations);
    const differing = [...only(da, db), ...only(db, da)];
    if (differing.some((d) => COLOUR.test(d))) out.colours = true;
    if (differing.some((d) => !COLOUR.test(d))) out.styles = true;
  }
  return out;
}
