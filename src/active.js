// What a proposal may not get approved by its own requester: a change to anything that runs, leaves the page or makes the browser fetch an address.
// A downloaded copy runs without the viewer's seal, so whatever it fetches reaches the address's owner.
import { parse, serializeOuter } from 'parse5';
import { cssAddressRefused } from '../runner/guard.js';

const ACTIVE_TAGS = new Set(['script', 'style']);
// Attributes that run code, point the page somewhere else or make the browser fetch an address; every on* handler counts too.
// poster, background (body and table parts), ping (sent on a click) and object data were seen fetching in Chrome 161, Firefox 162 and WebKit 27.2
// (ping in Chrome and WebKit; Firefox sends none by default). attributionsrc is requested by Chrome's Attribution Reporting where that API is still on.
// lowsrc, longdesc, dynsrc, manifest, codebase, archive, classid and profile fetched nothing in any of the three, so they are not listed.
const ACTIVE_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'srcdoc', 'poster', 'background', 'ping', 'attributionsrc']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const attr = (el, name) => el.attrs.find((a) => a.name === name)?.value;
// data is an address on object alone; on any other element it is a plain name.
const fetchesOn = (el, a) => a.name === 'data' && el.tagName === 'object';
// Read whole like script and style, so a change to any of their attributes counts, and named as links: a link (its rel, as or disabled decides
// whether its href is fetched at all), a meta http-equiv pragma (refresh sends the page to its url), and an SVG set or animate whose
// attributeName is href, which makes the image, use or feImage it sits in fetch its to, from, by or values.
const linksWhole = (el) => el.tagName === 'link'
  || (el.tagName === 'meta' && attr(el, 'http-equiv') !== undefined)
  || (el.namespaceURI === SVG_NS && (el.tagName === 'set' || el.tagName === 'animate') && /^(xlink:)?href$/i.test((attr(el, 'attributeName') ?? '').trim()));
// A style attribute and an SVG element's presentation attributes (fill, filter, mask...) are CSS: a url() other than #id, an image-set() or a
// src() in one loads what it names. Every SVG attribute is read, as the runner's guard reads them.
const loadsThroughCss = (el, a) => (a.name === 'style' || el.namespaceURI === SVG_NS) && cssAddressRefused(a.value);

// A part's key lists its element's namespace, names and value as JSON, so no two different parts share one: a tag or an attribute name may
// hold @ or = (<a@b onclick> against <a b@onclick>), an SVG link's href and xlink:href differ only in the attribute's namespace, and a script
// or an a inside math is not the HTML element of that name (a script there runs nothing).
const partKey = (...fields) => JSON.stringify(fields);

// Each part with its key and what it changes (script, style or links), decided from the element and the attribute, never read back from the key.
function parts(html) {
  const out = [];
  const visit = (n) => {
    if (typeof n.tagName === 'string') {
      if (ACTIVE_TAGS.has(n.tagName)) { const text = serializeOuter(n); out.push({ key: partKey(n.namespaceURI, text), text, kind: n.tagName }); }
      else if (linksWhole(n)) { const text = serializeOuter(n); out.push({ key: partKey(n.namespaceURI, text), text, kind: 'links' }); }
      for (const a of n.attrs) {
        const handler = a.name.startsWith('on');
        if (ACTIVE_ATTRS.has(a.name) || handler || fetchesOn(n, a) || loadsThroughCss(n, a)) out.push({ key: partKey(n.namespaceURI, n.tagName, a.namespace ?? '', a.name, a.value), kind: handler || (n.tagName === 'script' && a.name === 'src') ? 'script' : 'links' });
      }
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/** Every script, style or other element read whole and every sensitive attribute of a document, one string each that no other part shares, in document order. */
export function activeParts(html) {
  return parts(html).map((p) => p.key);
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
  const gone = only(a, b, (p) => p.key), added = only(b, a, (p) => p.key);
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
