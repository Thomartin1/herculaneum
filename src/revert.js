// Build the inverse of a revision from its recorded changes.
//
// `after` is the document state right after that revision. Every inverse op expects the block versions
// the block had at that moment, so it applies only to blocks nobody has touched since; the rest are
// reported as conflicts and left alone. Re-inserting a deleted block restores its original id (a trusted
// op), which is what keeps its comments attached.

const pos = (p) => (p.prev ? { after: p.prev } : { prependTo: p.parent ?? null });
const alt = (p) => (p.prev ? { appendTo: p.parent ?? null } : null);

export function inverseOps(changes, after) {
  const ops = [];
  const skipped = [];
  const gone = (block) => { skipped.push({ block, code: 'missing', message: `block ${block} no longer exists` }); };
  const textRestored = new Set();
  const m = (id) => after.meta[id];
  // Several text edits to one block in one revision (patches, a transform plus a replace): the earliest `before` wins.
  const firstBefore = new Map();
  for (const c of changes) if ((c.op === 'replace' || c.op === 'patch') && !firstBefore.has(c.block)) firstBefore.set(c.block, c.before);

  for (const c of [...changes].reverse()) {
    if (c.op === 'replace' || c.op === 'patch') {
      if (textRestored.has(c.block)) continue;
      if (!m(c.block)) { gone(c.block); continue; }
      textRestored.add(c.block);
      ops.push({ op: 'replace', block: c.block, html: firstBefore.get(c.block), expect: m(c.block).v });
    } else if (c.op === 'attr') {
      if (!m(c.block)) { gone(c.block); continue; }
      const set = {}; const remove = [];
      for (const [k, v] of Object.entries(c.before)) { if (v === null) remove.push(k); else set[k] = v; }
      ops.push({ op: 'attr', block: c.block, ...(Object.keys(set).length ? { set } : {}), ...(remove.length ? { remove } : {}), expect: m(c.block).f ?? 1 });
    } else if (c.op === 'insert') {
      for (const root of c.roots ?? []) { if (m(root)) ops.push({ op: 'delete', block: root, expect: m(root).sv }); else gone(root); }
    } else if (c.op === 'delete') {
      const o = { op: 'insert', html: c.before, keepIds: true, meta: c.removedMeta, ...pos(c) };
      const a = alt(c); if (a) o.alt = a;
      ops.push(o);
    } else if (c.op === 'move') {
      if (!m(c.block)) { gone(c.block); continue; }
      const o = { op: 'move', block: c.block, ...pos(c.from), expect: m(c.block).sv };
      const a = alt(c.from); if (a) o.alt = a;
      ops.push(o);
    } else if (c.op === 'split') {
      if (!m(c.block)) { gone(c.block); continue; }
      ops.push({ op: 'merge', block: c.block, absorb: c.added, html: c.before, expect: m(c.block).v });
    } else if (c.op === 'merge') {
      if (!m(c.block)) { gone(c.block); continue; }
      ops.push({ op: 'replace', block: c.block, html: c.before, expect: m(c.block).v });
      for (const a of c.absorbed) {
        const o = { op: 'insert', html: a.before, keepIds: true, meta: { [a.id]: a.meta }, ...pos(a) };
        const alternative = alt(a); if (alternative) o.alt = alternative;
        ops.push(o);
      }
    }
  }
  return { ops, skipped };
}

/** Swap the preferred position of a restore op for its fallback. */
export function withAlt(op) {
  if (!op.alt) return null;
  const { alt: a, after: _a, appendTo: _b, prependTo: _c, ...rest } = op;
  return { ...rest, ...a };
}

export const withoutAlt = (op) => { const { alt: _alt, ...rest } = op; return rest; };
