// HTML <-> block tree. Every addressable element carries a stable id in `data-b`.
import { parse, parseFragment, serialize, serializeOuter, Tokenizer } from 'parse5';
import { textIn } from './tree.js';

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

const opensOpaque = (n) => !!n.tagName && OPAQUE_TAGS.has(n.tagName);
const inOpaque = (n) => {
  for (let p = n.parentNode; p; p = p.parentNode) if (opensOpaque(p)) return true;
  return false;
};
/** True for <svg>/<math> and everything inside them (their children are not blocks). */
export const isOpaqueNode = (n) => !!n && typeof n.tagName === 'string' && (OPAQUE_TAGS.has(n.tagName) || inOpaque(n));

export const isPart = (n) => !!n && typeof n.tagName === 'string' && PART_TAGS.has(n.tagName);
/** Whether `n` is a block, given whether an opaque element holds it: walks pass that down instead of reading every node's ancestors again. */
const blockAt = (n, opaque) => typeof n.tagName === 'string' && (PART_TAGS.has(n.tagName) || (!INLINE_TAGS.has(n.tagName) && !PLUMBING_TAGS.has(n.tagName) && !opaque));
export const isBlock = (n) => !!n && blockAt(n, inOpaque(n));

/** Text of a node's subtree, whitespace collapsed. */
export function textOf(node) {
  return textIn(node).replace(/\s+/g, ' ').trim();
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

/** Every node under `node` in document order, not entering a template's content. A page may nest deeper than the call stack, so the walk keeps its own. */
export function* walk(node) {
  const stack = [...(node.childNodes ?? [])].reverse();
  while (stack.length) {
    const n = stack.pop();
    yield n;
    const kids = n.childNodes;
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

/** The blocks under `node` in document order, each read once: whether an opaque element holds a node is carried down from its parent. */
function* blocksUnder(node) {
  const stack = [];
  const push = (n, opaque) => { const kids = n.childNodes; if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], opaque]); };
  push(node, opensOpaque(node) || inOpaque(node));
  while (stack.length) {
    const [n, opaque] = stack.pop();
    if (blockAt(n, opaque)) yield n;
    push(n, opaque || opensOpaque(n));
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

/**
 * How deep a stored page's elements may nest. Chrome 161, Firefox 162 and WebKit 27.2 all stop nesting at 512 or 513 levels and put deeper
 * elements beside the deepest, so a deeper page never shows as written. Refusing one keeps the costs that grow with each level (reading
 * a block's ancestors, copying a block's markup with everything in it) bounded for every page stored since.
 */
export const MAX_NESTING = 512;

/**
 * The level of the deepest element in a parsed page, counted as a browser builds it: <html> is level 1, so the top elements of a page
 * written without one are level 3 (inside <html> and <body>), and a template's content counts on from its template. `start` is the
 * level of `root` itself.
 */
export function nestingOf(root, start = 0) {
  let deepest = start;
  const stack = [[root, start]];
  while (stack.length) {
    const [n, level] = stack.pop();
    if (level > deepest) deepest = level;
    if (n.content) stack.push([n.content, level]);
    const kids = n.childNodes;
    if (kids) for (const k of kids) if (k.tagName) stack.push([k, level + 1]);
  }
  return deepest;
}

/** `nestingOf` for a page from `parseDoc`. */
export const pageNesting = ({ root, full }) => nestingOf(root, full ? 0 : 2);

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
  return [...blocksUnder(node)];
}

export function indexBlocks(root) {
  const index = new Map();
  for (const n of blocksUnder(root)) {
    const id = getAttr(n, ID_ATTR);
    if (id) index.set(id, n);
  }
  return index;
}

/** The blocks with an id that hold `node`, nearest first. */
export function blockAncestors(node) {
  const chain = [];
  for (let p = node.parentNode; p; p = p.parentNode) chain.push(p);
  // Read from the top down, so each ancestor knows whether an opaque element holds it without climbing the chain again.
  const out = [];
  let opaque = false;
  for (let i = chain.length - 1; i >= 0; i--) {
    const p = chain[i];
    if (blockAt(p, opaque) && getAttr(p, ID_ATTR)) out.push(p);
    opaque ||= opensOpaque(p);
  }
  return out.reverse();
}

export const isLeaf = (node) => blocksUnder(node).next().done;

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
  for (const node of blocksUnder(root)) {
    const cur = getAttr(node, ID_ATTR);
    const m = cur && /^b(\d+)$/.exec(cur);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  const assigned = [];
  for (const node of blocksUnder(root)) {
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
