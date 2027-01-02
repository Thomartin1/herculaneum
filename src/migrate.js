// Import the old single-file JSON state (every revision a full HTML copy) into the SQLite store.
// Each legacy revision becomes a keyframe (history was snapshots anyway; identical text is stored once),
// the recorded ops/changes are kept as written, and the whole history is chained into a fresh audit log.
import { ingest, sha256 } from './ops.js';
import { SqliteStore, readLegacyState } from './store.js';

export function migrateLegacy(store, legacy, { at = Date.now() } = {}) {
  if (!legacy?.docs) return { docs: 0, proposals: 0, revisions: 0 };
  let nd = 0; let np = 0; let nr = 0;
  store.tx(() => {
    for (const d of Object.values(legacy.docs)) {
      if (store.q('SELECT 1 FROM documents WHERE id = ?').get(d.id)) continue;
      const revs = d.revisions?.length ? d.revisions : [{ rev: 1, at, author: Object.keys(d.members)[0] ?? 'system', source: 'create', ops: [], html: d.html }];
      const meta = Object.fromEntries(Object.entries(d.meta ?? {}).map(([id, m]) => [id, { v: m.v ?? 1, sv: m.sv ?? 1, f: m.f ?? 1 }]));
      store.saveDoc({
        id: d.id, title: d.title, html: d.html, meta, nextId: d.nextId, rev: revs.at(-1).rev, epoch: 0,
        members: d.members, policy: { editorsCanStructure: true, smallMaxBlocks: 3, autoAcceptKinds: [], kindRules: {}, ...(d.policy ?? {}) },
        createdAt: revs[0].at ?? at, updatedAt: revs.at(-1).at ?? at,
      });
      for (const u of Object.keys(d.members)) store.ensureUser(u, { kind: d.members[u].agent ? 'agent' : 'human', at });
      store.appendAudit(d.id, { at, actor: 'system:migrate', type: 'doc.migrated', data: { from: 'json', revisions: revs.length } });
      for (const r of revs) {
        const snap = r.rev === revs.at(-1).rev ? { html: d.html, meta, nextId: d.nextId } : (() => { const s = ingest(r.html, { nesting: Infinity }); return { html: s.html, meta: s.meta, nextId: s.nextId }; })();
        store.addRevision({ docId: d.id, rev: r.rev, at: r.at ?? at, author: r.author ?? 'unknown', source: r.source ?? 'legacy', proposalId: r.proposalId ?? null, ops: r.ops ?? [], changes: r.changes ?? [], htmlHash: sha256(snap.html) });
        store.putKeyframe({ docId: d.id, rev: r.rev, html: snap.html, meta: snap.meta, nextId: snap.nextId, epoch: 0 });
        store.appendAudit(d.id, { at: r.at ?? at, actor: r.author ?? 'unknown', type: 'revision', data: { rev: r.rev, source: r.source ?? 'legacy', htmlHash: sha256(snap.html), migrated: true } });
        nr++;
      }
      nd++;
    }
    for (const p of Object.values(legacy.proposals ?? {})) {
      if (store.q('SELECT 1 FROM proposals WHERE id = ?').get(p.id)) continue;
      store.saveProposal({ ...p, history: p.history ?? [] }, at); np++;
    }
    for (const [k, v] of Object.entries(legacy.counters ?? {})) store.setCounterAtLeast(k, v);
  });
  return { docs: nd, proposals: np, revisions: nr };
}

/** Open a store at `file` (SQLite); if a legacy JSON state sits next to it and the database is new, import it. */
export function openStore(file, { legacyFile = null } = {}) {
  const store = new SqliteStore(file);
  if (legacyFile && file !== ':memory:' && !store.q('SELECT 1 FROM documents LIMIT 1').get()) {
    const legacy = readLegacyState(legacyFile);
    if (legacy) { const r = migrateLegacy(store, legacy); store.migrated = r; }
  }
  return store;
}
