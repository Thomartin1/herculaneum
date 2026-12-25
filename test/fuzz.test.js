import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine.js';
import { parseDoc, indexBlocks, getAttr, walk, isBlock } from '../src/blocks.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

const DOC = Array.from({ length: 6 }, (_, i) =>
  `<section><h2>S${i}</h2>${Array.from({ length: 4 }, (_, j) => `<p>P${i}.${j}</p>`).join('')}<ul><li>a${i}</li><li>b${i}</li></ul></section>`).join('');

function invariants(e, id) {
  const d = e.doc(id);
  const root = parseDoc(d.html).root;
  const ids = [...walk(root)].filter(isBlock).map((n) => getAttr(n, 'data-b'));
  assert.ok(ids.every(Boolean), 'every block has an id');
  assert.equal(new Set(ids).size, ids.length, 'ids unique');
  assert.deepEqual([...ids].sort(), Object.keys(d.meta).sort(), 'meta tracks exactly the blocks present');
  assert.equal(e.history(id).length, d.rev, 'one linear revision per rev number');
}

for (const seed of [1, 7, 42, 2026, 99991]) {
  test(`fuzz seed ${seed}: random concurrent activity never needs a manual merge`, async () => {
    const rand = rng(seed);
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const regenerator = async ({ proposal, blocks, conflict }) => {
      const o = proposal.ops[0];
      if (conflict.code === 'missing') return { obsolete: 'target gone' };
      const id = o.block ?? o.after ?? o.appendTo;
      const b = blocks[id];
      if (!b) return { obsolete: 'target gone' };
      if (o.op === 'replace') return { ops: [{ op: 'replace', block: id, html: `${b.inner ?? ''}|r` }] };
      if (o.op === 'delete') return { ops: [{ op: 'delete', block: id }] };
      return { ops: [{ op: 'insert', after: id, html: o.html }] };
    };
    const e = new Engine({ regenerator });
    const d = e.createDoc({ title: 'F', html: DOC, owner: 'owner' });
    for (const u of ['u1', 'u2']) e.addMember(d.id, u, 'editor');
    e.addMember(d.id, 'ai', 'commenter', { agent: true });
    const blockIds = () => Object.keys(e.doc(d.id).meta);
    const leaves = () => [...walk(parseDoc(e.doc(d.id).html).root)].filter((n) => isBlock(n) && ['p', 'li', 'h2'].includes(n.tagName)).map((n) => getAttr(n, 'data-b'));
    let accepted = 0; let staleHits = 0; let obsolete = 0;

    for (let step = 0; step < 300; step++) {
      const r = rand();
      if (leaves().length < 6) { e.directEdit({ docId: d.id, user: 'u1', ops: [{ op: 'insert', appendTo: null, html: `<p>fill${step}</p><p>fill${step}b</p><p>fill${step}c</p>` }] }); }
      if (r < 0.45) {
        const target = pick(leaves());
        const kind = rand();
        const ops = kind < 0.6 ? [{ op: 'replace', block: target, html: `x${step}` }]
          : kind < 0.85 ? [{ op: 'insert', after: target, html: `<p>n${step}</p>` }]
            : [{ op: 'delete', block: target }];
        e.propose({ docId: d.id, author: 'ai', requester: pick(['u1', 'u2']), intent: `i${step}`, ops });
      } else if (r < 0.6) {
        const t = pick(leaves());
        e.directEdit({ docId: d.id, user: pick(['u1', 'u2']), ops: [{ op: 'replace', block: t, html: `direct${step}` }] });
      } else if (r < 0.7 && blockIds().length > 12) {
        const secs = [...walk(parseDoc(e.doc(d.id).html).root)].filter((n) => n.tagName === 'section').map((n) => getAttr(n, 'data-b'));
        if (secs.length > 2) e.propose({ docId: d.id, author: 'ai', requester: 'owner', intent: `drop${step}`, ops: [{ op: 'delete', block: pick(secs) }] });
      } else {
        const open = e.listProposals(d.id);
        if (open.length) {
          const p = pick(open);
          const res = e.accept(p.id, 'owner', { seenVersion: p.version });
          if (res.ok) accepted++;
          else {
            assert.equal(res.reason, 'stale', 'only staleness may block an owner');
            staleHits++;
            assert.equal(e.freshness(p.id).clean, false, 'stale means genuinely stale');
          }
        }
      }
      await e.settle();
      invariants(e, d.id);
      for (const p of e.listProposals(d.id)) assert.ok(e.freshness(p.id).clean, `open proposal ${p.id} is fresh after settle`);
    }
    obsolete = e.listProposals(d.id, 'obsolete').length;
    assert.ok(accepted > 20, `exercised accepts (${accepted})`);
    // Print once so we can see the workload was real, not vacuous.
    console.log(`# seed ${seed}: accepted=${accepted} staleRefusals=${staleHits} obsolete=${obsolete} revisions=${e.doc(d.id).rev}`);
  });
}
