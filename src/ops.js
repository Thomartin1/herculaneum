// Pure operation engine: apply a batch of block-addressed ops to a document state, atomically.
//
// Ops (addressed by stable block id, never by text position):
//   replace   { block, html, expect? }              inner HTML of a leaf block                       expect = content version v
//   patch     { block, find, replace, all? }        exact text edit inside a leaf block / part       conflicts only if `find` no longer matches
//   attr      { block, set?, remove?, expect? }     change attributes (class, style, ...)            expect = format version f
//   insert    { after | appendTo | prependTo, html }  new block(s)
//   delete    { block, expect? }                    a block and its subtree                          expect = subtree version sv
//   move      { block, after | appendTo | prependTo, expect? }   same id, new position
//   split     { block, html: [a, b, ...], expect? } one leaf block becomes several; first keeps the id
//   merge     { block, absorb: [ids], html, expect? } leaf blocks fold into `block`
//   transform { find, replace, scope?, wholeWord?, caseSensitive? }  find/replace over text, expanded at apply time
//   rewrite   { html, expect?, doctype? }           whole document; blocks are re-matched so ids survive
//             doctype 'whole' (set on every rewrite written since 26 Dec 2026) keeps the page's doctype as written and drops a leading
//             byte-order mark; without it, a rewrite recorded before replays as it was recorded: the doctype's name only, the mark kept.
//
// Each block carries three counters: v (its text), f (its attributes/format) and sv (anything in its
// subtree). Text edits bump v, attribute edits bump f, and both bump sv on the block and its ancestors.
// So a colour change never stales a wording proposal, two edits to sibling paragraphs never conflict,
// and deleting a section conflicts with an edit inside it.

import { createHash } from 'node:crypto';
import {
  ID_ATTR, getAttr, setAttr, removeAttr, parseDoc, pageText, serializeDoc, outerHtml, innerHtml, parseSnippet, indexBlocks,
  blockAncestors, blocksIn, isLeaf, stripIds, assignIds, walk, isBlock, isPart, isOpaqueNode, VOID_TAGS, textOf, MAX_NESTING, nestingOf,
  pageNesting,
} from './blocks.js';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export class OpError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'OpError';
    this.code = code; // 'stale' | 'missing' | 'invalid' | 'noop'
    Object.assign(this, extra);
  }
}

/**
 * Refuse a page whose elements nest deeper than `limit` (see MAX_NESTING). A page stored deeper before the limit existed may be edited
 * as long as the edit nests nothing deeper than the page already does, so its limit is its own depth.
 */
function refuseDeeper(level, limit) {
  if (level <= limit) return;
  throw new OpError('invalid', limit > MAX_NESTING
    ? `this change nests elements ${level} levels deep, deeper than the page already does (${limit})`
    : `this page nests elements ${level} levels deep; a page may nest them at most ${MAX_NESTING} levels deep, as deep as browsers build them`);
}

export const OP_KINDS = new Set(['replace', 'patch', 'attr', 'insert', 'delete', 'move', 'split', 'merge', 'transform', 'rewrite']);
/** Ops that change structure; everything else keeps the block tree as it is. */
export const STRUCTURAL = new Set(['insert', 'delete', 'move', 'split', 'merge', 'rewrite']);
const SPLITTABLE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'dt', 'dd', 'td', 'th', 'figcaption']);
const ATTR_NAME = /^[A-Za-z_:][-A-Za-z0-9_:.]*$/;
const GROUP = { replace: 'content', split: 'content', merge: 'content', patch: 'patch', attr: 'attr', move: 'move', delete: 'delete' };

function clash(prev, kind) {
  if (!prev) return false;
  if (kind === 'delete' || prev.has('delete')) return true;
  if (kind === 'content') return prev.has('content') || prev.has('patch');
  if (kind === 'patch') return prev.has('content');
  return prev.has(kind);
}

const hasPos = (op) => 'after' in op || 'appendTo' in op || 'prependTo' in op;

export function validateShape(ops, { trusted = false } = {}) {
  if (!Array.isArray(ops) || ops.length === 0) throw new OpError('invalid', 'ops must be a non-empty array');
  const seen = new Map();
  for (const op of ops) {
    if (!op || typeof op !== 'object' || !OP_KINDS.has(op.op)) throw new OpError('invalid', `unknown op ${op?.op}`);
    const bad = (m, extra) => { throw new OpError('invalid', m, extra); };
    const str = (v) => typeof v === 'string';
    switch (op.op) {
      case 'replace': if (!str(op.block) || !str(op.html)) bad('replace needs block and html'); break;
      case 'delete': if (!str(op.block)) bad('delete needs a block id'); break;
      case 'patch':
        if (!str(op.block) || !str(op.find) || op.find === '' || !str(op.replace)) bad('patch needs block, a non-empty find and a replace string');
        break;
      case 'attr': {
        if (!str(op.block)) bad('attr needs a block id');
        const set = op.set ?? {}; const remove = op.remove ?? [];
        if (typeof set !== 'object' || Array.isArray(set) || !Array.isArray(remove)) bad('attr set must be an object and remove an array');
        if (!Object.keys(set).length && !remove.length) bad('attr needs set or remove');
        for (const k of [...Object.keys(set), ...remove]) {
          if (!str(k) || !ATTR_NAME.test(k)) bad(`invalid attribute name ${k}`);
          if (k.toLowerCase() === ID_ATTR) bad(`${ID_ATTR} is managed by the engine`);
        }
        for (const v of Object.values(set)) if (!str(v)) bad('attribute values must be strings');
        if (remove.some((k) => k in set)) bad('an attribute cannot be set and removed in one op');
        break;
      }
      case 'insert':
        if (!str(op.html) || !op.html.trim()) bad('insert needs html');
        if (!hasPos(op)) bad('insert needs after, appendTo or prependTo');
        if (!trusted && (op.keepIds || op.meta)) bad('keepIds is reserved for engine-generated reverts');
        break;
      case 'move':
        if (!str(op.block) || !hasPos(op)) bad('move needs block and a destination');
        if (op.after === op.block || op.appendTo === op.block || op.prependTo === op.block) bad('cannot move a block into itself');
        break;
      case 'split':
        if (!str(op.block) || !Array.isArray(op.html) || op.html.length < 2 || !op.html.every((h) => str(h) && h.trim())) bad('split needs block and at least two non-empty html parts');
        break;
      case 'merge':
        if (!str(op.block) || !str(op.html) || !Array.isArray(op.absorb) || !op.absorb.length || !op.absorb.every(str) || op.absorb.includes(op.block)) bad('merge needs block, absorb ids and the merged html');
        break;
      case 'transform':
        if (!str(op.find) || !op.find || op.find.length > 500 || !str(op.replace)) bad('transform needs a find string (max 500 chars) and a replace string');
        if (op.scope && !(Array.isArray(op.scope.blocks) || str(op.scope.within))) bad('transform scope needs blocks or within');
        break;
      case 'rewrite':
        if (ops.length !== 1) bad('rewrite must be the only op in its batch');
        if (!str(op.html) || !op.html.trim()) bad('rewrite needs html');
        break;
      default: break;
    }
    const ids = [];
    if (op.block) ids.push([op.block, GROUP[op.op]]);
    if (op.op === 'merge') for (const a of op.absorb) ids.push([a, 'delete']);
    for (const [id, g] of ids) {
      if (!g) continue;
      const prev = seen.get(id);
      if (clash(prev, g)) throw new OpError('invalid', `block ${id} is targeted twice in one batch`, { blockId: id });
      (prev ?? seen.set(id, new Set()).get(id)).add(g);
    }
  }
  const deleted = new Set(ops.filter((o) => o.op === 'delete').map((o) => o.block));
  for (const op of ops) {
    if ((op.op === 'insert' || op.op === 'move') && op.after && deleted.has(op.after)) {
      throw new OpError('invalid', `${op.op} anchored on ${op.after}, which is deleted in the same batch`, { blockId: op.after });
    }
  }
}

const cloneMeta = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { f: 1, ...v }]));

const idOf = (n) => getAttr(n, ID_ATTR);
const rootContainer = (doc) => (doc.full ? [...walk(doc.root)].find((n) => n.tagName === 'body') : doc.root);

function positionOf(node) {
  const parent = node.parentNode;
  const sibs = parent.childNodes;
  let prev = null;
  for (let j = sibs.indexOf(node) - 1; j >= 0; j--) if (isBlock(sibs[j]) && idOf(sibs[j])) { prev = idOf(sibs[j]); break; }
  return { parent: isBlock(parent) && idOf(parent) ? idOf(parent) : null, prev };
}

const countOf = (text, find) => (text.length ? text.split(find).length - 1 : 0);
const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function transformRegExp(op) {
  const body = op.wholeWord ? `(?<![\\p{L}\\p{N}_])${escRe(op.find)}(?![\\p{L}\\p{N}_])` : escRe(op.find);
  return new RegExp(body, `gu${op.caseSensitive === false ? 'i' : ''}`);
}

const tokens = (s) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Replace a whole document while keeping ids: match new blocks to old ones by id, text, similarity, then children. */
function applyRewrite(state, op, { checkExpect, nesting }) {
  if (checkExpect && op.expect !== undefined && op.expect !== sha256(state.html)) {
    throw new OpError('stale', 'the document changed since this rewrite was written');
  }
  const oldDoc = parseDoc(state.html);
  const nd = op.doctype === 'whole' ? parseDoc(pageText(op.html)) : parseDoc(op.html, { wholeDoctype: false });
  if (nesting !== Infinity) refuseDeeper(pageNesting(nd), Math.max(nesting, pageNesting(oldDoc)));
  const oldBlocks = blocksIn(oldDoc.root);
  const oldIndex = indexBlocks(oldDoc.root);
  const oldOuter = new Map(oldBlocks.map((n) => [idOf(n), outerHtml(n)]));
  const oldInner = new Map(oldBlocks.map((n) => [idOf(n), innerHtml(n)]));
  const oldText = new Map(oldBlocks.map((n) => [idOf(n), textOf(n)]));
  const oldPos = new Map(oldBlocks.map((n, i) => [idOf(n), i]));
  const attrKey = (n) => JSON.stringify(n.attrs.filter((a) => a.name !== ID_ATTR).map((a) => [a.name, a.value]).sort());

  const newBlocks = blocksIn(nd.root);
  const claimed = new Set();
  const match = new Map(); // new node -> { id, how }
  const leaf = new Map(newBlocks.map((n) => [n, isLeaf(n)]));

  for (const nb of newBlocks) {
    const id = idOf(nb);
    if (id && oldIndex.has(id) && !claimed.has(id) && oldIndex.get(id).tagName === nb.tagName) { claimed.add(id); match.set(nb, { id, how: 'id' }); }
  }
  const byKey = new Map();
  for (const ob of oldBlocks) {
    const id = idOf(ob);
    if (claimed.has(id) || !isLeaf(ob)) continue;
    const k = `${ob.tagName}|${oldText.get(id)}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)).push(id);
  }
  newBlocks.forEach((nb) => {
    if (match.has(nb) || !leaf.get(nb)) return;
    const list = byKey.get(`${nb.tagName}|${textOf(nb)}`);
    if (list?.length) { const id = list.shift(); claimed.add(id); match.set(nb, { id, how: 'text' }); }
  });
  newBlocks.forEach((nb, ni) => {
    if (match.has(nb) || !leaf.get(nb)) return;
    const tk = tokens(textOf(nb));
    let best = null;
    for (const ob of oldBlocks) {
      const id = idOf(ob);
      if (claimed.has(id) || ob.tagName !== nb.tagName || !isLeaf(ob)) continue;
      const score = jaccard(tk, tokens(oldText.get(id)));
      const dist = Math.abs(oldPos.get(id) - ni);
      if (score >= 0.5 && (!best || score > best.score || (score === best.score && dist < best.dist))) best = { id, score, dist };
    }
    if (best) { claimed.add(best.id); match.set(nb, { id: best.id, how: 'similar' }); }
  });
  // containers: vote by where their matched children came from
  for (const nb of [...newBlocks].reverse()) {
    if (match.has(nb) || leaf.get(nb)) continue;
    const votes = new Map();
    for (const d of blocksIn(nb)) {
      const m = match.get(d);
      if (!m) continue;
      const anc = blockAncestors(oldIndex.get(m.id)).find((a) => a.tagName === nb.tagName && !claimed.has(idOf(a)));
      if (anc) votes.set(idOf(anc), (votes.get(idOf(anc)) ?? 0) + 1);
    }
    const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) { claimed.add(top[0]); match.set(nb, { id: top[0], how: 'children' }); }
  }
  for (const nb of newBlocks) { const m = match.get(nb); if (m) setAttr(nb, ID_ATTR, m.id); else removeAttr(nb, ID_ATTR); }
  const { assigned, nextId } = assignIds(nd.root, state.nextId);

  const meta = {}; const changed = [];
  const newIndex = indexBlocks(nd.root);
  for (const [id, node] of newIndex) {
    const old = state.meta[id];
    if (!claimed.has(id) || !old) { meta[id] = { v: 1, sv: 1, f: 1 }; continue; }
    const m = { f: 1, ...old };
    const outer = outerHtml(node);
    if (outer !== oldOuter.get(id)) {
      m.sv += 1;
      if (isLeaf(node) && innerHtml(node) !== oldInner.get(id)) m.v += 1;
      if (attrKey(node) !== attrKey(oldIndex.get(id))) m.f += 1;
      changed.push(id);
    }
    meta[id] = m;
  }
  const removed = oldBlocks.map(idOf).filter((id) => !claimed.has(id));
  const removedSet = new Set(removed);
  const removedInfo = removed.map((id) => {
    let root = id;
    for (const a of blockAncestors(oldIndex.get(id))) if (removedSet.has(idOf(a))) root = idOf(a);
    return { id, root };
  });
  const how = {};
  for (const m of match.values()) how[m.how] = (how[m.how] ?? 0) + 1;
  return {
    state: { html: serializeDoc(nd), meta, nextId },
    changes: [{ op: 'rewrite', kept: claimed.size, changed, added: assigned, removed, removedInfo, matched: how }],
    lineage: [],
  };
}

/**
 * state: { html, meta: {id:{v,sv,f}}, nextId }
 * Returns { state, changes, lineage }. Throws OpError and leaves `state` untouched.
 * `nesting` is how deep the result's elements may nest; replaying a recorded revision passes Infinity, since what was stored stays.
 */
export function applyOps(state, ops, { checkExpect = true, trusted = false, nesting = MAX_NESTING } = {}) {
  validateShape(ops, { trusted });
  if (ops[0].op === 'rewrite') return applyRewrite(state, ops[0], { checkExpect, nesting });
  const doc = parseDoc(state.html);
  const limit = nesting === Infinity ? Infinity : Math.max(nesting, pageNesting(doc));
  // Html an op brings in is measured as soon as it is parsed, before the block walks below read it.
  const levelOf = (node) => { let l = doc.full ? 0 : 2; for (let p = node; p; p = p.parentNode) if (p.tagName) l++; return l; };
  const parseIn = (html, parent) => {
    const frag = parseSnippet(html, parent);
    if (limit !== Infinity) refuseDeeper(nestingOf(frag, levelOf(parent)), limit);
    return frag;
  };
  let index = indexBlocks(doc.root);
  const base = cloneMeta(state.meta); // expectations always refer to the base state
  const meta = cloneMeta(state.meta);
  let nextId = state.nextId;
  const changes = [];
  const lineage = [];

  const need = (id) => {
    const n = index.get(id);
    if (!n) throw new OpError('missing', `block ${id} no longer exists`, { blockId: id });
    return n;
  };
  const expectIs = (op, id, field, label) => {
    if (checkExpect && op.expect !== undefined && op.expect !== base[id]?.[field]) {
      throw new OpError('stale', `block ${id} ${label} (expected ${field}${op.expect}, is ${field}${base[id]?.[field]})`, { blockId: id });
    }
  };
  const bumpUp = (node) => { for (let p = node; p; p = p.parentNode) if (isBlock(p) && idOf(p) && meta[idOf(p)]) meta[idOf(p)].sv += 1; };
  const bumpText = (node) => { const m = meta[idOf(node)]; m.v += 1; m.sv += 1; bumpUp(node.parentNode); };
  const reindex = () => { index = indexBlocks(doc.root); };
  const inlineOnly = (node, html, what) => {
    const frag = parseIn(html, node);
    if (!isOpaqueNode(node) && blocksIn(frag).length) throw new OpError('invalid', `${what} html may not contain block elements; use insert`, { blockId: idOf(node) });
    node.childNodes = frag.childNodes;
    for (const c of node.childNodes) c.parentNode = node;
  };
  const locate = (op) => {
    if (op.after) { const a = need(op.after); return { parent: a.parentNode, pos: a.parentNode.childNodes.indexOf(a) + 1 }; }
    if (op.appendTo) { const p = need(op.appendTo); return { parent: p, pos: p.childNodes.length }; }
    if ('prependTo' in op && op.prependTo !== undefined) {
      const p = op.prependTo ? need(op.prependTo) : rootContainer(doc);
      return { parent: p, pos: 0 };
    }
    const p = rootContainer(doc);
    return { parent: p, pos: p.childNodes.length };
  };
  const elementHtml = (node, inner) => `<${node.tagName}${node.attrs.filter((a) => a.name !== ID_ATTR).map((a) => ` ${a.name}="${escAttr(a.value)}"`).join('')}>${inner}</${node.tagName}>`;

  for (const op of ops) {
    if (op.op === 'replace') {
      const node = need(op.block);
      expectIs(op, op.block, 'v', 'changed');
      if (VOID_TAGS.has(node.tagName)) throw new OpError('invalid', `<${node.tagName}> has no content; use attr to change it`, { blockId: op.block });
      if (!isLeaf(node)) throw new OpError('invalid', `block ${op.block} contains other blocks; replace a leaf block instead`, { blockId: op.block });
      const before = innerHtml(node);
      inlineOnly(node, op.html, 'replace');
      bumpText(node);
      changes.push({ op: 'replace', block: op.block, before, after: innerHtml(node) });
    } else if (op.op === 'patch') {
      const node = need(op.block);
      if (!isLeaf(node)) throw new OpError('invalid', `block ${op.block} contains other blocks; patch a leaf block instead`, { blockId: op.block });
      const text = innerHtml(node);
      const n = countOf(text, op.find);
      if (n === 0) throw new OpError('stale', `the text to patch is no longer in ${op.block}`, { blockId: op.block });
      if (n > 1 && !op.all) throw new OpError('stale', `the text to patch is ambiguous in ${op.block} (${n} matches)`, { blockId: op.block });
      const out = op.all ? text.split(op.find).join(op.replace) : text.replace(op.find, () => op.replace);
      inlineOnly(node, out, 'patch');
      bumpText(node);
      changes.push({ op: 'patch', block: op.block, before: text, after: innerHtml(node), count: op.all ? n : 1 });
    } else if (op.op === 'attr') {
      const node = need(op.block);
      expectIs(op, op.block, 'f', 'was reformatted');
      const before = {}; const after = {};
      for (const [k, v] of Object.entries(op.set ?? {})) { before[k] = getAttr(node, k) ?? null; setAttr(node, k, v); after[k] = v; }
      for (const k of op.remove ?? []) { before[k] = getAttr(node, k) ?? null; removeAttr(node, k); after[k] = null; }
      meta[op.block].f += 1; meta[op.block].sv += 1; bumpUp(node.parentNode);
      changes.push({ op: 'attr', block: op.block, before, after });
    } else if (op.op === 'delete') {
      const node = need(op.block);
      expectIs(op, op.block, 'sv', '(or something inside it) changed');
      const before = outerHtml(node);
      const pos = positionOf(node);
      const gone = [op.block, ...blocksIn(node).map(idOf)];
      const removedMeta = Object.fromEntries(gone.map((g) => [g, { ...meta[g] }]));
      bumpUp(node.parentNode);
      const parent = node.parentNode;
      parent.childNodes = parent.childNodes.filter((c) => c !== node);
      for (const g of gone) delete meta[g];
      reindex();
      changes.push({ op: 'delete', block: op.block, before, after: null, removed: gone, removedMeta, ...pos });
    } else if (op.op === 'insert') {
      const { parent, pos } = locate(op);
      const frag = parseIn(op.html, parent);
      const kept = [];
      if (op.keepIds && trusted) {
        for (const b of blocksIn(frag)) {
          const id = idOf(b);
          if (id) { if (index.has(id)) throw new OpError('invalid', `block id ${id} is already in use`, { blockId: id }); kept.push(id); }
        }
      } else stripIds(frag);
      const kids = [...frag.childNodes];
      parent.childNodes.splice(pos, 0, ...kids);
      for (const c of kids) c.parentNode = parent;
      const r = assignIds(doc.root, nextId);
      nextId = r.nextId;
      for (const id of r.assigned) meta[id] = { v: 1, sv: 1, f: 1 };
      for (const id of kept) {
        const last = op.meta?.[id];
        meta[id] = last ? { v: last.v + 1, sv: last.sv + 1, f: (last.f ?? 1) + 1 } : { v: 1, sv: 1, f: 1 };
      }
      bumpUp(parent);
      reindex();
      const added = [...r.assigned, ...kept];
      const addedSet = new Set(added);
      const roots = added.filter((id) => !blockAncestors(index.get(id)).some((a) => addedSet.has(idOf(a))));
      changes.push({ op: 'insert', after: op.after ?? null, appendTo: op.appendTo ?? null, prependTo: op.prependTo, added, roots, after_html: kids.map((k) => (k.tagName ? outerHtml(k) : '')).join('') });
    } else if (op.op === 'move') {
      const node = need(op.block);
      expectIs(op, op.block, 'sv', '(or something inside it) changed');
      const inside = new Set([op.block, ...blocksIn(node).map(idOf)]);
      for (const k of ['after', 'appendTo', 'prependTo']) if (op[k] && inside.has(op[k])) throw new OpError('invalid', 'cannot move a block into itself', { blockId: op.block });
      const from = positionOf(node);
      const oldParent = node.parentNode;
      oldParent.childNodes = oldParent.childNodes.filter((c) => c !== node);
      const { parent, pos } = locate(op);
      parent.childNodes.splice(pos, 0, node);
      node.parentNode = parent;
      meta[op.block].sv += 1;
      bumpUp(oldParent); bumpUp(parent);
      reindex();
      changes.push({ op: 'move', block: op.block, from, to: { after: op.after ?? null, appendTo: op.appendTo ?? null, prependTo: op.prependTo } });
    } else if (op.op === 'split') {
      const node = need(op.block);
      expectIs(op, op.block, 'v', 'changed');
      if (!isLeaf(node) || !SPLITTABLE.has(node.tagName)) throw new OpError('invalid', `block ${op.block} cannot be split`, { blockId: op.block });
      const before = innerHtml(node);
      inlineOnly(node, op.html[0], 'split');
      const parent = node.parentNode;
      let at = parent.childNodes.indexOf(node);
      const created = [];
      for (const part of op.html.slice(1)) {
        const frag = parseIn(elementHtml(node, part), parent);
        const el = frag.childNodes.find((c) => c.tagName === node.tagName);
        if (!el || blocksIn(el).length > 0 && !isLeaf(el)) throw new OpError('invalid', 'split parts must be inline html', { blockId: op.block });
        stripIds(el);
        parent.childNodes.splice(++at, 0, el);
        el.parentNode = parent;
        created.push(el);
      }
      const r = assignIds(doc.root, nextId);
      nextId = r.nextId;
      const added = created.map(idOf);
      for (const id of added) { meta[id] = { v: 1, sv: 1, f: 1 }; lineage.push({ from: op.block, to: id, relation: 'split' }); }
      bumpText(node);
      reindex();
      changes.push({ op: 'split', block: op.block, before, after: innerHtml(node), parts: created.map(innerHtml), added });
    } else if (op.op === 'merge') {
      const node = need(op.block);
      expectIs(op, op.block, 'v', 'changed');
      if (!isLeaf(node)) throw new OpError('invalid', `block ${op.block} contains other blocks`, { blockId: op.block });
      const absorbed = [];
      for (const id of op.absorb) {
        const n = need(id);
        if (!isLeaf(n)) throw new OpError('invalid', `block ${id} contains other blocks`, { blockId: id });
        absorbed.push({ id, before: outerHtml(n), ...positionOf(n), meta: { ...meta[id] } });
      }
      const before = innerHtml(node);
      inlineOnly(node, op.html, 'merge');
      for (const a of absorbed) {
        const n = need(a.id);
        bumpUp(n.parentNode);
        n.parentNode.childNodes = n.parentNode.childNodes.filter((c) => c !== n);
        delete meta[a.id];
        lineage.push({ from: a.id, to: op.block, relation: 'merged' });
        reindex();
      }
      bumpText(node);
      changes.push({ op: 'merge', block: op.block, before, after: innerHtml(node), absorbed });
    } else if (op.op === 'transform') {
      const re = transformRegExp(op);
      let candidates;
      if (op.scope?.blocks) candidates = op.scope.blocks.map(need);
      else if (op.scope?.within) { const w = need(op.scope.within); candidates = isLeaf(w) ? [w] : blocksIn(w); }
      else candidates = blocksIn(doc.root);
      const explicit = !!op.scope?.blocks;
      for (const node of candidates) {
        if (!isLeaf(node) || (isPart(node) && !explicit)) continue;
        const before = innerHtml(node);
        let n = 0;
        for (const t of walk(node)) {
          if (t.nodeName !== '#text') continue;
          t.value = t.value.replace(re, () => { n += 1; return op.replace; });
        }
        if (!n) continue;
        bumpText(node);
        changes.push({ op: 'replace', via: 'transform', block: idOf(node), before, after: innerHtml(node), count: n });
      }
    }
  }
  if (limit !== Infinity) refuseDeeper(pageNesting(doc), limit);
  return { state: { html: serializeDoc(doc), meta, nextId }, changes, lineage };
}

/**
 * What an op set would touch, for overlap detection and claims.
 * hard: blocks whose text or structure changes; patch: blocks patched in place (with text ranges);
 * fmt: blocks whose attributes change; anchors: insert/move destinations (soft).
 */
export function touchSets(state, ops, { trusted = false } = {}) {
  const t = { hard: new Set(), patch: new Set(), fmt: new Set(), anchors: new Set(), ranges: new Map(), all: false };
  const index = indexBlocks(parseDoc(state.html).root);
  for (const op of ops) {
    if (op.op === 'rewrite') t.all = true;
    else if (op.op === 'replace' || op.op === 'split') t.hard.add(op.block);
    else if (op.op === 'merge') { t.hard.add(op.block); for (const a of op.absorb) t.hard.add(a); }
    else if (op.op === 'attr') t.fmt.add(op.block);
    else if (op.op === 'patch') {
      t.patch.add(op.block);
      const n = index.get(op.block);
      const at = n ? innerHtml(n).indexOf(op.find) : -1;
      if (at >= 0) (t.ranges.get(op.block) ?? t.ranges.set(op.block, []).get(op.block)).push([at, at + op.find.length]);
    } else if (op.op === 'delete' || op.op === 'move') {
      t.hard.add(op.block);
      const n = index.get(op.block);
      if (n) for (const b of blocksIn(n)) t.hard.add(idOf(b));
      if (op.op === 'move') { const a = op.after ?? op.appendTo ?? op.prependTo; if (a) t.anchors.add(a); }
    } else if (op.op === 'insert') {
      const a = op.after ?? op.appendTo ?? op.prependTo;
      if (a) t.anchors.add(a);
    } else if (op.op === 'transform') {
      try {
        for (const c of applyOps(state, [op], { checkExpect: false, trusted }).changes) t.hard.add(c.block);
      } catch { /* a transform that cannot expand touches nothing */ }
    }
  }
  return t;
}

/** Blocks two touch sets both want. '*' means "the whole document". */
export function overlapBlocks(a, b) {
  if (a.all || b.all) return ['*'];
  const out = new Set();
  for (const x of a.hard) if (b.hard.has(x) || b.patch.has(x)) out.add(x);
  for (const x of a.patch) if (b.hard.has(x)) out.add(x);
  for (const x of a.fmt) if (b.fmt.has(x)) out.add(x);
  for (const [blk, rs] of a.ranges) {
    const other = b.ranges.get(blk);
    if (other && rs.some((r) => other.some((q) => r[0] < q[1] && q[0] < r[1]))) out.add(blk);
  }
  for (const x of a.anchors) if (b.hard.has(x)) out.add(x);
  for (const x of b.anchors) if (a.hard.has(x)) out.add(x);
  return [...out];
}

/** Fill in missing `expect` values from the state the proposal was written against, and mark each rewrite `doctype: 'whole'`. */
export function withExpectations(ops, state) {
  return ops.map((op) => {
    if (op.op === 'rewrite') return { ...op, doctype: 'whole', expect: op.expect !== undefined ? op.expect : sha256(state.html) };
    if (op.expect !== undefined) return { ...op };
    const m = op.block ? state.meta[op.block] : null;
    if (!m) return { ...op };
    const field = { replace: 'v', split: 'v', merge: 'v', attr: 'f', delete: 'sv', move: 'sv' }[op.op];
    return field ? { ...op, expect: m[field] ?? (field === 'f' ? 1 : undefined) } : { ...op };
  });
}

/** Blocks an op mentions, for regenerator context and lock checks. */
export function opBlocks(op) {
  return [op.block, op.after, op.appendTo, op.prependTo, ...(op.absorb ?? []), ...(op.scope?.blocks ?? []), op.scope?.within].filter(Boolean);
}

/** Initial state for a freshly ingested HTML string. `nesting` is how deep its elements may nest: Infinity for a page already stored. */
export function ingest(html, { nesting = MAX_NESTING } = {}) {
  const doc = parseDoc(pageText(html));
  refuseDeeper(pageNesting(doc), nesting);
  const { assigned, nextId } = assignIds(doc.root, 1);
  const meta = {};
  for (const id of indexBlocks(doc.root).keys()) meta[id] = { v: 1, sv: 1, f: 1 };
  return { html: serializeDoc(doc), meta, nextId, assigned };
}

/** Parse once, ask many questions: used for comment anchoring and block views. */
export function docIndex(state) {
  const index = indexBlocks(parseDoc(state.html).root);
  return {
    has: (id) => index.has(id),
    tag: (id) => index.get(id)?.tagName,
    text: (id) => (index.has(id) ? textOf(index.get(id)) : null),
    inner: (id) => (index.has(id) ? innerHtml(index.get(id)) : null),
    ids: () => [...index.keys()],
  };
}

export function blockView(state, id) {
  const index = indexBlocks(parseDoc(state.html).root);
  const n = index.get(id);
  return n ? { id, tag: n.tagName, html: outerHtml(n), inner: isLeaf(n) ? innerHtml(n) : null, ...cloneMeta({ [id]: state.meta[id] ?? {} })[id] } : null;
}
