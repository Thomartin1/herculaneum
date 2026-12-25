// Scenarios never name block ids (the engine assigns them): they point at blocks with a locator, resolved against the
// current document.   [tag][#html-id][.class…][@n][~text]   e.g.  "p~Revenue grew"  "#total"  "tr.sum"  "li@2"  "script~function draw"
// @n on an ancestor picks the n-th such ancestor. Without @n, the innermost match wins, then the first in document order. A raw block id ("b12") passes through.
import { parseDoc, walk, isBlock, getAttr, textOf, ID_ATTR } from '../../src/blocks.js';

const RE = /^([a-zA-Z][\w-]*)?(?:#([\w-]+))?((?:\.[\w-]+)*)(?:@(\d+))?(?:~([\s\S]*))?$/;
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

export class LocateError extends Error {}

let memo = { html: null, out: null };
export function blocksOf(html) {
  if (memo.html === html) return memo.out;
  const out = [];
  for (const n of walk(parseDoc(html).root)) {
    if (!isBlock(n)) continue;
    const id = getAttr(n, ID_ATTR);
    if (id) out.push({ id, node: n, tag: n.tagName, text: norm(textOf(n)) });
  }
  memo = { html, out };
  return out;
}

const inside = (a, b) => { for (let p = a.parentNode; p; p = p.parentNode) if (p === b) return true; return false; };

/** Every block a locator matches, in document order. `nested` also keeps matches that contain other matches (for counting). */
export function findAll(html, loc, { nested = false } = {}) {
  if (/^b\d+$/.test(loc)) return [loc];
  // Parts are separated by spaces; only the last may carry ~text. When an ancestor needs text too, separate parts with " >> ".
  const cut = loc.indexOf('~');
  const chain = loc.includes(' >> ') ? loc.split(' >> ').map((x) => x.trim()) : (cut < 0 ? loc : loc.slice(0, cut)).trim().split(/\s+/).filter(Boolean);
  const last = loc.includes(' >> ') ? chain.pop() : (chain.pop() ?? '') + (cut < 0 ? '' : loc.slice(cut));
  const all = blocksOf(html);
  const match = (part) => {
    const m = RE.exec(part);
    if (!m || !part) throw new LocateError(`bad locator "${loc}"`);
    const [, tag, hid, cls, , text] = m;
    const classes = cls ? cls.slice(1).split('.') : [];
    const want = text === undefined ? null : norm(text);
    return all.filter((b) => (!tag || b.tag === tag.toLowerCase())
      && (!hid || getAttr(b.node, 'id') === hid)
      && classes.every((c) => (getAttr(b.node, 'class') ?? '').split(/\s+/).includes(c))
      && (want === null || b.text.includes(want)));
  };
  let hits = match(last);
  // "table#plans tbody tr": each earlier part must be an ancestor, outermost first.
  for (const part of chain.reverse()) { let anc = match(part); const n = RE.exec(part)[4]; if (n !== undefined) anc = anc.slice(Number(n), Number(n) + 1); hits = hits.filter((h) => anc.some((a) => inside(h.node, a.node))); }
  if (RE.exec(last)[4] === undefined && !nested) hits = hits.filter((h) => !hits.some((o) => o !== h && inside(o.node, h.node)));
  return hits.map((h) => h.id);
}

export function locate(html, loc) {
  const all = findAll(html, loc);
  const tail = loc.includes(' >> ') ? loc.split(' >> ').pop() : loc;
  const n = Number(/@(\d+)(?:~|$)/.exec(tail.includes('~') ? tail.slice(0, tail.indexOf('~')) : tail)?.[1] ?? 0);
  if (!all[n]) throw new LocateError(`nothing matches "${loc}"`);
  return all[n];
}

const KEYS = ['block', 'after', 'appendTo', 'prependTo'];
/** Ops written with locators -> ops with block ids. */
export function resolveOps(html, ops) {
  return ops.map((op) => {
    const o = { ...op };
    for (const k of KEYS) if (typeof o[k] === 'string') o[k] = locate(html, o[k]);
    if (Array.isArray(o.absorb)) o.absorb = o.absorb.map((x) => locate(html, x));
    if (o.scope?.blocks) o.scope = { ...o.scope, blocks: o.scope.blocks.map((x) => locate(html, x)) };
    if (typeof o.scope?.within === 'string') o.scope = { ...o.scope, within: locate(html, o.scope.within) };
    return o;
  });
}
