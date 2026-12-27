// HTML <-> block tree. Every addressable element carries a stable id in `data-b`.
import { parse, parseFragment, serialize, serializeOuter, Tokenizer } from 'parse5';

export const ID_ATTR = 'data-b';

// Every element is addressable (cards, <div>s, custom elements, images, buttons, tables, ...), except:
//  - inline text-level tags (span, a, em, ...): they are part of their block's text, edited with replace/patch
//  - document plumbing (html, head, body, title, meta, link, base, template, noscript)
//  - anything inside <svg>, <math>, <head>, <template>, <noscript>: opaque. The <svg>/<math> element itself is addressable.
// <style> and <script> are addressable "parts" wherever they sit (edit them with `patch`).
export const INLINE_TAGS = new Set([
  'a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font',
  'i', 'ins', 'kbd', 'label', 'mark', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'slot',
]);
const PLUMBING_TAGS = new Set(['html', 'head', 'body', 'title', 'meta', 'link', 'base', 'template', 'noscript']);
const OPAQUE_TAGS = new Set(['head', 'svg', 'math', 'template', 'noscript']);
export const PART_TAGS = new Set(['style', 'script']);
export const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

const inOpaque = (n) => {
  for (let p = n.parentNode; p; p = p.parentNode) if (p.tagName && OPAQUE_TAGS.has(p.tagName)) return true;
  return false;
};
/** True for <svg>/<math> and everything inside them (their children are not blocks). */
export const isOpaqueNode = (n) => !!n && typeof n.tagName === 'string' && (OPAQUE_TAGS.has(n.tagName) || inOpaque(n));

export const isPart = (n) => !!n && typeof n.tagName === 'string' && PART_TAGS.has(n.tagName);
export const isBlock = (n) => {
  if (!n || typeof n.tagName !== 'string') return false;
  if (PART_TAGS.has(n.tagName)) return true;
  return !INLINE_TAGS.has(n.tagName) && !PLUMBING_TAGS.has(n.tagName) && !inOpaque(n);
};

/** Text of a node's subtree, whitespace collapsed. */
export function textOf(node) {
  let out = '';
  for (const n of walk(node)) if (n.nodeName === '#text') out += n.value;
  return out.replace(/\s+/g, ' ').trim();
}

export function getAttr(node, name) {
  return node.attrs?.find((a) => a.name === name)?.value;
}
export function setAttr(node, name, value) {
  const a = node.attrs.find((x) => x.name === name);
  if (a) a.value = value; else node.attrs.push({ name, value });
}
export function removeAttr(node, name) {
  node.attrs = node.attrs.filter((a) => a.name !== name);
}

export function* walk(node) {
  for (const c of node.childNodes ?? []) {
    yield c;
    yield* walk(c);
  }
}

/**
 * `wholeDoctype: false` writes the doctype back as parse5 does, with its name only: the way of every rewrite recorded before rewrites
 * kept the whole doctype, so that such a revision still replays to its recorded hash.
 */
export function parseDoc(html, { wholeDoctype = true } = {}) {
  const full = /<!doctype|<html[\s>]/i.test(html);
  const root = full ? parse(html) : parseFragment(html);
  return { root, full, source: full && wholeDoctype ? html : null };
}

/** A page's text as a browser reads its file: a leading byte-order mark only tells how the bytes are encoded. Left in, it would be the
 *  page's first character, and the parser would then ignore the doctype after it. */
export const pageText = (html) => (html.charCodeAt(0) === 0xfeff ? html.slice(1) : html);

/**
 * The page's doctype as it is written, or null. parse5 keeps only a doctype's name, but its public and system identifiers, and the
 * mistakes that force quirks mode, decide the mode a browser renders the page in. This runs parse5's own tokenizer, so it finds the
 * doctype the parser took: the first token that is neither whitespace nor a comment, and only if it is a doctype.
 */
function writtenDoctype(html) {
  let found = null;
  let done = false;
  // A token flushed in the same step as the one that stopped the tokenizer still arrives: `done` ignores it.
  const stop = () => { done = true; tokenizer.pause(); };
  const tokenizer = new Tokenizer({ sourceCodeLocationInfo: true }, {
    onDoctype(token) { if (!done) found = html.slice(token.location.startOffset, token.location.endOffset); stop(); },
    onComment() {}, onWhitespaceCharacter() {},
    onStartTag: stop, onEndTag: stop, onCharacter: stop, onNullCharacter: stop, onEof: stop,
  });
  tokenizer.write(html, true);
  // A doctype cut off by the end of the page has no closing >: written back as it is, it would take in the <html> written after it,
  // so it keeps its name only.
  return found?.endsWith('>') ? found : null;
}

export function serializeDoc({ root, source }) {
  const doctype = source ? writtenDoctype(source) : null;
  if (!doctype) return serialize(root);
  return root.childNodes.map((n) => (n.nodeName === '#documentType' ? doctype : serializeOuter(n))).join('');
}
export const outerHtml = (node) => serializeOuter(node);
export const innerHtml = (node) => serialize(node);

/** Parse an html snippet in the context of `parent` (so <tr> works under <tbody>, etc.). */
export function parseSnippet(html, parent) {
  const ctx = parent && parent.tagName ? parent : undefined;
  return ctx ? parseFragment(ctx, html) : parseFragment(html);
}

export function blocksIn(node) {
  const out = [];
  for (const n of walk(node)) if (isBlock(n)) out.push(n);
  return out;
}

export function indexBlocks(root) {
  const index = new Map();
  for (const n of walk(root)) {
    if (!isBlock(n)) continue;
    const id = getAttr(n, ID_ATTR);
    if (id) index.set(id, n);
  }
  return index;
}

export function blockAncestors(node) {
  const out = [];
  for (let p = node.parentNode; p; p = p.parentNode) {
    if (isBlock(p) && getAttr(p, ID_ATTR)) out.push(p);
  }
  return out;
}

export const isLeaf = (node) => blocksIn(node).length === 0;

export function stripIds(node) {
  for (const n of walk(node)) if (n.attrs) removeAttr(n, ID_ATTR);
}

/**
 * Give every block without a (unique) id a fresh one. Returns { assigned: [ids], nextId }.
 * Existing ids are preserved, so re-ingesting an already-identified document is a no-op.
 */
export function assignIds(root, nextId) {
  const seen = new Set();
  let n = nextId;
  for (const node of walk(root)) {
    if (!isBlock(node)) continue;
    const cur = getAttr(node, ID_ATTR);
    const m = cur && /^b(\d+)$/.exec(cur);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  const assigned = [];
  for (const node of walk(root)) {
    if (!isBlock(node)) continue;
    let id = getAttr(node, ID_ATTR);
    if (!id || seen.has(id)) {
      id = `b${n++}`;
      setAttr(node, ID_ATTR, id);
      assigned.push(id);
    }
    seen.add(id);
  }
  return { assigned, nextId: n };
}
