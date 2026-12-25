// Herculaneum revision engine.
//
// Model: one canonical head per document, no branches. A change is either
//   - a direct edit (humans with edit rights), applied immediately with a version check, or
//   - a proposal: a small set of block-addressed ops plus the *intent* behind them.
// Proposals never merge. If the head moved under a proposal, the stale items are regenerated from the
// intent against the new head and shown to the reviewer again. Nothing is ever resolved by hand.
//
// Persistence: every mutating call is one SQLite transaction that writes only what changed
// (see store.js). The engine keeps heads and proposals in memory; history, comments, tombstones,
// lineage and the audit trail live in the store.

import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import {
  applyOps, ingest, touchSets, overlapBlocks, withExpectations, validateShape, OpError, blockView, docIndex, sha256, opBlocks, STRUCTURAL,
} from './ops.js';
import { SqliteStore, auditHash, AUDIT_GENESIS } from './store.js';
import { inverseOps, withAlt, withoutAlt } from './revert.js';
import { parseDoc, serializeDoc, assignIds } from './blocks.js';
import { touchesActive } from './active.js';

export const ROLE_RANK = { viewer: 0, commenter: 1, editor: 2, owner: 3 };
const DEFAULT_POLICY = { editorsCanStructure: true, smallMaxBlocks: 3, autoAcceptKinds: [], kindRules: {} };
// A proposal can declare what kind of change it is; the engine then refuses ops that do not fit.
// "restyle" is how a tone or style change stays a set of local edits: no structure may change.
const KIND_RULES = { restyle: ['replace', 'patch', 'attr', 'transform'], typo: ['replace', 'patch', 'transform'] };
const LOCK_TTL_MS = 30_000;
/** Bump when the addressing rules change, so that stored documents get ids on newly addressable elements (once). */
const ADDRESSING = '2';
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const mentionsOf = (body) => [...String(body).matchAll(/(?:^|[\s(])@([A-Za-z0-9_.-]+)/g)].map((m) => m[1]);

export class Engine {
  constructor({
    store = new SqliteStore(':memory:'), regenerator = null, commentResponder = null,
    now = () => Date.now(), autoRefresh = true, keyframeEvery = 20, reindexOnLoad = true, cacheBytes = 64 * 1024 * 1024,
    limits = {},
  } = {}) {
    this.limits = limits; // per workspace: {docs, bytes}; 0 or absent means no limit
    this.store = store;
    this.regenerator = regenerator;
    this.commentResponder = commentResponder;
    this.now = now;
    this.autoRefresh = autoRefresh;
    this.keyframeEvery = keyframeEvery;
    this.events = new EventEmitter();
    this.locks = {}; // `${docId}:${blockId}` -> { user, until }
    this.tasks = new Set();
    this.companyAccess = true; // the server turns this off when strangers can create accounts
    this.cacheBytes = cacheBytes;
    this._load();
    if (reindexOnLoad && this.store.getSetting('addressing') !== ADDRESSING) {
      for (const id of this.store.docIds()) { this.reindexDoc(id); this.trim(); }
      this.store.setSetting('addressing', ADDRESSING);
    }
  }

  // ---------- plumbing ----------
  // Documents and proposals are read when first needed and kept in memory, one object each.
  _load() { this._docs = new Map(); this._proposals = new Map(); }
  /** The document, or null. Among cached documents, the most recently used comes last. */
  doc(id) {
    let d = this._docs.get(id);
    if (d) this._docs.delete(id); else d = this.store.loadDoc(id);
    if (d) this._docs.set(id, d);
    return d ?? null;
  }
  proposal(id) {
    let p = this._proposals.get(id);
    if (!p) { p = this.store.loadProposal(id); if (p) this._proposals.set(id, p); }
    return p ?? null;
  }
  /**
   * Forget what has not been used lately. Call it between operations only (the server does, after each request):
   * inside one, everybody must keep seeing the same object. Code that awaits must fetch again afterwards.
   */
  trim() {
    let size = 0;
    for (const d of this._docs.values()) size += d.html.length;
    for (const [id, d] of this._docs) {
      if (size <= this.cacheBytes) break;
      size -= d.html.length;
      this._docs.delete(id);
    }
    if (this._proposals.size > 500) this._proposals.clear();
  }
  /** Run fn as one transaction. If it fails, memory is rebuilt from the store so the two never disagree. */
  _tx(fn) {
    const outer = this.store._depth === 0;
    try { return this.store.tx(fn); } catch (e) { if (outer) this._load(); throw e; }
  }
  _audit(docId, actor, type, data = {}) { return this.store.appendAudit(docId, { at: this.now(), actor, type, data }); }
  _emit(type, payload) { this.events.emit(type, payload); this.events.emit('*', { type, ...payload }); }
  _doc(id) { const d = this.doc(id); if (!d) throw new OpError('invalid', `no document ${id}`); return d; }
  _prop(id) { const p = this.proposal(id); if (!p) throw new OpError('invalid', `no proposal ${id}`); return p; }
  _saveProposal(p) { this.store.saveProposal(p, this.now()); }
  _apply(doc, p, ops = p.ops, opts = {}) { return applyOps(doc, ops, { trusted: !!p.trusted, ...opts }); }
  async settle() { while (this.tasks.size) await Promise.allSettled([...this.tasks]); }
  _track(promise) { this.tasks.add(promise); promise.finally(() => this.tasks.delete(promise)); return promise; }

  // ---------- documents & roles ----------
  /** Refuse what would take a workspace past its limits. */
  _room(workspaceId, { docs = 0, bytes = 0 }) {
    const { docs: maxDocs, bytes: maxBytes } = this.limits;
    if (!maxDocs && !maxBytes) return;
    const u = this.store.usage(workspaceId);
    if (maxDocs && docs && u.docs + docs > maxDocs) throw new OpError('quota', `this workspace is limited to ${maxDocs} documents`);
    if (maxBytes && bytes > 0 && u.bytes + bytes > maxBytes) throw new OpError('quota', `this workspace is out of storage (${Math.round(maxBytes / 1e6)} MB)`);
  }

  createDoc({ title, html, owner, policy = {}, workspaceId = null }) {
    const s = ingest(html);
    const workspace = workspaceId ?? this.store.workspacesOf(owner)[0]?.id ?? 'w1';
    this._room(workspace, { docs: 1, bytes: Buffer.byteLength(s.html) });
    const at = this.now();
    const doc = this._tx(() => {
      const id = `d${this.store.nextCounter('doc')}`;
      const d = {
        id, title, html: s.html, meta: s.meta, nextId: s.nextId, rev: 1, epoch: 0,
        members: { [owner]: { role: 'owner' } }, props: { company: null, link: null, collection: null }, policy: { ...DEFAULT_POLICY, ...policy }, workspaceId: workspace, createdAt: at, updatedAt: at,
      };
      this.store.ensureUser(owner, { at });
      this.store.saveDoc(d);
      this.store.addRevision({ docId: id, rev: 1, at, author: owner, source: 'create', ops: [], changes: [], htmlHash: sha256(s.html) });
      this.store.putKeyframe({ docId: id, rev: 1, html: s.html, meta: s.meta, nextId: s.nextId, epoch: 0 });
      this._audit(id, owner, 'doc.create', { title, htmlHash: sha256(s.html) });
      return d;
    });
    this._docs.set(doc.id, doc);
    return doc;
  }

  addMember(docId, user, role, { agent = false, by = 'system' } = {}) {
    const doc = this._doc(docId);
    this._tx(() => {
      doc.members[user] = { role, agent };
      doc.updatedAt = this.now();
      this.store.ensureUser(user, { kind: agent ? 'agent' : 'human', at: this.now() });
      if (agent) this.store.setKind(user, 'agent');
      this.store.saveDoc(doc);
      this._audit(docId, by, 'member.set', { user, role, agent });
    });
  }

  _isLastOwner(doc, user) { return doc.members[user]?.role === 'owner' && Object.values(doc.members).filter((m) => m.role === 'owner').length === 1; }

  /** Owner-only member changes, as a person makes them: a document always keeps an owner. */
  setMember(docId, user, role, { agent = false, by }) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner') return { ok: false, reason: 'forbidden' };
    if (!Object.hasOwn(ROLE_RANK, role) || !user) return { ok: false, reason: 'invalid', message: 'a person and a valid role are required' };
    if (role !== 'owner' && this._isLastOwner(doc, user)) return { ok: false, reason: 'last-owner', message: 'a document needs at least one owner' };
    const isNew = !doc.members[user];
    this.addMember(docId, user, role, { agent, by });
    if (isNew && !agent) this._notify(doc, user, 'share', by);
    return { ok: true };
  }
  /** Owners remove anyone; anyone can leave. */
  removeMember(docId, user, by) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner' && user !== by) return { ok: false, reason: 'forbidden' };
    if (!doc.members[user]) return { ok: false, reason: 'invalid', message: 'not a member' };
    if (this._isLastOwner(doc, user)) return { ok: false, reason: 'last-owner', message: 'a document needs at least one owner' };
    this._tx(() => {
      delete doc.members[user];
      doc.updatedAt = this.now();
      this.store.saveDoc(doc);
      this._audit(docId, by, 'member.remove', { user });
    });
    for (const [k, l] of Object.entries(this.locks)) if (l.user === user && k.startsWith(`${docId}:`)) delete this.locks[k];
    return { ok: true };
  }
  /** Invite an address with no account yet. The audit log records the invitation's number, not the address. */
  invite(docId, email, role, by) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner') return { ok: false, reason: 'forbidden' };
    if (!Object.hasOwn(ROLE_RANK, role)) return { ok: false, reason: 'invalid', message: 'a valid role is required' };
    return this._tx(() => {
      const id = this.store.putInvite({ docId, email, role, by, at: this.now() });
      this._audit(docId, by, 'member.invite', { invite: id, role });
      return { ok: true, invited: true, invite: id };
    });
  }
  cancelInvite(docId, inviteId, by) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner') return { ok: false, reason: 'forbidden' };
    if (!this.store.listInvites(docId).some((i) => i.id === inviteId)) return { ok: false, reason: 'invalid', message: 'no such invitation' };
    this._tx(() => { this.store.deleteInvite(inviteId); this._audit(docId, by, 'member.uninvite', { invite: inviteId }); });
    return { ok: true };
  }
  /** Turn the invitations waiting for this address into memberships. Never lowers a role already held. */
  claimInvites(user, email) {
    for (const i of this.store.invitesFor(email)) {
      this._tx(() => {
        const doc = this.doc(i.docId);
        const held = doc?.members[user]?.role;
        if (doc && !(held && ROLE_RANK[held] >= ROLE_RANK[i.role])) { this.addMember(i.docId, user, i.role, { by: i.by }); this._notify(doc, user, 'share', i.by); }
        this.store.deleteInvite(i.id);
      });
    }
  }
  /**
   * General access, on top of the people named on the document. `company`: the role every signed-in person gets (null = none).
   * `link`: true makes an unguessable read-only link, false kills it for good (turning it on again makes a new one).
   */
  setAccess(docId, { company, link }, by) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner') return { ok: false, reason: 'forbidden' };
    if (company !== undefined && company !== null && !['viewer', 'commenter', 'editor'].includes(company)) return { ok: false, reason: 'invalid', message: 'company access must be viewer, commenter, editor or null' };
    if (link !== undefined && typeof link !== 'boolean') return { ok: false, reason: 'invalid', message: 'link must be true or false' };
    if (company && !this.companyAccess) return { ok: false, reason: 'invalid', message: 'anyone can create an account on this server, so company access is off; set ALLOWED_DOMAINS first' };
    if (link && this.store.isTakenDown(docId)) return { ok: false, reason: 'forbidden', message: 'links for this document were turned off by the server administrator' };
    const props = { ...doc.props };
    if (company !== undefined) props.company = company;
    if (link !== undefined) props.link = link ? (props.link ?? randomBytes(24).toString('base64url')) : null;
    this._saveProps(doc, props, by, 'access.set', { company: props.company, link: !!props.link }); // the link itself stays out of the permanent log
    return { ok: true, company: props.company, link: props.link };
  }
  /** Put a document in another of the owner's workspaces: "everyone" then means the people there. */
  moveDoc(docId, workspaceId, by) {
    const doc = this._doc(docId);
    if (this._role(doc, by) !== 'owner' || this._isAgent(doc, by) || !this.store.workspaceRole(workspaceId, by)) return { ok: false, reason: 'forbidden' };
    if (workspaceId === doc.workspaceId) return { ok: true, workspace: workspaceId };
    try { this._room(workspaceId, { docs: 1, bytes: Buffer.byteLength(doc.html) }); } catch (e) { if (e instanceof OpError) return { ok: false, reason: e.code, message: e.message }; throw e; }
    const from = doc.workspaceId;
    this._tx(() => {
      this.store.saveDoc({ ...doc, workspaceId, updatedAt: this.now() });
      this._audit(docId, by, 'doc.move', { from, to: workspaceId });
    });
    doc.workspaceId = workspaceId;
    return { ok: true, workspace: workspaceId };
  }
  byLink(token) { const id = token ? this.store.docIdByLink(token) : null; return id ? this.doc(id) : null; }

  /** File a document under a named collection (null takes it out). A collection exists as long as a document is in it. */
  setCollection(docId, name, by) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, by, 'editor') || this._isAgent(doc, by)) return { ok: false, reason: 'forbidden' };
    let c = norm(name ?? '') || null;
    if (c && c.length > 80) return { ok: false, reason: 'invalid', message: 'a collection name has at most 80 characters' };
    // Same name in another case joins the existing collection, but only one this person can see.
    if (c) c = this.listDocs(by).find((d) => d.id !== docId && d.collection?.toLowerCase() === c.toLowerCase())?.collection ?? c;
    this._saveProps(doc, { ...doc.props, collection: c }, by, 'collection.set', { collection: c });
    return { ok: true, collection: c };
  }
  _saveProps(doc, props, by, type, data) {
    this._tx(() => { this.store.saveProps(doc.id, props); this._audit(doc.id, by, type, data); });
    doc.props = props;
  }

  // ---------- notifications ----------
  /** Tell a person about something, unless they did it themselves, are an agent, or cannot open the document. */
  _notify(doc, user, kind, actor, ref = null) {
    if (user === actor || this._isAgent(doc, user) || !this.canRead(doc, user)) return;
    this.store.notify({ user, docId: doc.id, kind, actor, ref, at: this.now() });
  }
  _owners(doc) { return Object.entries(doc.members).filter(([, m]) => m.role === 'owner' && !m.agent).map(([id]) => id); }
  notifications(user, opts) { return this.store.notifications(user, this.listDocs(user).map((d) => d.id), opts); }

  /** What this person can open, oldest first, as summaries: no document is loaded. */
  listDocs(user) {
    const u = this.store.getUser(user);
    const company = this.companyAccess && !!u && u.kind === 'human' && !u.erased_at && !user.includes(':');
    return this.store.readable(user, { company }).map((r) => {
      const shared = company && !r.agent ? r.company : null;
      const role = shared && !(r.own && ROLE_RANK[r.own] >= ROLE_RANK[shared]) ? shared : r.own;
      return { id: r.id, title: r.title, rev: r.rev, blocks: r.blocks, role, via: r.own ? 'member' : 'company', collection: r.collection ?? null, workspace: r.workspace, updatedAt: r.updatedAt };
    }).filter((r) => r.role);
  }
  markRead(user, docId = null) { this.store.markRead(user, docId, this.now()); return { ok: true }; }

  /** Everyone who can be tagged on a document: its members, plus everybody here when the company has access. */
  people(docId) {
    const doc = this._doc(docId);
    const out = Object.entries(doc.members).map(([id, m]) => ({ id, name: this.store.getUser(id)?.display_name ?? id, agent: !!m.agent }));
    if (doc.props.company && this.companyAccess) for (const p of this.store.workspaceMembers(doc.workspaceId)) if (!doc.members[p.id]) out.push({ id: p.id, name: p.name, agent: false });
    return out;
  }
  /**
   * Who does "@Name" in this text point at? `picked` are ids chosen from the suggestion list: they settle which of two
   * namesakes is meant. Typed by hand, a full name or a first name counts only when a single person has it.
   * `mentions` are the plain @words left over: those can call an agent, whose id wins over a person's first name.
   */
  _tagged(doc, body, picked = []) {
    const everyone = this.people(doc.id);
    const people = everyone.filter((p) => !p.agent);
    const agents = new Set(everyone.filter((p) => p.agent).map((p) => p.id.toLowerCase()));
    const lower = body.toLowerCase();
    const spans = [];
    const found = new Set();
    const labels = new Map(); // text -> ids
    const label = (t, id) => { const k = t.toLowerCase(); if (k) labels.set(k, (labels.get(k) ?? new Set()).add(id)); };
    for (const p of people) { label(p.name, p.id); const first = p.name.split(/\s+/)[0]; if (first !== p.name) label(first, p.id); }
    for (const [text, ids] of [...labels].sort((a, b) => b[0].length - a[0].length)) {
      if (agents.has(text) && ![...ids].some((id) => picked.includes(id))) continue;
      for (let i = lower.indexOf(`@${text}`); i >= 0; i = lower.indexOf(`@${text}`, i + 1)) {
        const end = i + 1 + text.length;
        if ((i > 0 && !/[\s(]/.test(lower[i - 1])) || /[\p{L}\p{N}_@]/u.test(lower[end] ?? '')) continue;
        if (spans.some(([a, b]) => i < b && end > a)) continue;
        spans.push([i, end]);
        const chosen = [...ids].filter((id) => picked.includes(id));
        for (const id of chosen.length ? chosen : ids.size === 1 ? ids : []) found.add(id);
      }
    }
    let rest = body;
    for (const [a, b] of spans) rest = rest.slice(0, a) + ' '.repeat(b - a) + rest.slice(b);
    return { people: [...found], mentions: mentionsOf(rest) };
  }

  canRead(doc, user) { return this._atLeast(doc, user, 'viewer'); }

  /**
   * Documents saved under older addressing rules lack ids on elements that are addressable now (divs, cards,
   * custom elements, ...). Give them ids as one audited revision with a keyframe, so history still replays to
   * its recorded hashes. Idempotent: a document that is fully identified gets no revision.
   */
  reindexDoc(docId, by = 'system:reindex') {
    const doc = this._doc(docId);
    const parsed = parseDoc(doc.html);
    const { assigned, nextId } = assignIds(parsed.root, doc.nextId);
    if (!assigned.length) return { ok: true, added: 0 };
    const meta = Object.fromEntries(Object.entries(doc.meta).map(([k, v]) => [k, { ...v }]));
    for (const id of assigned) meta[id] = { v: 1, sv: 1, f: 1 };
    const state = { html: serializeDoc(parsed), meta, nextId };
    const rev = this._record(doc, { state, ops: [], changes: [{ op: 'reindex', added: assigned }], author: by, source: 'reindex', keyframe: true });
    return { ok: true, added: assigned.length, revision: rev };
  }

  setPolicy(docId, patch, by = 'system') {
    const doc = this._doc(docId);
    this._tx(() => {
      doc.policy = { ...doc.policy, ...patch };
      doc.updatedAt = this.now();
      this.store.saveDoc(doc);
      this._audit(docId, by, 'policy.set', patch);
    });
  }

  /** The stronger of the person's own role and the role everyone in the document's workspace has. Agents only ever have their own. */
  _role(doc, user) {
    const own = doc.members[user] ?? null;
    const company = this.companyAccess && !own?.agent ? doc.props?.company : null;
    if (!company || (own && ROLE_RANK[own.role] >= ROLE_RANK[company])) return own?.role ?? null;
    const u = this.store.getUser(user);
    return u && u.kind === 'human' && !u.erased_at && !user.includes(':') && this.store.workspaceRole(doc.workspaceId, user) ? company : own?.role ?? null;
  }
  roleOf(doc, user) { return this._role(doc, user); }
  _isAgent(doc, user) { return !!doc.members[user]?.agent; }
  _atLeast(doc, user, role) { const r = this._role(doc, user); return r !== null && ROLE_RANK[r] >= ROLE_RANK[role]; }

  // ---------- soft locks (a person has this block open) ----------
  lock(docId, blockId, user) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, user, 'editor') || this._isAgent(doc, user)) return { ok: false, reason: 'forbidden' };
    const held = this.lockedBy(docId, blockId);
    if (held && held !== user) return { ok: false, reason: 'locked', by: held };
    this.locks[`${docId}:${blockId}`] = { user, until: this.now() + LOCK_TTL_MS };
    this._emit('block:locked', { docId, blockId, user });
    return { ok: true };
  }
  unlock(docId, blockId, user) {
    const k = `${docId}:${blockId}`;
    if (this.locks[k]?.user === user) { delete this.locks[k]; this._emit('block:unlocked', { docId, blockId, user }); }
  }
  lockedBy(docId, blockId) {
    const l = this.locks[`${docId}:${blockId}`];
    if (!l) return null;
    if (l.until <= this.now()) { delete this.locks[`${docId}:${blockId}`]; return null; }
    return l.user;
  }

  /** Blocks an op list would change (for lock checks). Transforms are expanded; a rewrite touches everything. */
  _targets(doc, ops, trusted = false) {
    const out = new Set();
    for (const o of ops) {
      if (o.op === 'insert') continue;
      if (o.op === 'rewrite') { for (const id of Object.keys(doc.meta)) out.add(id); continue; }
      if (o.op === 'transform') {
        try { for (const c of applyOps(doc, [o], { checkExpect: false, trusted }).changes) out.add(c.block); } catch { /* nothing to lock */ }
        continue;
      }
      if (o.block) out.add(o.block);
      for (const a of o.absorb ?? []) out.add(a);
    }
    return [...out];
  }
  _lockedTarget(doc, ops, user, trusted) {
    for (const t of this._targets(doc, ops, trusted)) {
      const by = this.lockedBy(doc.id, t);
      if (by && by !== user) return { block: t, by };
    }
    return null;
  }

  // ---------- direct edits (block level, optimistic version check) ----------
  directEdit({ docId, user, ops, baseRev = null }) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, user, 'editor') || this._isAgent(doc, user)) return { ok: false, reason: 'forbidden' };
    if (baseRev !== null && baseRev !== doc.rev) return { ok: false, reason: 'changed', rev: doc.rev, message: `the document is at revision ${doc.rev}, not ${baseRev}` };
    try {
      validateShape(ops);
      if (ops.some((o) => o.op === 'rewrite') && this._role(doc, user) !== 'owner') return { ok: false, reason: 'forbidden', message: 'only the owner can rewrite a whole document' };
      const filled = withExpectations(ops, doc);
      const lock = this._lockedTarget(doc, filled, user, false);
      if (lock) return { ok: false, reason: 'locked', ...lock };
      const rev = this._commit(doc, filled, { author: user, source: 'direct' });
      return { ok: true, revision: rev };
    } catch (e) {
      if (e instanceof OpError) return { ok: false, reason: e.code, block: e.blockId, message: e.message };
      throw e;
    }
  }

  _commit(doc, ops, { author, source, proposalId = null, trusted = false }) {
    const { state, changes, lineage } = applyOps(doc, ops, { trusted });
    if (!changes.length) throw new OpError('noop', 'these ops change nothing');
    return this._record(doc, { state, ops, changes, lineage, author, source, proposalId });
  }

  /** Append one revision: ops + changes, the new head, identity records and an audit event, atomically. */
  _record(doc, { state, ops, changes, lineage = [], author, source, proposalId = null, keyframe = false, epoch = doc.epoch }) {
    const rev = doc.rev + 1;
    const at = this.now();
    const htmlHash = sha256(state.html);
    if (source !== 'reindex' && this.limits.bytes) {
      // Roughly what is about to be stored: the history entry and the growth of the page, an embedded file counted only if new.
      const after = this.store.assets.cost(doc.id, [JSON.stringify(ops), JSON.stringify(changes), state.html]);
      this._room(doc.workspaceId, { bytes: after - this.store.assets.cost(doc.id, [doc.html]) });
    }
    this._tx(() => {
      const stored = this.store.addRevision({ docId: doc.id, rev, at, author, source, proposalId, ops, changes, htmlHash });
      if (keyframe || rev % this.keyframeEvery === 0 || changes.length > 200 || source === 'rewrite') {
        this.store.putKeyframe({ docId: doc.id, rev, html: state.html, meta: state.meta, nextId: state.nextId, epoch });
      }
      for (const c of changes) {
        if (c.op === 'delete') for (const id of c.removed) this.store.addTombstone(doc.id, id, rev, c.block);
        else if (c.op === 'merge') for (const a of c.absorbed) this.store.addTombstone(doc.id, a.id, rev, a.id);
        else if (c.op === 'rewrite') for (const r of c.removedInfo) this.store.addTombstone(doc.id, r.id, rev, r.root);
        else if (c.op === 'restore') for (const id of c.removed) this.store.addTombstone(doc.id, id, rev, id);
      }
      for (const l of lineage) this.store.addLineage(doc.id, rev, l.from, l.to, l.relation);
      this.store.ensureUser(author, { at });
      this.store.saveDoc({ ...doc, html: state.html, meta: state.meta, nextId: state.nextId, rev, epoch, updatedAt: at });
      this.store.addHistoryBytes(doc.id, stored);
      this._audit(doc.id, author, 'revision', { rev, source, proposalId, htmlHash, ops: ops.length, changes: changes.length });
    });
    Object.assign(doc, { html: state.html, meta: state.meta, nextId: state.nextId, rev, epoch, updatedAt: at });
    this._emit('revision', { docId: doc.id, rev, source, proposalId });
    this._refreshStale(doc, proposalId);
    return rev;
  }

  // ---------- history, audit, reversion ----------
  history(docId) {
    this._doc(docId);
    return this.store.listRevisions(docId);
  }
  revision(docId, rev) {
    this._doc(docId);
    const r = this.store.getRevision(docId, rev);
    return r && { rev: r.rev, at: r.at, author: r.author, source: r.source, proposalId: r.proposalId, htmlHash: r.htmlHash, ops: r.ops, changes: r.changes };
  }
  /** State (html, versions, id counter) as of a revision: nearest keyframe plus replayed ops, verified against its hash. */
  stateAt(docId, rev) {
    const doc = this._doc(docId);
    if (rev === doc.rev) return { html: doc.html, meta: doc.meta, nextId: doc.nextId };
    const row = this.store.getRevision(docId, rev);
    if (!row) return null;
    const kf = this.store.keyframeAtOrBefore(docId, rev);
    let st = { html: kf.html, meta: kf.meta, nextId: kf.nextId };
    for (let r = kf.rev + 1; r <= rev; r++) st = applyOps(st, this.store.getRevision(docId, r).ops, { checkExpect: false, trusted: true }).state;
    if (sha256(st.html) !== row.htmlHash) throw new OpError('corrupt', `revision ${rev} does not replay to its recorded hash`);
    return st;
  }
  at(docId, rev) { return this.stateAt(docId, rev)?.html; }
  auditLog(docId, opts) { this._doc(docId); return this.store.listAudit(docId, opts); }
  tombstones(docId) { this._doc(docId); return this.store.listTombstones(docId); }
  lineage(docId, blockId) { return this.store.lineageFrom(docId, blockId); }

  /** Check the whole trail: audit hash chain, and that every revision replays to the hash recorded for it. */
  verify(docId) {
    const doc = this._doc(docId);
    const problems = [];
    let prev = AUDIT_GENESIS; let n = 0;
    for (const r of this.store.auditRows(docId)) {
      n += 1;
      if (r.seq !== n) problems.push({ kind: 'audit', seq: r.seq, message: `expected event ${n}` });
      if (r.prev_hash !== prev || auditHash(prev, docId, r.seq, r.at, r.actor, r.type, r.data) !== r.hash) problems.push({ kind: 'audit', seq: r.seq, message: 'hash chain broken' });
      prev = r.hash;
    }
    const revs = this.store.listRevisions(docId);
    let st = null;
    for (const r of revs) {
      try {
        if (r.source === 'create' || r.source === 'restore' || r.source === 'reindex' || r.source === 'legacy' || !st) {
          const kf = this.store.keyframeAtOrBefore(docId, r.rev);
          if (kf.rev !== r.rev) problems.push({ kind: 'revision', rev: r.rev, message: 'missing keyframe' });
          st = { html: kf.html, meta: kf.meta, nextId: kf.nextId };
        } else {
          st = applyOps(st, this.store.getRevision(docId, r.rev).ops, { checkExpect: false, trusted: true }).state;
        }
        if (sha256(st.html) !== r.htmlHash) problems.push({ kind: 'revision', rev: r.rev, message: 'replay does not match recorded hash' });
        if (r.keyframe) {
          const kf = this.store.keyframeAtOrBefore(docId, r.rev);
          if (kf.rev === r.rev && kf.htmlHash !== r.htmlHash) problems.push({ kind: 'keyframe', rev: r.rev, message: 'keyframe differs from revision hash' });
        }
      } catch (e) { problems.push({ kind: 'revision', rev: r.rev, message: String(e.message) }); break; }
    }
    if (st && sha256(st.html) !== sha256(doc.html)) problems.push({ kind: 'head', message: 'the stored head differs from the replayed history' });
    return { ok: problems.length === 0, revisions: revs.length, keyframes: revs.filter((r) => r.keyframe).length, auditEvents: n, problems };
  }

  /** Make an earlier revision the head again, as a new revision. Owner only. Nothing is erased. */
  restoreRevision(docId, toRev, user) {
    const doc = this._doc(docId);
    if (this._role(doc, user) !== 'owner') return { ok: false, reason: 'forbidden' };
    if (!Number.isInteger(toRev) || toRev < 1 || toRev >= doc.rev) return { ok: false, reason: 'invalid', message: `revision must be between 1 and ${doc.rev - 1}` };
    const snap = this.stateAt(docId, toRev);
    if (sha256(snap.html) === sha256(doc.html)) return { ok: false, reason: 'noop' };
    // Restored blocks get versions from a new epoch, so a proposal written against the old text can never match them.
    const epoch = doc.epoch + 1;
    const base = epoch * 1_000_000;
    const meta = Object.fromEntries(Object.keys(snap.meta).map((id) => [id, { v: base, sv: base, f: base }]));
    const removed = Object.keys(doc.meta).filter((id) => !(id in snap.meta));
    const restored = Object.keys(snap.meta).filter((id) => !(id in doc.meta));
    const rev = this._record(doc, {
      state: { html: snap.html, meta, nextId: Math.max(doc.nextId, snap.nextId) },
      ops: [{ op: 'restore', toRev }], changes: [{ op: 'restore', toRev, removed, restored }],
      author: user, source: 'restore', keyframe: true, epoch,
    });
    return { ok: true, revision: rev };
  }

  /**
   * Undo one revision as a proposal. Blocks that nobody touched since are reverted; blocks that changed
   * again are reported and left alone. Re-inserted blocks keep their original ids (and their comments).
   */
  revertRevision(docId, rev, user, { apply = false } = {}) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, user, 'editor') || this._isAgent(doc, user)) return { ok: false, reason: 'forbidden' };
    const row = this.store.getRevision(docId, rev);
    if (!row || rev < 2) return { ok: false, reason: 'invalid', message: 'no such revision to revert' };
    if (row.source === 'restore' || row.changes.some((c) => c.op === 'rewrite' || c.op === 'restore')) {
      return { ok: false, reason: 'use-restore', message: 'this revision cannot be undone block by block; restore the previous revision instead' };
    }
    const after = this.stateAt(docId, rev);
    const { ops: inv, skipped } = inverseOps(row.changes, after);
    const kept = [];
    for (const op of inv) {
      const tryOp = (o) => { applyOps(doc, [withoutAlt(o)], { trusted: true }); return withoutAlt(o); };
      try { kept.push(tryOp(op)); } catch (e) {
        if (!(e instanceof OpError)) throw e;
        const alt = withAlt(op);
        try { if (!alt) throw e; kept.push(tryOp(alt)); } catch (e2) {
          if (!(e2 instanceof OpError)) throw e2;
          skipped.push({ block: op.block ?? opBlocks(op)[0] ?? null, code: e2.code, message: e2.message });
        }
      }
    }
    if (!kept.length) return { ok: false, reason: 'conflict', skipped, message: 'everything this revision changed has changed again' };
    const out = this._propose({ docId, author: user, requester: user, kind: 'revert', intent: `Revert revision ${rev}`, ops: kept }, true);
    if (!out.ok) return out;
    out.proposal.revertOf = rev;
    this._saveProposal(out.proposal);
    const res = { ...out, skipped, partial: skipped.length > 0 };
    if (apply) {
      const a = this.accept(out.proposal.id, user);
      return { ...res, applied: a.ok, revision: a.revision, reason: a.ok ? undefined : a.reason };
    }
    return res;
  }

  // ---------- proposals ----------
  propose({ docId, author, requester = author, threadId = null, kind = null, intent, ops }) {
    return this._propose({ docId, author, requester, threadId, kind, intent, ops }, false);
  }

  _kindViolation(doc, kind, ops) {
    const allowed = kind && ({ ...KIND_RULES, ...(doc.policy.kindRules ?? {}) })[kind];
    if (allowed && !ops.every((o) => allowed.includes(o.op))) return `a "${kind}" proposal may only contain ${allowed.join(', ')} ops`;
    return null;
  }

  _expansion(doc, p) {
    if (!p.ops.some((o) => o.op === 'transform')) return null;
    try { return sha256(JSON.stringify(this._apply(doc, p, p.ops, { checkExpect: false }).changes.map((c) => [c.block, c.before, c.after]))); } catch { return null; }
  }

  _propose({ docId, author, requester = author, threadId = null, kind = null, intent, ops }, trusted) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, author, 'commenter')) return { ok: false, reason: 'forbidden' };
    if (threadId) {
      if (this.store.getComment(threadId) && this.store.getComment(threadId).docId !== docId) return { ok: false, reason: 'invalid', message: 'no such thread' };
      const open = this.listProposals(docId).find((p) => p.threadId === threadId);
      if (open) return this.revise(open.id, { author, intent, ops });
    }
    validateShape(ops, { trusted });
    const bad = this._kindViolation(doc, kind, ops);
    if (bad) return { ok: false, reason: 'invalid', message: bad };
    const p = {
      id: null, docId, threadId, author, requester, kind, intent,
      ops: withExpectations(ops, doc), baseRev: doc.rev, version: 1, status: 'open', history: [], createdAt: this.now(),
    };
    if (trusted) p.trusted = true;
    this._tx(() => {
      p.id = `p${this.store.nextCounter('proposal')}`;
      p.expansion = this._expansion(doc, p);
      if (p.expansion === null) delete p.expansion;
      this._saveProposal(p);
      this._audit(docId, author, 'proposal.open', { id: p.id, kind, intent, requester, ops: ops.length, threadId });
      for (const o of this._owners(doc)) if (o !== requester) this._notify(doc, o, 'proposal', author, p.id);
    });
    this._proposals.set(p.id, p);
    this._linkThread(p);
    this._emit('proposal:opened', { docId, proposalId: p.id });
    const warn = this._overlapWarnings(p);
    if (kind && doc.policy.autoAcceptKinds.includes(kind) && !warn.length && !this._touchesActive(doc, p, p.ops)) {
      const r = this.accept(p.id, 'system:auto', { _auto: true });
      if (r.ok) return { ok: true, proposal: this.proposal(p.id), autoAccepted: true, warnings: [] };
    }
    return { ok: true, proposal: p, warnings: warn, blockedBy: warn.map((w) => w.proposalId) };
  }

  _linkThread(p) {
    if (!p.threadId) return;
    const root = this.store.getComment(p.threadId);
    if (!root || root.docId !== p.docId || root.proposalIds.includes(p.id)) return;
    root.proposalIds.push(p.id);
    this.store.saveComment(root);
  }

  revise(proposalId, { author, intent, ops }) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    if (p.status !== 'open') return { ok: false, reason: 'closed' };
    validateShape(ops, { trusted: !!p.trusted });
    const bad = this._kindViolation(doc, p.kind, ops);
    if (bad) return { ok: false, reason: 'invalid', message: bad };
    this._tx(() => {
      p.history.push({ kind: 'revise', version: p.version, ops: p.ops, intent: p.intent, by: author, at: this.now() });
      p.ops = withExpectations(ops, doc);
      if (intent) p.intent = p.intent === intent ? p.intent : `${p.intent}\n→ ${intent}`;
      p.baseRev = doc.rev;
      p.version += 1;
      const ex = this._expansion(doc, p);
      if (ex) p.expansion = ex; else delete p.expansion;
      this._saveProposal(p);
      this._audit(p.docId, author, 'proposal.revise', { id: p.id, version: p.version, intent });
    });
    this._emit('proposal:revised', { docId: p.docId, proposalId: p.id });
    return { ok: true, proposal: p, revised: true, warnings: this._overlapWarnings(p) };
  }

  /** Other open proposals (other threads) that touch the same things: surfaced early, not at merge time. */
  _overlapWarnings(p) {
    const doc = this._doc(p.docId);
    const mine = touchSets(doc, p.ops, { trusted: !!p.trusted });
    const out = [];
    for (const q of this.listProposals(p.docId)) {
      if (q.id === p.id) continue;
      if (q.threadId && q.threadId === p.threadId) continue;
      const blocks = overlapBlocks(mine, touchSets(doc, q.ops, { trusted: !!q.trusted }));
      if (blocks.length) out.push({ proposalId: q.id, requester: q.requester, intent: q.intent, blocks });
    }
    return out;
  }

  overlaps(proposalId) { return this._overlapWarnings(this._prop(proposalId)); }

  /** Who is waiting on which block. */
  claims(docId) {
    const doc = this._doc(docId);
    const out = {};
    for (const p of this.listProposals(docId)) {
      const t = touchSets(doc, p.ops, { trusted: !!p.trusted });
      for (const b of [...t.hard, ...t.patch, ...t.fmt]) (out[b] ||= []).push(p.id);
    }
    return out;
  }

  /** Per-item freshness: which ops still apply and which went stale (and why). */
  _items(doc, p, ops = p.ops) {
    return ops.map((op, index) => {
      try { this._apply(doc, p, [op]); return { index, clean: true }; } catch (e) {
        if (e instanceof OpError) return { index, clean: false, code: e.code, block: e.blockId, message: e.message };
        throw e;
      }
    });
  }

  freshness(proposalId) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    try {
      this._apply(doc, p);
      return { clean: true };
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
      const out = { clean: false, code: e.code, block: e.blockId, message: e.message, items: this._items(doc, p) };
      if (e.code === 'missing' && e.blockId) {
        out.lineage = this.store.lineageFrom(doc.id, e.blockId);
        out.tombstone = this.store.getTombstone(doc.id, e.blockId);
      }
      return out;
    }
  }

  diff(proposalId) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    try {
      return { ok: true, changes: this._apply(doc, p).changes };
    } catch (e) {
      if (e instanceof OpError) return { ok: false, ...this.freshness(proposalId) };
      throw e;
    }
  }

  /** The document as it would be if the proposal were accepted (for a rendered preview). */
  preview(proposalId, { items } = {}) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    const ops = items ? p.ops.filter((_, i) => items.includes(i)) : p.ops;
    try {
      const r = this._apply(doc, p, ops);
      return { ok: true, html: r.state.html, changed: r.changes.flatMap((c) => [c.block, ...(c.added ?? []), ...(c.absorbed ?? []).map((a) => a.id)]).filter(Boolean) };
    } catch (e) {
      if (e instanceof OpError) return { ok: false, code: e.code, message: e.message };
      throw e;
    }
  }

  _impact(doc, p) {
    try { return new Set(this._apply(doc, p, p.ops, { checkExpect: false }).changes.map((c) => c.block)).size; } catch { return p.ops.length; }
  }

  /** `items` (op indices) narrows the judgement to the ops that would actually be applied. */
  canApprove(proposalId, user, items = null) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    if (user === 'system:auto') return true;
    if (this._isAgent(doc, user) || !this._role(doc, user)) return false;
    const structural = p.ops.some((o) => STRUCTURAL.has(o.op));
    if (this._role(doc, user) === 'owner') return true;
    if (this._role(doc, user) === 'editor') return !structural || doc.policy.editorsCanStructure;
    // A comment author may approve their own small, in-place requests, unless they change what runs or where the page points.
    return user === p.requester && !structural && this._impact(doc, p) <= doc.policy.smallMaxBlocks && this._atLeast(doc, user, 'commenter') && !this._touchesActive(doc, p, this._chosen(p, items));
  }

  _chosen(p, items) {
    return Array.isArray(items) && items.every((i) => Number.isInteger(i) && i >= 0 && i < p.ops.length) ? p.ops.filter((_, i) => items.includes(i)) : p.ops;
  }

  /** Fails closed: a proposal that cannot be applied cannot be shown to be harmless. */
  _touchesActive(doc, p, ops) {
    try { return touchesActive(doc.html, this._apply(doc, p, ops, { checkExpect: false }).state.html); } catch { return true; }
  }

  /**
   * Accept exactly what the reviewer saw: pass `seenVersion` (proposal.version at render time).
   * `items` accepts only some ops of a proposal; the rest stay open. Accept never regenerates silently:
   * a stale proposal is refreshed and shown again.
   */
  accept(proposalId, user, { seenVersion, items = null, _auto = false } = {}) {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    if (p.status !== 'open') return { ok: false, reason: 'closed' };
    if (!_auto && !this.canApprove(proposalId, user, items)) return { ok: false, reason: 'forbidden' };
    if (seenVersion !== undefined && seenVersion !== p.version) return { ok: false, reason: 'changed', version: p.version };
    if (items && (!Array.isArray(items) || !items.length || items.some((i) => !Number.isInteger(i) || i < 0 || i >= p.ops.length))) return { ok: false, reason: 'invalid', message: 'items must be op indices of this proposal' };
    const chosen = items ? new Set(items) : null;
    const ops = chosen ? p.ops.filter((_, i) => chosen.has(i)) : p.ops;
    const lock = this._lockedTarget(doc, ops, user, !!p.trusted);
    if (lock) return { ok: false, reason: 'locked', ...lock };
    try { this._apply(doc, p, ops); } catch (e) {
      if (!(e instanceof OpError)) throw e;
      const f = this.freshness(proposalId);
      this._emit('proposal:stale', { docId: p.docId, proposalId: p.id, ...f });
      if (this.autoRefresh && this.regenerator && !p.trusted) this._track(this.refresh(proposalId));
      return { ok: false, reason: 'stale', ...f };
    }
    if (p.expansion) {
      const now = this._expansion(doc, p);
      if (now !== p.expansion) {
        // The text this rule would change is no longer what the reviewer approved.
        this._tx(() => { p.expansion = now ?? undefined; if (now === null) delete p.expansion; p.version += 1; this._saveProposal(p); });
        return { ok: false, reason: 'expansion-changed', version: p.version };
      }
    }
    let rev;
    try {
      rev = this._tx(() => {
        const r = this._commit(doc, ops, { author: user, source: 'proposal', proposalId: p.id, trusted: !!p.trusted });
        if (chosen) {
          p.ops = p.ops.filter((_, i) => !chosen.has(i));
          p.accepted = [...(p.accepted ?? []), { rev: r, count: chosen.size, by: user }];
          p.version += 1;
          p.baseRev = r;
          if (!p.ops.length) { p.status = 'accepted'; p.closedBy = user; p.closedAt = this.now(); }
        } else { p.status = 'accepted'; p.closedBy = user; p.closedAt = this.now(); }
        p.acceptedRev = r;
        this._saveProposal(p);
        this._audit(p.docId, user, 'proposal.accept', { id: p.id, rev: r, items: items ?? 'all', remaining: p.ops.length });
        return r;
      });
    } catch (e) {
      if (e instanceof OpError && e.code === 'noop') return { ok: false, reason: 'noop' };
      throw e;
    }
    this._emit('proposal:accepted', { docId: p.docId, proposalId: p.id, rev });
    return { ok: true, revision: rev, remaining: p.ops.length };
  }

  /** After ANY new revision, open proposals it invalidated are refreshed right away, so a reviewer never meets a dead diff. */
  _refreshStale(doc, exceptId = null) {
    for (const q of this.listProposals(doc.id)) {
      if (q.id === exceptId) continue;
      const f = this.freshness(q.id);
      if (f.clean) continue;
      this._emit('proposal:stale', { docId: doc.id, proposalId: q.id, ...f });
      if (this.autoRefresh && this.regenerator && !q.trusted) this._track(this.refresh(q.id));
    }
  }

  reject(proposalId, user, reason = '') {
    const p = this._prop(proposalId);
    const doc = this._doc(p.docId);
    if (p.status !== 'open') return { ok: false, reason: 'closed' };
    if (!this.canApprove(proposalId, user) && user !== p.author) return { ok: false, reason: 'forbidden' };
    this._tx(() => {
      p.status = user === p.author ? 'withdrawn' : 'rejected';
      p.closedBy = user; p.closedAt = this.now(); p.reason = reason;
      this._saveProposal(p);
      this._audit(doc.id, user, 'proposal.close', { id: p.id, status: p.status, reason });
    });
    this._emit('proposal:closed', { docId: doc.id, proposalId: p.id, status: p.status });
    return { ok: true };
  }

  /**
   * Re-derive a stale proposal from its intent against the current head.
   * The regenerator may return {ops} (a full replacement), {items: {index: ops|null}} (only the stale ops)
   * or {obsolete}. Compare-and-set: if the head moves while it thinks, go again on the new head.
   */
  async refresh(proposalId, { maxAttempts = 3 } = {}) {
    let p = this._prop(proposalId);
    let doc = this._doc(p.docId);
    if (p.status !== 'open') return { ok: false, reason: 'closed' };
    if (p.trusted) return { ok: false, reason: 'not-refreshable' };
    if (!this.regenerator) return { ok: false, reason: 'no-regenerator' };
    if (this.freshness(proposalId).clean) return { ok: true, unchanged: true };
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const seenRev = doc.rev;
      const seen = { html: doc.html, meta: JSON.parse(JSON.stringify(doc.meta)) };
      const f = this.freshness(proposalId);
      const blocks = {};
      for (const o of p.ops) for (const id of opBlocks(o)) if (!(id in blocks)) blocks[id] = blockView(doc, id);
      let out;
      try {
        out = await this.regenerator({
          proposal: structuredClone(p), conflict: f, staleItems: (f.items ?? []).filter((i) => !i.clean).map((i) => i.index),
          blocks, headRev: seenRev, html: doc.html,
        });
      } catch (e) {
        p = this._prop(proposalId);
        p.refreshError = String(e.message ?? e);
        this._saveProposal(p);
        return { ok: false, reason: 'regenerator-failed', message: p.refreshError };
      }
      // Memory may have moved on while we waited: take the current objects, and stop if someone closed it.
      p = this._prop(proposalId);
      doc = this._doc(p.docId);
      if (p.status !== 'open') return { ok: false, reason: 'closed' };
      if (out?.obsolete) {
        this._tx(() => {
          p.status = 'obsolete'; p.reason = out.obsolete; p.closedAt = this.now();
          this._saveProposal(p);
          this._audit(doc.id, 'system:refresh', 'proposal.close', { id: p.id, status: 'obsolete', reason: out.obsolete });
        });
        this._emit('proposal:closed', { docId: doc.id, proposalId: p.id, status: 'obsolete', reason: out.obsolete });
        return { ok: true, obsolete: out.obsolete };
      }
      let ops;
      try {
        ops = out?.items ? p.ops.flatMap((op, i) => (String(i) in out.items ? (out.items[i] ?? []) : [op])) : out?.ops;
        validateShape(ops);
        const bad = this._kindViolation(doc, p.kind, ops);
        if (bad) throw new OpError('invalid', bad);
        ops = withExpectations(ops, seen);
      } catch (e) {
        if (!(e instanceof OpError)) throw e;
        p.refreshError = String(e.message);
        this._saveProposal(p);
        return { ok: false, reason: 'regenerator-invalid', message: e.message };
      }
      let clean = true;
      try { applyOps(doc, ops); } catch (e) { if (e instanceof OpError) clean = false; else throw e; }
      if (!clean) continue; // head moved while we were thinking: go again on the new head
      this._tx(() => {
        p.history.push({ kind: 'refresh', version: p.version, ops: p.ops, fromRev: p.baseRev, toRev: seenRev, at: this.now() });
        p.ops = ops; p.baseRev = seenRev; p.version += 1; delete p.refreshError;
        const ex = this._expansion(doc, p);
        if (ex) p.expansion = ex; else delete p.expansion;
        this._saveProposal(p);
        this._audit(doc.id, 'system:refresh', 'proposal.refresh', { id: p.id, version: p.version, toRev: seenRev });
      });
      this._emit('proposal:refreshed', { docId: doc.id, proposalId: p.id, version: p.version });
      return { ok: true, refreshed: true, version: p.version };
    }
    p.refreshError = `head kept moving; gave up after ${maxAttempts} attempts`;
    this._saveProposal(p);
    return { ok: false, reason: 'contended' };
  }

  listProposals(docId, status = 'open') {
    return this.store.proposalIds(docId, status).map((id) => this.proposal(id));
  }

  // ---------- comments ----------
  /** Add a comment (or a reply, with threadId) anchored to a block, optionally to a quoted passage in it. */
  addComment({ docId, user, body, blockId = null, quote = null, range = null, threadId = null, people = [] }) {
    const doc = this._doc(docId);
    if (!this._atLeast(doc, user, 'commenter')) return { ok: false, reason: 'forbidden' };
    if (typeof body !== 'string' || !body.trim() || body.length > 10_000) return { ok: false, reason: 'invalid', message: 'a comment needs text (max 10,000 characters)' };
    let anchor = null;
    let root = null;
    if (threadId) {
      root = this.store.getComment(threadId);
      if (!root || root.docId !== docId || root.id !== root.threadId) return { ok: false, reason: 'invalid', message: 'no such thread' };
    } else if (blockId) {
      if (!doc.meta[blockId]) return { ok: false, reason: 'invalid', message: `no block ${blockId}` };
      if (quote && !norm(docIndex(doc).text(blockId)).includes(norm(quote))) return { ok: false, reason: 'invalid', message: 'the quoted text is not in that block' };
      anchor = { blockId, quote: quote ? norm(quote) : null, range, blockVersion: doc.meta[blockId].v, rev: doc.rev };
    }
    const { people: tagged, mentions } = this._tagged(doc, body, people);
    const c = this._tx(() => {
      const id = `c${this.store.nextCounter('comment')}`;
      const comment = {
        id, docId, threadId: root ? root.id : id, author: user, body, status: 'open', createdAt: this.now(),
        anchor, mentions, people: tagged, told: tagged, edits: [], proposalIds: [],
      };
      this.store.ensureUser(user, { kind: this._isAgent(doc, user) ? 'agent' : 'human', at: this.now() });
      this.store.saveComment(comment);
      this._audit(docId, user, 'comment.add', { id, threadId: comment.threadId, blockId: anchor?.blockId ?? root?.anchor?.blockId ?? null, mentions, ...(tagged.length ? { people: tagged } : {}) });
      // One notification per person, for the strongest reason.
      const why = new Map(tagged.map((u) => [u, 'mention']));
      if (root) { for (const x of this.store.listComments(docId)) if (x.threadId === root.id && x.id !== id && !why.has(x.author)) why.set(x.author, 'reply'); }
      else for (const o of this._owners(doc)) if (!why.has(o)) why.set(o, 'comment');
      for (const [u, kind] of why) this._notify(doc, u, kind, user, id);
      return comment;
    });
    this._emit('comment:added', { docId, commentId: c.id, threadId: c.threadId });
    this._maybeRespond(doc, c);
    return { ok: true, comment: c };
  }

  editComment(commentId, user, body, people = []) {
    const c = this.store.getComment(commentId);
    if (!c) return { ok: false, reason: 'invalid', message: 'no such comment' };
    if (c.author !== user) return { ok: false, reason: 'forbidden' };
    const doc = this._doc(c.docId);
    if (!this._atLeast(doc, user, 'commenter')) return { ok: false, reason: 'forbidden' };
    if (c.deleted) return { ok: false, reason: 'closed' };
    if (typeof body !== 'string' || !body.trim() || body.length > 10_000) return { ok: false, reason: 'invalid', message: 'a comment needs text (max 10,000 characters)' };
    const t = this._tagged(doc, body, [...people, ...(c.people ?? [])]);
    const told = c.told ?? c.people ?? []; // nobody is told twice about the same comment
    this._tx(() => {
      c.edits.push({ at: this.now(), body: c.body });
      c.body = body; c.mentions = t.mentions; c.people = t.people; c.told = [...new Set([...told, ...t.people])];
      this.store.saveComment(c);
      for (const u of c.people) if (!told.includes(u)) this._notify(doc, u, 'mention', user, c.id);
      this._audit(c.docId, user, 'comment.edit', { id: c.id });
    });
    return { ok: true, comment: c };
  }

  /** Soft delete: the thread structure and the audit trail stay, the text is hidden. */
  deleteComment(commentId, user) {
    const c = this.store.getComment(commentId);
    if (!c) return { ok: false, reason: 'invalid', message: 'no such comment' };
    const doc = this._doc(c.docId);
    if (c.author !== user && this._role(doc, user) !== 'owner') return { ok: false, reason: 'forbidden' };
    this._tx(() => {
      c.deleted = { at: this.now(), by: user };
      this.store.saveComment(c);
      this._audit(c.docId, user, 'comment.delete', { id: c.id });
    });
    return { ok: true };
  }

  resolveThread(threadId, user, resolved = true) {
    const root = this.store.getComment(threadId);
    if (!root || root.id !== root.threadId) return { ok: false, reason: 'invalid', message: 'no such thread' };
    const doc = this._doc(root.docId);
    if (!this._atLeast(doc, user, root.author === user ? 'commenter' : 'editor')) return { ok: false, reason: 'forbidden' };
    this._tx(() => {
      root.status = resolved ? 'resolved' : 'open';
      if (resolved) root.resolved = { at: this.now(), by: user }; else delete root.resolved;
      this.store.saveComment(root);
      this._audit(root.docId, user, resolved ? 'comment.resolve' : 'comment.reopen', { id: root.id });
    });
    return { ok: true, comment: root };
  }

  /** Where does a comment's anchor point now? Follows splits and merges; reports edits and deletions. */
  _anchorState(doc, root, idx) {
    const a = root.anchor;
    if (!a?.blockId) return { state: 'document' };
    const has = (t, q) => norm(t ?? '').includes(q);
    if (idx.has(a.blockId)) {
      const quoteFound = a.quote ? has(idx.text(a.blockId), a.quote) : null;
      if (a.quote && !quoteFound) {
        for (const l of this.store.lineageFrom(doc.id, a.blockId)) {
          if (l.relation === 'split' && idx.has(l.to) && has(idx.text(l.to), a.quote)) return { state: 'moved', blockId: l.to, via: 'split', quoteFound: true };
        }
      }
      // With a quoted passage, the quote decides; without one, any change to the block's text counts as an edit.
      const edited = a.quote ? !quoteFound : doc.meta[a.blockId].v !== a.blockVersion;
      return { state: edited ? 'edited' : 'ok', blockId: a.blockId, quoteFound };
    }
    for (const l of this.store.lineageFrom(doc.id, a.blockId)) {
      if (l.relation === 'merged' && idx.has(l.to)) return { state: 'moved', blockId: l.to, via: 'merged', quoteFound: a.quote ? has(idx.text(l.to), a.quote) : null };
    }
    const t = this.store.getTombstone(doc.id, a.blockId);
    let lastText = null;
    if (t) { try { lastText = docIndex(this.stateAt(doc.id, t.deletedRev - 1)).text(a.blockId); } catch { /* history unavailable */ } }
    return { state: 'orphaned', blockId: a.blockId, deletedRev: t?.deletedRev ?? null, lastText };
  }

  listComments(docId, { includeResolved = true } = {}) {
    const doc = this._doc(docId);
    const idx = docIndex(doc);
    const all = this.store.listComments(docId);
    const view = (c) => (c.deleted ? { ...c, body: null, edits: [] } : c);
    const threads = [];
    for (const root of all.filter((c) => c.id === c.threadId)) {
      if (!includeResolved && root.status === 'resolved') continue;
      threads.push({ ...view(root), replies: all.filter((c) => c.threadId === root.id && c.id !== root.id).map(view), anchorState: this._anchorState(doc, root, idx) });
    }
    return threads;
  }

  /** Comments on a block, including ones whose block was split or merged into it. */
  commentsFor(docId, blockId) {
    return this.listComments(docId).filter((t) => t.anchor?.blockId === blockId || t.anchorState.blockId === blockId);
  }

  _maybeRespond(doc, c) {
    if (!this.commentResponder || this._isAgent(doc, c.author)) return;
    const root = c.threadId === c.id ? c : this.store.getComment(c.threadId);
    const members = Object.entries(doc.members).filter(([, m]) => m.agent).map(([id]) => id);
    let agent = c.mentions.map((m) => members.find((id) => id.toLowerCase() === m.toLowerCase())).find(Boolean);
    if (!agent) {
      const open = this.listProposals(doc.id).find((p) => p.threadId === root.id && this._isAgent(doc, p.author));
      if (open) agent = open.author; // a reply in a thread with an open agent proposal is a follow-up for it
    }
    if (agent) this._track(this._respond(doc.id, c.id, agent));
  }

  async _respond(docId, commentId, agent) {
    const doc = this._doc(docId);
    const c = this.store.getComment(commentId);
    const root = this.store.getComment(c.threadId);
    const thread = this.store.listComments(docId).filter((x) => x.threadId === root.id && !x.deleted);
    const block = root.anchor?.blockId ? blockView(doc, root.anchor.blockId) : null;
    const open = this.listProposals(docId).find((p) => p.threadId === root.id && p.status === 'open') ?? null;
    const say = (body) => this.addComment({ docId, user: agent, body, threadId: root.id });
    let out;
    try {
      out = await this.commentResponder({
        doc: { id: doc.id, title: doc.title, rev: doc.rev, html: doc.html }, thread: thread.map((x) => ({ id: x.id, author: x.author, body: x.body })),
        comment: { id: c.id, author: c.author, body: c.body }, anchor: root.anchor, block, agent, openProposal: open && { id: open.id, intent: open.intent, ops: open.ops },
      });
    } catch (e) { say(`I couldn't work on this: ${String(e.message ?? e).slice(0, 200)}`); return; }
    if (out?.ops) {
      let r;
      try { r = this.propose({ docId, author: agent, requester: c.author, threadId: root.id, kind: out.kind ?? null, intent: out.intent ?? c.body, ops: out.ops }); } catch (e) {
        if (!(e instanceof OpError)) throw e;
        say(`I couldn't turn that into a valid edit: ${e.message}`); return;
      }
      if (!r.ok) { say(`I couldn't propose that: ${r.message ?? r.reason}`); return; }
      say(out.reply ?? `Proposed ${r.proposal.id}: ${r.proposal.intent.split('\n').pop()}`);
    } else if (out?.reply) say(out.reply);
  }
}
