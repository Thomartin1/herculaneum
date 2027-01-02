// What a proposal may not get approved by its own requester: a change to anything that runs, leaves the page or makes the browser fetch an address.
// A downloaded copy runs without the viewer's seal, so whatever it fetches reaches the address's owner.
import { createHash } from 'node:crypto';
import { parse, serializeOuter, defaultTreeAdapter } from 'parse5';
import { cssAddressRefused } from '../runner/guard.js';

const ACTIVE_TAGS = new Set(['script', 'style']);
// Attributes that run code, point the page somewhere else or make the browser fetch an address; every on* handler counts too.
// poster, background (body and table parts), ping (sent on a click) and object data were seen fetching in Chrome 161, Firefox 162 and WebKit 27.2
// (ping in Chrome and WebKit; Firefox sends none by default). attributionsrc is requested by Chrome's Attribution Reporting where that API is still on.
// lowsrc, longdesc, dynsrc, manifest, codebase, archive, classid and profile fetched nothing in any of the three, so they are not listed.
const ACTIVE_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'srcdoc', 'poster', 'background', 'ping', 'attributionsrc']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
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

// A part's key lists where it sits, then its element's namespace, names and value as JSON, so no two different parts share one: a tag or an
// attribute name may hold @ or = (<a@b onclick> against <a b@onclick>), an SVG link's href and xlink:href differ only in the attribute's
// namespace, a script or an a inside math is not the HTML element of that name (a script there runs nothing), and a part inside a template
// runs and fetches nothing until its template becomes a shadow root.
const partKey = (...fields) => JSON.stringify(fields);

// Seen in Chrome 161, Firefox 162 and WebKit 27.2: the parser turns a template whose shadowrootmode is open or closed, in any case, into a
// shadow root on the element it was opened in, where its scripts, handlers and fetches run, but only when that element takes a shadow root
// (div, span, p, section, body, a heading or a custom element; not a, em, li, td, table or head) and holds none yet. Any other template keeps
// its content inert. So a part inside such a template is keyed with that element and the template's place among such templates in it, not
// checked against a list of the elements that take one: moving the template, or removing one before it, counts whichever elements a browser accepts.
const INERT = 'inert';
const shadowMode = (el) => /^(open|closed)$/i.test(attr(el, 'shadowrootmode') ?? '');

// The element a template was opened in, read when the parser inserts it: on misnested markup (<b><div><template ...></b>) parse5 later moves
// the template into a new b, while a browser has already made the div its shadow host and never inserts the template.
function parseNotingHosts(html) {
  const hosts = new Map(), counts = new Map();
  const note = (parent, n) => {
    if (n.tagName !== 'template' || n.namespaceURI !== HTML_NS || hosts.has(n)) return;
    if (!shadowMode(n)) return hosts.set(n, null);
    const k = counts.get(parent) ?? 0;
    counts.set(parent, k + 1);
    hosts.set(n, [parent.namespaceURI ?? null, parent.tagName ?? null, k]);
  };
  const treeAdapter = {
    ...defaultTreeAdapter,
    appendChild(parent, n) { note(parent, n); defaultTreeAdapter.appendChild(parent, n); },
    insertBefore(parent, n, ref) { note(parent, n); defaultTreeAdapter.insertBefore(parent, n, ref); },
  };
  return { root: parse(html, { treeAdapter }), hosts };
}

// Templates that become shadow roots can nest as deep as the page does: a part names the hosts around it by one digest of the chain, built from
// the chain's digest one level up, so a level costs one hash and not a copy of every host above it.
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const within = (where, host) => sha256(JSON.stringify([where, host]));

const digests = new WeakMap();
const holds = (n) => n.childNodes !== undefined;
/** A digest of an element's markup: its names, attributes and everything under it. Worked out from the deepest unread node up and remembered, so each node is hashed once. */
function markupDigest(el) {
  const stack = [el];
  while (stack.length) {
    const x = stack[stack.length - 1];
    if (digests.has(x)) { stack.pop(); continue; }
    const inner = x.content ? [...x.childNodes, x.content] : x.childNodes;
    const before = stack.length;
    for (const c of inner) if (holds(c) && !digests.has(c)) stack.push(c);
    if (stack.length > before) continue;
    stack.pop();
    const body = inner.map((c) => (holds(c) ? digests.get(c) : [c.nodeName, c.value ?? c.data ?? '']));
    digests.set(x, sha256(JSON.stringify([x.nodeName, x.namespaceURI ?? null, (x.attrs ?? []).map((a) => [a.namespace ?? '', a.name, a.value]), body])));
  }
  return digests.get(el);
}
// An element read whole is keyed by its markup. An HTML script or style holds only text and a link or meta nothing, but an SVG or MathML script
// or style and an SVG set or animate may hold elements, and such parts may nest inside each other: those are keyed by the digest of their
// markup, so a part is not copied again for every part around it. Their text is their own text children, which is what a browser reads of them.
function whole(n) {
  if (!n.childNodes.some(holds)) { const text = serializeOuter(n); return { key: text, text }; }
  return { key: `digest ${markupDigest(n)}`, text: n.childNodes.map((c) => (c.nodeName === '#text' ? c.value : '')).join('') };
}

// Each part with its key and what it changes (script, style or links), decided from the element and the attribute, never read back from the key.
// `where` is null outside templates, INERT inside any template without an open or closed shadowrootmode, else the digest of the hosts of the
// templates around the part. The walk keeps its own stack, in document order, since a page may nest deeper than the call stack.
function parts(html) {
  const out = [];
  const { root, hosts } = parseNotingHosts(html);
  const stack = [[root, null]];
  while (stack.length) {
    const [n, where] = stack.pop();
    if (typeof n.tagName === 'string') {
      if (ACTIVE_TAGS.has(n.tagName)) { const { key, text } = whole(n); out.push({ key: partKey(where, n.namespaceURI, key), text, kind: n.tagName }); }
      else if (linksWhole(n)) { const { key, text } = whole(n); out.push({ key: partKey(where, n.namespaceURI, key), text, kind: 'links' }); }
      for (const a of n.attrs) {
        const handler = a.name.startsWith('on');
        if (ACTIVE_ATTRS.has(a.name) || handler || fetchesOn(n, a) || loadsThroughCss(n, a)) out.push({ key: partKey(where, n.namespaceURI, n.tagName, a.namespace ?? '', a.name, a.value), kind: handler || (n.tagName === 'script' && a.name === 'src') ? 'script' : 'links' });
      }
    }
    if (n.content) {
      const host = hosts.get(n);
      stack.push([n.content, where === INERT || !host ? INERT : within(where, host)]);
    }
    const kids = n.childNodes ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], where]);
  }
  return out;
}

/** Every script, style or other element read whole and every sensitive attribute of a document, one string each that no other part shares, in document order. */
export function activeParts(html) {
  return parts(html).map((p) => p.key);
}

/** True when the two versions of a document differ in any script, style or sensitive attribute (added, removed, edited, reordered, or moved into or out of a template's inert content). */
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
