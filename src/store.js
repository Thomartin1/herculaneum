// SQLite persistence. Every change writes only what changed: one revision row (ops + changes),
// the document's head row, the proposals it touched and one audit event, all in a single transaction.
// History is stored as ops plus a full snapshot only every N revisions (a "keyframe"), so a revision
// costs about the size of the change, not the size of the document.
//
// The schema is plain SQL (TEXT/INTEGER/BLOB, JSON as TEXT).
import { Assets } from './assets.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const j = (v) => JSON.stringify(v ?? null);
const p = (t) => (t === null || t === undefined ? null : JSON.parse(t));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'human', created_at INTEGER NOT NULL, erased_at INTEGER);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, html TEXT NOT NULL, meta TEXT NOT NULL, next_id INTEGER NOT NULL,
  rev INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, members TEXT NOT NULL, policy TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS revisions (
  doc_id TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, author TEXT NOT NULL, source TEXT NOT NULL,
  proposal_id TEXT, ops TEXT NOT NULL, changes TEXT NOT NULL, html_hash TEXT NOT NULL,
  PRIMARY KEY (doc_id, rev));
CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, data BLOB NOT NULL, raw_size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS keyframes (doc_id TEXT NOT NULL, rev INTEGER NOT NULL, html_hash TEXT NOT NULL, meta TEXT NOT NULL, next_id INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (doc_id, rev));
CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, status TEXT NOT NULL, thread_id TEXT, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS proposals_doc ON proposals (doc_id, status);
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, thread_id TEXT NOT NULL, block_id TEXT, author TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS comments_doc ON comments (doc_id, thread_id);
CREATE TABLE IF NOT EXISTS invites (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (doc_id, email));
CREATE INDEX IF NOT EXISTS invites_email ON invites (email);
CREATE TABLE IF NOT EXISTS doc_props (doc_id TEXT PRIMARY KEY, company_role TEXT, link_token TEXT UNIQUE, collection TEXT);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, doc_id TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
  ref TEXT, at INTEGER NOT NULL, read_at INTEGER);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, read_at);
CREATE TABLE IF NOT EXISTS tombstones (doc_id TEXT NOT NULL, block_id TEXT NOT NULL, deleted_rev INTEGER NOT NULL, root_id TEXT NOT NULL, PRIMARY KEY (doc_id, block_id, deleted_rev));
CREATE TABLE IF NOT EXISTS lineage (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, rev INTEGER NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, relation TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS lineage_from ON lineage (doc_id, from_id);
CREATE TABLE IF NOT EXISTS audit (
  doc_id TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL,
  data TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (doc_id, seq));
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS revisions_no_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS revisions_no_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;
`;

// Schema changes, applied in order and tracked with PRAGMA user_version. Never edit a released step: add one.
const MIGRATIONS = [
  // 1: what listings need without loading documents (F22).
  `ALTER TABLE documents ADD COLUMN blocks INTEGER NOT NULL DEFAULT 0;
   UPDATE documents SET blocks = (SELECT COUNT(*) FROM json_each(documents.meta));
   CREATE TABLE doc_members (doc_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, agent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (doc_id, user_id));
   CREATE INDEX doc_members_user ON doc_members (user_id);
   INSERT INTO doc_members SELECT d.id, j.key, json_extract(j.value, '$.role'), COALESCE(json_extract(j.value, '$.agent'), 0) FROM documents d, json_each(d.members) j;
   UPDATE users SET kind = 'agent' WHERE id IN (SELECT user_id FROM doc_members WHERE agent = 1);
   CREATE INDEX doc_props_company ON doc_props (doc_id) WHERE company_role IS NOT NULL;
   CREATE TABLE doc_text (doc_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL);`,
  // 2: workspaces (F21), and what a hosted server needs (F19). Existing documents and people go to the first workspace.
  `CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, join_domain TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE workspace_members (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (workspace_id, user_id));
   CREATE INDEX workspace_members_user ON workspace_members (user_id);
   CREATE TABLE workspace_invites (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (workspace_id, email));
   CREATE INDEX workspace_invites_email ON workspace_invites (email);
   INSERT INTO workspaces VALUES ('w1', 'Everyone', NULL, 'system', CAST(unixepoch() AS INTEGER) * 1000);
   INSERT INTO kv (k, v) VALUES ('counter.workspace', '1') ON CONFLICT(k) DO NOTHING;
   INSERT INTO workspace_members SELECT 'w1', id, 'member', created_at FROM users WHERE kind = 'human' AND erased_at IS NULL AND id NOT LIKE '%:%';
   ALTER TABLE documents ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'w1';
   ALTER TABLE documents ADD COLUMN history_bytes INTEGER NOT NULL DEFAULT 0;
   UPDATE documents SET history_bytes = (SELECT COALESCE(SUM(LENGTH(ops) + LENGTH(changes)), 0) FROM revisions r WHERE r.doc_id = documents.id);
   CREATE INDEX documents_workspace ON documents (workspace_id);
   CREATE TABLE takedowns (doc_id TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL);
   CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, handled_at INTEGER);
   CREATE TABLE suspended (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL);`,
  // 3: big pages. Revisions are now compressed when large (an older version must not open the database), and the
  // columns that lists and quotas need are indexed, so that SQLite does not walk through each page's HTML to reach them.
  `ALTER TABLE documents ADD COLUMN html_bytes INTEGER NOT NULL DEFAULT 0;
   UPDATE documents SET html_bytes = LENGTH(CAST(html AS BLOB));
   CREATE INDEX documents_list ON documents (id, title, rev, blocks, updated_at, workspace_id, created_at);
   CREATE INDEX documents_usage ON documents (workspace_id, html_bytes, history_bytes);`,
  // 4: embedded files stored once (assets.js). Each document counts the ones it has ever used.
  `CREATE TABLE assets (hash TEXT PRIMARY KEY, prefix TEXT NOT NULL, data BLOB NOT NULL);
   CREATE TABLE doc_assets (doc_id TEXT NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (doc_id, hash));`,
  // 5: deleting a document (F59). A row hides the document from everyone; purged_at is set once its content is erased.
  // The row never holds content: it is the server-wide record of who deleted which document, and when.
  `CREATE TABLE deleted_docs (doc_id TEXT PRIMARY KEY, at INTEGER NOT NULL, by TEXT NOT NULL, purged_at INTEGER);`,
  // 6: documents hidden by an account deletion keep a keyed fingerprint of the owner's address (until purged), so that an
  // erasure request can still find them once the account, and so the address, is gone.
  `ALTER TABLE deleted_docs ADD COLUMN owner_fp TEXT; CREATE INDEX deleted_docs_fp ON deleted_docs (owner_fp) WHERE owner_fp IS NOT NULL;`,
  // 7: Varro's ledger and traces (src/varro/ledger.js). The ledger holds counts and ids, never page text; a trace holds text only on a local server.
  `CREATE TABLE varro_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, doc_id TEXT, workspace_id TEXT, requester TEXT, thread_id TEXT, job_id TEXT, req TEXT,
     step TEXT NOT NULL, model TEXT NOT NULL, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, tokens_cached INTEGER NOT NULL DEFAULT 0,
     cost_micro INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL, prompt_version TEXT, request_id TEXT, latency_ms INTEGER);
   CREATE INDEX varro_usage_at ON varro_usage (at);
   CREATE INDEX varro_usage_doc ON varro_usage (doc_id, at);
   CREATE INDEX varro_usage_who ON varro_usage (requester, at);
   CREATE INDEX varro_usage_ws ON varro_usage (workspace_id, at);
   CREATE TABLE varro_trace (id INTEGER PRIMARY KEY AUTOINCREMENT, usage_id INTEGER, at INTEGER NOT NULL, doc_id TEXT, job_id TEXT, item TEXT, step TEXT NOT NULL,
     prompt_version TEXT, tool_calls INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, latency_ms INTEGER,
     verdict TEXT, outcome TEXT, messages TEXT, answer TEXT, tools TEXT);
   CREATE INDEX varro_trace_job ON varro_trace (job_id, item);
   CREATE INDEX varro_trace_doc ON varro_trace (doc_id);`,
  // 8: Varro's workspace record (I14, design 10.10), the columns the research step will need on the ledger and traces (I9), and Varro's
  // own per-item record (I8). The workspace cap that part 1 kept in the kv table moves into the record.
  `CREATE TABLE varro_workspace (workspace_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, caps TEXT NOT NULL DEFAULT '{}', settings TEXT NOT NULL DEFAULT '{}');
   INSERT INTO varro_workspace (workspace_id, caps) SELECT substr(k, 10, length(k) - 23), json_object('cap_eur', CAST(v AS REAL)) FROM kv WHERE k LIKE 'wsetting.%.varro.cap_eur';
   DELETE FROM kv WHERE k LIKE 'wsetting.%.varro.cap_eur';
   ALTER TABLE varro_usage ADD COLUMN payer TEXT NOT NULL DEFAULT 'operator';
   ALTER TABLE varro_trace ADD COLUMN payer TEXT NOT NULL DEFAULT 'operator';
   ALTER TABLE varro_trace ADD COLUMN source_id TEXT;
   ALTER TABLE varro_trace ADD COLUMN tool TEXT;
   ALTER TABLE varro_trace ADD COLUMN bytes INTEGER;
   CREATE TABLE varro_item (proposal_id TEXT NOT NULL, item_index INTEGER NOT NULL, job_id TEXT NOT NULL, requester TEXT NOT NULL, sources TEXT, PRIMARY KEY (proposal_id, item_index));`,
];
export const SCHEMA_VERSION = MIGRATIONS.length;

export const AUDIT_GENESIS = 'GENESIS';
export const auditHash = (prev, docId, seq, at, actor, type, data) => sha256(`${prev}\n${docId}\n${seq}\n${at}\n${actor}\n${type}\n${data}`);

export class SqliteStore {
  constructor(file = ':memory:') {
    this.file = file;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    this._q = new Map();
    this._depth = 0;
    this._migrate();
    this.assets = new Assets(this);
  }

  /** Set it unless another process just did; returns what is there. */
  initSetting(k, v) { this.q('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').run(`setting.${k}`, v); return this.getSetting(k); }
  putAsset(docId, hash, prefix, data) {
    this.q('INSERT OR IGNORE INTO assets (hash, prefix, data) VALUES (?, ?, ?)').run(hash, prefix, data);
    this.q('INSERT OR IGNORE INTO doc_assets (doc_id, hash, bytes) VALUES (?, ?, ?)').run(docId, hash, data.length);
  }
  getAsset(hash) { return this.q('SELECT prefix, data FROM assets WHERE hash = ?').get(hash) ?? null; }
  hasAsset(docId, hash) { return !!this.q('SELECT 1 FROM doc_assets WHERE doc_id = ? AND hash = ?').get(docId, hash); }
  _pack(docId, v) { const s = this.assets.strip(docId, j(v)); return s.length > 4096 ? zlib.gzipSync(s) : s; }
  _unpack(v) { return JSON.parse(this.assets.restore(typeof v === 'string' ? v : zlib.gunzipSync(v).toString('utf8'))); }

  /** Bring the database to this version of the code, in one transaction. A database with documents is copied first. */
  _migrate() {
    const have = this.db.prepare('PRAGMA user_version').get().user_version;
    if (have > SCHEMA_VERSION) throw new Error(`${this.file} was written by a newer version of Herculaneum (schema ${have}, this one knows ${SCHEMA_VERSION}). Upgrade, or restore a backup.`);
    this.db.exec(SCHEMA);
    if (have === SCHEMA_VERSION) return;
    if (this.file !== ':memory:' && this.db.prepare('SELECT 1 FROM documents LIMIT 1').get()) {
      const copy = `${this.file}.before-v${SCHEMA_VERSION}`;
      if (!fs.existsSync(copy)) { this.db.prepare('VACUUM INTO ?').run(copy); fs.chmodSync(copy, 0o600); }
    }
    this.tx(() => {
      for (const step of MIGRATIONS.slice(have)) this.db.exec(step);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  close() { this.db.close(); }
  q(sql) { let s = this._q.get(sql); if (!s) { s = this.db.prepare(sql); this._q.set(sql, s); } return s; }

  /** Run fn in a transaction (nested calls become savepoints). Rolls back on throw. */
  tx(fn) {
    const outer = this._depth === 0;
    const sp = `sp${this._depth}`;
    this.db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this._depth += 1;
    try {
      const r = fn();
      this._depth -= 1;
      this.db.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
      return r;
    } catch (e) {
      this._depth -= 1;
      this.db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }

  // ---------- counters ----------
  getCounter(name) { const r = this.q('SELECT v FROM kv WHERE k = ?').get(`counter.${name}`); return r ? Number(r.v) : 0; }
  nextCounter(name) {
    const n = this.getCounter(name) + 1;
    this.q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(`counter.${name}`, String(n));
    return n;
  }
  setCounterAtLeast(name, n) { if (this.getCounter(name) < n) this.q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(`counter.${name}`, String(n)); }

  // ---------- users ----------
  ensureUser(id, { kind = 'human', at = Date.now() } = {}) {
    this.q('INSERT OR IGNORE INTO users (id, display_name, kind, created_at) VALUES (?, ?, ?, ?)').run(id, id, kind, at);
  }
  setKind(id, kind) { this.q('UPDATE users SET kind = ? WHERE id = ? AND kind <> ?').run(kind, id, kind); }
  /** A random name for this database, so a client can tell it from another one at the same address. */
  dbId() { let v = this.getSetting('db.id'); if (!v) { v = randomBytes(9).toString('base64url'); this.setSetting('db.id', v); } return v; }
  setDisplayName(id, name) { if (typeof name !== 'string' || !name.trim()) return; this.q('UPDATE users SET display_name = ? WHERE id = ? AND display_name <> ? AND erased_at IS NULL').run(name, id, name); }
  /** Ids of the programs that hold a place in some document: their names are theirs, not a person's to take. */
  agentIds() { return this.q("SELECT id FROM users WHERE kind = 'agent'").all().map((r) => r.id); }
  getUser(id) { return this.q('SELECT * FROM users WHERE id = ?').get(id) ?? null; }
  /** Pseudonymize a person: ids in the audit trail stay, the name behind them goes. */
  eraseUser(id, at = Date.now()) {
    const alias = `erased-${sha256(id).slice(0, 8)}`;
    this.q('UPDATE users SET display_name = ?, erased_at = ? WHERE id = ?').run(alias, at, id);
    return alias;
  }

  /** Varro's record for one workspace (I14): the switch (off by default), its caps and its other settings. */
  varroWorkspace(workspaceId) {
    const r = this.q('SELECT enabled, caps, settings FROM varro_workspace WHERE workspace_id = ?').get(String(workspaceId));
    return r ? { enabled: !!r.enabled, caps: JSON.parse(r.caps), settings: JSON.parse(r.settings) } : { enabled: false, caps: {}, settings: {} };
  }
  setVarroWorkspace(workspaceId, patch) {
    const cur = this.varroWorkspace(workspaceId);
    const next = { ...cur, ...patch, caps: { ...cur.caps, ...patch.caps }, settings: { ...cur.settings, ...patch.settings } };
    this.q('INSERT INTO varro_workspace (workspace_id, enabled, caps, settings) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET enabled = excluded.enabled, caps = excluded.caps, settings = excluded.settings')
      .run(String(workspaceId), next.enabled ? 1 : 0, JSON.stringify(next.caps), JSON.stringify(next.settings));
    return next;
  }
  /** Varro's own record of the items of a proposal it wrote: who each answered, and (later) the passages it cites. */
  putVarroItem({ proposalId, index, jobId, requester, sources = null }) {
    this.q('INSERT OR REPLACE INTO varro_item (proposal_id, item_index, job_id, requester, sources) VALUES (?, ?, ?, ?, ?)').run(proposalId, index, jobId, requester, sources ? JSON.stringify(sources) : null);
  }
  /** Drops the rows past the proposal's last item. */
  trimVarroItems(proposalId, count) { this.q('DELETE FROM varro_item WHERE proposal_id = ? AND item_index >= ?').run(proposalId, count); }
  /** After a refresh drops items: the rows of the kept items (old indexes, in order) move to their new places. */
  keepVarroItems(proposalId, kept) {
    const rows = this.varroItems(proposalId);
    this.q('DELETE FROM varro_item WHERE proposal_id = ?').run(proposalId);
    kept.forEach((old, index) => { const r = rows.find((x) => x.index === old); if (r) this.putVarroItem({ proposalId, index, jobId: r.jobId, requester: r.requester, sources: r.sources }); });
  }
  varroItems(proposalId) { return this.q('SELECT item_index AS "index", job_id AS jobId, requester, sources FROM varro_item WHERE proposal_id = ? ORDER BY item_index').all(proposalId).map((r) => ({ ...r, sources: r.sources ? JSON.parse(r.sources) : null })); }
  getSetting(k) { return this.q('SELECT v FROM kv WHERE k = ?').get(`setting.${k}`)?.v ?? null; }
  setSetting(k, v) { this.q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(`setting.${k}`, v); }

  // ---------- invitations: people who have no account yet ----------
  // The address stays here and is deleted once claimed; it never enters the append-only audit log.
  putInvite({ docId, email, role, by, at }) {
    this.q('INSERT INTO invites (doc_id, email, role, invited_by, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(doc_id, email) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, at = excluded.at').run(docId, email, role, by, at);
    return this.q('SELECT id FROM invites WHERE doc_id = ? AND email = ?').get(docId, email).id;
  }
  listInvites(docId) { return this.q('SELECT id, email, role FROM invites WHERE doc_id = ? ORDER BY id').all(docId).map((r) => ({ ...r })); }
  invitesFor(email) { return this.q('SELECT id, doc_id AS docId, role, invited_by AS by FROM invites WHERE email = ? ORDER BY id').all(email).map((r) => ({ ...r })); }
  deleteInvite(id) { return this.q('DELETE FROM invites WHERE id = ?').run(id).changes > 0; }

  // ---------- general access and collection (kept apart from the document row) ----------
  saveProps(docId, { company, link, collection }) {
    this.q('INSERT INTO doc_props (doc_id, company_role, link_token, collection) VALUES (?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET company_role = excluded.company_role, link_token = excluded.link_token, collection = excluded.collection')
      .run(docId, company, link, collection);
  }

  // ---------- notifications ----------
  notify({ user, docId, kind, actor, ref = null, at }) { this.q('INSERT INTO notifications (user_id, doc_id, kind, actor, ref, at) VALUES (?, ?, ?, ?, ?, ?)').run(user, docId, kind, actor, ref, at); }
  notifications(user, docIds, { unread = true, limit = 100 } = {}) {
    return this.q(`SELECT n.id, n.doc_id AS docId, d.title, n.kind, n.actor, n.ref, n.at, n.read_at AS readAt FROM notifications n JOIN documents d ON d.id = n.doc_id WHERE n.user_id = ?${unread ? ' AND n.read_at IS NULL' : ''} AND n.doc_id IN (SELECT value FROM json_each(?)) ORDER BY n.id DESC LIMIT ?`).all(user, JSON.stringify(docIds), limit).map((r) => ({ ...r }));
  }
  markRead(user, docId, at) {
    if (docId) this.q('UPDATE notifications SET read_at = ? WHERE user_id = ? AND doc_id = ? AND read_at IS NULL').run(at, user, docId);
    else this.q('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(at, user);
  }
  moveNotifications(from, to) { this.q('UPDATE notifications SET user_id = ? WHERE user_id = ?').run(to, from); }
  people() { return this.q("SELECT id, display_name AS name FROM users WHERE kind = 'human' AND erased_at IS NULL AND id NOT LIKE '%:%' ORDER BY display_name").all().map((r) => ({ ...r })); }

  // ---------- documents ----------
  _docFrom(r) {
    const props = this.q('SELECT company_role AS company, link_token AS link, collection FROM doc_props WHERE doc_id = ?').get(r.id);
    const d = {
      id: r.id, title: r.title, html: this.assets.restore(r.html), meta: p(r.meta), nextId: r.next_id, rev: r.rev, epoch: r.epoch,
      members: p(r.members), policy: p(r.policy), props: props ? { ...props } : { company: null, link: null, collection: null }, workspaceId: r.workspace_id, createdAt: r.created_at, updatedAt: r.updated_at,
    };
    for (const m of Object.values(d.meta)) m.f ??= 1;
    return d;
  }
  loadDoc(id) { const r = this.q('SELECT * FROM documents WHERE id = ?').get(String(id)); return r ? this._docFrom(r) : null; }
  docIds() { return this.q('SELECT id FROM documents ORDER BY created_at, id').all().map((r) => r.id); }
  countDocs() { return Number(this.q('SELECT COUNT(*) AS n FROM documents').get().n); }
  docIdsOf(user) { return this.q('SELECT doc_id AS id FROM doc_members WHERE user_id = ?').all(user).map((r) => r.id); }
  docIdByLink(token) { return this.q('SELECT doc_id AS id FROM doc_props WHERE link_token = ? AND doc_id NOT IN (SELECT doc_id FROM takedowns) AND doc_id NOT IN (SELECT doc_id FROM deleted_docs)').get(token)?.id ?? null; }
  /**
   * What a person may see, without loading any document: their own memberships, plus (when `company` is true)
   * what is open to everyone in one of their workspaces. Agents never get the latter.
   */
  readable(user, { company }) {
    return this.q(`
      SELECT d.id, d.title, d.rev, d.blocks, d.updated_at AS updatedAt, m.role AS own, m.agent AS agent, pr.collection AS collection, d.workspace_id AS workspace,
             CASE WHEN $company = 1 AND d.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = $user AND role <> 'removed') THEN pr.company_role END AS company
      FROM (SELECT doc_id FROM doc_members WHERE user_id = $user AND doc_id NOT IN (SELECT doc_id FROM deleted_docs)
            UNION SELECT w.id FROM workspace_members wm JOIN documents w ON w.workspace_id = wm.workspace_id JOIN doc_props o ON o.doc_id = w.id
                  WHERE $company = 1 AND wm.user_id = $user AND wm.role <> 'removed' AND o.company_role IS NOT NULL AND w.id NOT IN (SELECT doc_id FROM deleted_docs)) v
      JOIN documents d INDEXED BY documents_list ON d.id = v.doc_id
      LEFT JOIN doc_members m ON m.doc_id = d.id AND m.user_id = $user
      LEFT JOIN doc_props pr ON pr.doc_id = d.id
      ORDER BY d.created_at, d.id`).all({ user, company: company ? 1 : 0 }).map((r) => ({ ...r }));
  }
  saveDoc(d) {
    const html = this.assets.strip(d.id, d.html);
    this.q(`INSERT INTO documents (id, title, html, meta, next_id, rev, epoch, members, policy, created_at, updated_at, blocks, workspace_id, html_bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, html = excluded.html, meta = excluded.meta, next_id = excluded.next_id,
        rev = excluded.rev, epoch = excluded.epoch, members = excluded.members, policy = excluded.policy, updated_at = excluded.updated_at, blocks = excluded.blocks, workspace_id = excluded.workspace_id, html_bytes = excluded.html_bytes`)
      .run(d.id, d.title, html, j(d.meta), d.nextId, d.rev, d.epoch ?? 0, j(d.members), j(d.policy), d.createdAt, d.updatedAt, Object.keys(d.meta).length, d.workspaceId ?? 'w1', Buffer.byteLength(html));
    this.q('DELETE FROM doc_members WHERE doc_id = ?').run(d.id);
    for (const [user, m] of Object.entries(d.members)) this.q('INSERT INTO doc_members (doc_id, user_id, role, agent) VALUES (?, ?, ?, ?)').run(d.id, user, m.role, m.agent ? 1 : 0);
  }

  // ---------- workspaces ----------
  getWorkspace(id) { const r = this.q('SELECT id, name, join_domain AS joinDomain FROM workspaces WHERE id = ?').get(String(id)); return r ? { ...r } : null; }
  putWorkspace({ id, name, createdBy, at }) { this.q('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(id, name, createdBy, at); }
  updateWorkspace(id, { name, joinDomain }) { this.q('UPDATE workspaces SET name = ?, join_domain = ? WHERE id = ?').run(name, joinDomain, id); }
  countWorkspacesCreatedBy(user) { return Number(this.q('SELECT COUNT(*) AS n FROM workspaces WHERE created_by = ?').get(user).n); }
  putWorkspaceMember(ws, user, role, at) { this.q('INSERT INTO workspace_members (workspace_id, user_id, role, at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role, at = excluded.at').run(ws, user, role, at); }
  workspaceRole(ws, user, { removed = false } = {}) {
    const r = this.q('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, user)?.role ?? null;
    return r === 'removed' && !removed ? null : r;
  }
  /** When a person was removed from a workspace, or null if they are not in the removed state. */
  workspaceRemovedAt(ws, user) {
    const r = this.q('SELECT role, at FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, user);
    return r && r.role === 'removed' ? Number(r.at) : null;
  }
  workspacesOf(user) {
    return this.q("SELECT w.id, w.name, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? AND m.role <> 'removed' ORDER BY m.at, w.id").all(user).map((r) => ({ ...r }));
  }
  workspaceMembers(ws) {
    return this.q("SELECT m.user_id AS id, COALESCE(u.display_name, m.user_id) AS name, m.role FROM workspace_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.role <> 'removed' AND m.user_id <> 'me' ORDER BY name, id").all(ws).map((r) => ({ ...r }));
  }
  workspacesJoinableBy(domain, user) {
    return this.q('SELECT id FROM workspaces WHERE join_domain = ? AND id NOT IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)').all(domain, user).map((r) => r.id);
  }
  putWorkspaceInvite({ workspaceId, email, role, by, at }) {
    this.q('INSERT INTO workspace_invites (workspace_id, email, role, invited_by, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace_id, email) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, at = excluded.at').run(workspaceId, email, role, by, at);
    return this.q('SELECT id FROM workspace_invites WHERE workspace_id = ? AND email = ?').get(workspaceId, email).id;
  }
  workspaceInvites(ws) { return this.q('SELECT id, email, role FROM workspace_invites WHERE workspace_id = ? ORDER BY id').all(ws).map((r) => ({ ...r })); }
  workspaceInvitesFor(email) { return this.q('SELECT id, workspace_id AS workspaceId, role, invited_by AS by FROM workspace_invites WHERE email = ?').all(email).map((r) => ({ ...r })); }
  deleteWorkspaceInvite(id) { this.q('DELETE FROM workspace_invites WHERE id = ?').run(id); }

  // ---------- deleting a document ----------
  isHidden(docId) { return !!this.q('SELECT 1 FROM deleted_docs WHERE doc_id = ?').get(docId); }
  hideDoc(docId, by, at, ownerFp = null) { this.q('INSERT OR IGNORE INTO deleted_docs (doc_id, at, by, owner_fp) VALUES (?, ?, ?, ?)').run(docId, at, by, ownerFp); }
  /** A document deleted earlier by its owner: tie it to the address now that the owner is erasing the account. */
  setOwnerFp(docId, ownerFp) { this.q('UPDATE deleted_docs SET owner_fp = ? WHERE doc_id = ? AND owner_fp IS NULL AND purged_at IS NULL').run(ownerFp, docId); }
  docsHiddenFor(ownerFp) { return this.q('SELECT doc_id AS id FROM deleted_docs WHERE owner_fp = ? AND purged_at IS NULL ORDER BY doc_id').all(ownerFp).map((r) => r.id); }
  /** What a workspace's deleted documents still store, and which they are, oldest deletion first. */
  hiddenUsage(ws) {
    const r = this.q('SELECT COUNT(*) AS docs, COALESCE(SUM(d.html_bytes + d.history_bytes), 0) AS bytes FROM documents d JOIN deleted_docs x ON x.doc_id = d.id WHERE d.workspace_id = ?').get(ws);
    const a = this.q('SELECT COALESCE(SUM(a.bytes), 0) AS bytes FROM documents d JOIN deleted_docs x ON x.doc_id = d.id JOIN doc_assets a ON a.doc_id = d.id WHERE d.workspace_id = ?').get(ws);
    return { docs: Number(r.docs), bytes: Number(r.bytes) + Number(a.bytes) };
  }
  hiddenIn(ws) { return this.q('SELECT d.id FROM documents d JOIN deleted_docs x ON x.doc_id = d.id WHERE d.workspace_id = ? ORDER BY x.at, d.id').all(ws).map((r) => r.id); }
  /** False when the document was not hidden, or its content is already erased. */
  unhideDoc(docId) { return this.q('DELETE FROM deleted_docs WHERE doc_id = ? AND purged_at IS NULL').run(docId).changes > 0; }
  /** Documents hidden and not yet erased, oldest first. */
  hiddenDocs() { return this.q('SELECT doc_id AS id, at, by FROM deleted_docs WHERE purged_at IS NULL ORDER BY at, doc_id').all().map((r) => ({ ...r })); }
  deletionLog() { return this.q('SELECT doc_id AS id, at, by, purged_at AS purgedAt FROM deleted_docs ORDER BY at, doc_id').all().map((r) => ({ ...r })); }
  /**
   * Erase everything a document holds, and what only it uses (its saved texts, embedded files). With secure_delete on,
   * SQLite overwrites the removed bytes; the checkpoint then empties the write-ahead log, which would still hold them.
   * The audit and revision triggers refuse deletes, so they are lifted for this one transaction.
   */
  purgeDoc(docId, by, at, { compact = true } = {}) {
    this.tx(() => {
      const run = (sql, ...a) => this.db.prepare(sql).run(...a);
      this.db.exec('DROP TRIGGER audit_no_delete; DROP TRIGGER revisions_no_delete');
      run('DELETE FROM blobs WHERE hash IN (SELECT html_hash FROM keyframes WHERE doc_id = ?) AND hash NOT IN (SELECT html_hash FROM keyframes WHERE doc_id <> ?)', docId, docId);
      run('DELETE FROM assets WHERE hash IN (SELECT hash FROM doc_assets WHERE doc_id = ?) AND hash NOT IN (SELECT hash FROM doc_assets WHERE doc_id <> ?)', docId, docId);
      run('DELETE FROM varro_item WHERE proposal_id IN (SELECT id FROM proposals WHERE doc_id = ?)', docId);
      for (const t of ['documents WHERE id', 'revisions WHERE doc_id', 'keyframes WHERE doc_id', 'proposals WHERE doc_id', 'comments WHERE doc_id', 'invites WHERE doc_id', 'doc_props WHERE doc_id',
        'notifications WHERE doc_id', 'tombstones WHERE doc_id', 'lineage WHERE doc_id', 'audit WHERE doc_id', 'doc_members WHERE doc_id', 'doc_text WHERE doc_id', 'doc_assets WHERE doc_id',
        'takedowns WHERE doc_id', 'reports WHERE doc_id', 'varro_trace WHERE doc_id']) run(`DELETE FROM ${t} = ?`, docId);
      this.db.exec(`CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
        CREATE TRIGGER revisions_no_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;`);
      this.q('INSERT INTO deleted_docs (doc_id, at, by, purged_at) VALUES (?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET purged_at = excluded.purged_at, owner_fp = NULL').run(docId, at, by, at);
    });
    this._q.clear();
    if (this.file === ':memory:' || !compact) return; // making room in the middle of a request must not rewrite the whole file: the admin commands compact
    // secure_delete only zeroes what is freed from now on: a database used before it was on may hold older copies in free
    // pages, and VACUUM rewrites the file without them. The checkpoint then empties the log, which holds the old pages.
    this.db.exec('VACUUM');
    const c = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (c.busy) throw new Error('the document is erased, but the write-ahead log could not be emptied while another program was reading: run the purge again');
  }
  /** The workspace made for a person is named after them ("<name>'s space"); a chosen name is left alone. */
  renameOwnSpaces(user, name) { this.q("UPDATE workspaces SET name = ? WHERE created_by = ? AND name LIKE '%''s space'").run(`${name}'s space`, user); }
  /** Changes at each commit by another connection (the admin tool, beside a running server); never by this one. */
  dataVersion() { return Number(this.db.prepare('PRAGMA data_version').get().data_version); }
  deleteNotificationsOf(user) { this.q('DELETE FROM notifications WHERE user_id = ?').run(user); }

  // ---------- usage, moderation ----------
  usage(ws) {
    const r = this.q('SELECT COUNT(*) AS docs, COALESCE(SUM(html_bytes + history_bytes), 0) AS bytes FROM documents INDEXED BY documents_usage WHERE workspace_id = ? AND id NOT IN (SELECT doc_id FROM deleted_docs)').get(ws);
    const a = this.q('SELECT COALESCE(SUM(a.bytes), 0) AS bytes FROM documents d INDEXED BY documents_usage JOIN doc_assets a ON a.doc_id = d.id WHERE d.workspace_id = ? AND d.id NOT IN (SELECT doc_id FROM deleted_docs)').get(ws);
    return { docs: Number(r.docs), bytes: Number(r.bytes) + Number(a.bytes) };
  }
  addHistoryBytes(docId, n) { this.q('UPDATE documents SET history_bytes = history_bytes + ? WHERE id = ?').run(n, docId); }
  takedown(docId, reason, at) { this.q('INSERT OR REPLACE INTO takedowns (doc_id, reason, at) VALUES (?, ?, ?)').run(docId, reason, at); }
  restoreTakedown(docId) { return this.q('DELETE FROM takedowns WHERE doc_id = ?').run(docId).changes > 0; }
  isTakenDown(docId) { return !!this.q('SELECT 1 FROM takedowns WHERE doc_id = ?').get(docId); }
  addReport(docId, reason, at) { this.q('INSERT INTO reports (doc_id, reason, at) VALUES (?, ?, ?)').run(docId, reason, at); }
  openReports() { return this.q('SELECT r.id, r.doc_id AS docId, d.title, r.reason, r.at FROM reports r JOIN documents d ON d.id = r.doc_id WHERE r.handled_at IS NULL ORDER BY r.id').all().map((r) => ({ ...r })); }
  closeReports(docId, at) { this.q('UPDATE reports SET handled_at = ? WHERE doc_id = ? AND handled_at IS NULL').run(at, docId); }
  /** The terms a person accepted when they first signed in: {version, at}, or null. */
  termsOf(user) { const v = this.q('SELECT v FROM kv WHERE k = ?').get(`terms.${user}`)?.v; return v ? JSON.parse(v) : null; }
  acceptTerms(user, version, at) { this.q('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').run(`terms.${user}`, JSON.stringify({ version, at })); }
  /** When the person was emailed that terms `version` replaced the one they accepted (admin terms-notice), or null. */
  termsNoticeOf(user, version) { const v = this.q('SELECT v FROM kv WHERE k = ?').get(`terms-notice.${version}.${user}`)?.v; return v ? JSON.parse(v).at : null; }
  recordTermsNotice(user, version, at) { this.q('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').run(`terms-notice.${version}.${user}`, JSON.stringify({ at })); }
  /** What a person holds as owner: documents and the bytes of their text and history (embedded images are counted in workspace usage only). */
  ownedUsage(user) {
    const r = this.q("SELECT COUNT(*) AS docs, COALESCE(SUM(d.html_bytes + d.history_bytes), 0) AS bytes FROM documents d JOIN doc_members m ON m.doc_id = d.id WHERE m.user_id = ? AND m.role = 'owner'").get(user);
    return { docs: Number(r.docs), bytes: Number(r.bytes) };
  }
  suspend(user, at) { this.q('INSERT OR REPLACE INTO suspended (user_id, at) VALUES (?, ?)').run(user, at); }
  unsuspend(user) { return this.q('DELETE FROM suspended WHERE user_id = ?').run(user).changes > 0; }
  isSuspended(user) { return !!this.q('SELECT 1 FROM suspended WHERE user_id = ?').get(user); }
  ping() { return this.q('SELECT 1 AS ok').get().ok === 1; }
  counts() {
    const n = (sql) => Number(this.q(sql).get().n);
    return { documents: n('SELECT COUNT(*) AS n FROM documents'), users: n("SELECT COUNT(*) AS n FROM users WHERE kind = 'human'"), workspaces: n('SELECT COUNT(*) AS n FROM workspaces'), reports: n('SELECT COUNT(*) AS n FROM reports WHERE handled_at IS NULL') };
  }

  // ---------- search text: derived from the documents, rebuilt when a revision is newer than the copy ----------
  staleText(ids, limit = -1) {
    const from = ids ? 'json_each(?) w JOIN documents d INDEXED BY documents_list ON d.id = w.value' : 'documents d INDEXED BY documents_list';
    return this.q(`SELECT d.id FROM ${from} LEFT JOIN doc_text t ON t.doc_id = d.id WHERE t.rev IS NOT d.rev LIMIT ?`).all(...(ids ? [j(ids), limit] : [limit])).map((r) => r.id);
  }
  putText(docId, { rev, title, text, folded }) { this.q('INSERT OR REPLACE INTO doc_text (doc_id, rev, title, text, folded) VALUES (?, ?, ?, ?, ?)').run(docId, rev, title, text, folded); }
  /** Among `ids`, those where every word is in the title or the text, or is listed for that document in `also` (collection names). */
  matchText(ids, words, also) {
    return this.q(`
      SELECT t.doc_id AS id, t.title AS title, t.text AS text,
             (SELECT MIN(instr(t.folded, w.value)) FROM json_each($words) w WHERE instr(t.folded, w.value) > 0) AS at
      FROM json_each($ids) c JOIN doc_text t ON t.doc_id = c.value
      WHERE NOT EXISTS (SELECT 1 FROM json_each($words) w WHERE instr(t.folded, w.value) = 0 AND instr(t.title, w.value) = 0
                        AND NOT EXISTS (SELECT 1 FROM json_each($also) a WHERE a.key = t.doc_id AND instr(a.value, w.value) > 0))`)
      .all({ ids: j(ids), words: j(words), also: j(also) }).map((r) => ({ ...r }));
  }

  // ---------- revisions and keyframes ----------
  addRevision(r) {
    const ops = this._pack(r.docId, r.ops); const changes = this._pack(r.docId, r.changes); // large values compressed
    this.q('INSERT INTO revisions (doc_id, rev, at, author, source, proposal_id, ops, changes, html_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.docId, r.rev, r.at, r.author, r.source, r.proposalId ?? null, ops, changes, r.htmlHash);
    return Buffer.byteLength(ops) + Buffer.byteLength(changes); // bytes actually stored
  }
  _rev(r) {
    return r && {
      docId: r.doc_id, rev: r.rev, at: r.at, author: r.author, source: r.source, proposalId: r.proposal_id,
      ops: this._unpack(r.ops), changes: this._unpack(r.changes), htmlHash: r.html_hash,
    };
  }
  getRevision(docId, rev) { return this._rev(this.q('SELECT * FROM revisions WHERE doc_id = ? AND rev = ?').get(docId, rev)) ?? null; }
  listRevisions(docId) {
    return this.q('SELECT rev, at, author, source, proposal_id, html_hash, changes, (SELECT 1 FROM keyframes k WHERE k.doc_id = r.doc_id AND k.rev = r.rev) AS kf FROM revisions r WHERE doc_id = ? ORDER BY rev').all(docId)
      .map((r) => ({ rev: r.rev, at: r.at, author: r.author, source: r.source, proposalId: r.proposal_id, htmlHash: r.html_hash, changes: JSON.parse(typeof r.changes === 'string' ? r.changes : zlib.gunzipSync(r.changes).toString('utf8')).length, keyframe: !!r.kf }));
  }
  putKeyframe({ docId, rev, html, meta, nextId, epoch = 0 }) {
    const hash = sha256(html);
    this.q('INSERT OR IGNORE INTO blobs (hash, data, raw_size) VALUES (?, ?, ?)').run(hash, zlib.gzipSync(Buffer.from(this.assets.strip(docId, html), 'utf8')), Buffer.byteLength(html));
    this.q('INSERT OR REPLACE INTO keyframes (doc_id, rev, html_hash, meta, next_id, epoch) VALUES (?, ?, ?, ?, ?, ?)').run(docId, rev, hash, j(meta), nextId, epoch);
  }
  keyframeAtOrBefore(docId, rev) {
    const k = this.q('SELECT * FROM keyframes WHERE doc_id = ? AND rev <= ? ORDER BY rev DESC LIMIT 1').get(docId, rev);
    if (!k) return null;
    const b = this.q('SELECT data FROM blobs WHERE hash = ?').get(k.html_hash);
    return { rev: k.rev, html: this.assets.restore(zlib.gunzipSync(Buffer.from(b.data)).toString('utf8')), meta: p(k.meta), nextId: k.next_id, epoch: k.epoch, htmlHash: k.html_hash };
  }
  keyframeRevs(docId) { return this.q('SELECT rev FROM keyframes WHERE doc_id = ? ORDER BY rev').all(docId).map((r) => r.rev); }

  // ---------- proposals ----------
  loadProposal(id) { const r = this.q('SELECT data FROM proposals WHERE id = ?').get(String(id)); return r ? p(this.assets.restore(r.data)) : null; }
  proposalIds(docId, status = null) {
    return (status
      ? this.q('SELECT id FROM proposals WHERE doc_id = ? AND status = ? ORDER BY rowid').all(docId, status)
      : this.q('SELECT id FROM proposals WHERE doc_id = ? ORDER BY rowid').all(docId)).map((r) => r.id);
  }
  saveProposal(pr, at = Date.now()) {
    this.q(`INSERT INTO proposals (id, doc_id, status, thread_id, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, thread_id = excluded.thread_id, data = excluded.data, updated_at = excluded.updated_at`)
      .run(pr.id, pr.docId, pr.status, pr.threadId ?? null, this.assets.strip(pr.docId, j(pr)), at);
  }

  // ---------- comments ----------
  saveComment(c) {
    this.q(`INSERT INTO comments (id, doc_id, thread_id, block_id, author, status, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`)
      .run(c.id, c.docId, c.threadId, c.anchor?.blockId ?? null, c.author, c.status, c.createdAt, j(c));
  }
  getComment(id) { const r = this.q('SELECT data FROM comments WHERE id = ?').get(id); return r ? p(r.data) : null; }
  /** Thread roots where Varro waits for an answer. */
  awaitingThreads() { return this.q("SELECT data FROM comments WHERE json_extract(data, '$.awaiting') IS NOT NULL").all().map((r) => p(r.data)); }
  /** Thread roots of a page that Varro holds a mark on: a question it waits on (`awaiting`) or a request waiting for the next start (`varroWaiting`). */
  varroMarks(docId) { return this.q("SELECT data FROM comments WHERE doc_id = ? AND (json_extract(data, '$.awaiting') IS NOT NULL OR json_extract(data, '$.varroWaiting') IS NOT NULL) ORDER BY created_at, rowid").all(docId).map((r) => p(r.data)); }
  /** Every thread root with a request waiting for a start, on any page (the hourly lapse reads these). */
  waitingThreads() { return this.q("SELECT data FROM comments WHERE json_extract(data, '$.varroWaiting') IS NOT NULL").all().map((r) => p(r.data)); }
  listComments(docId) { return this.q('SELECT data FROM comments WHERE doc_id = ? ORDER BY created_at, rowid').all(docId).map((r) => p(r.data)); }

  // ---------- identity: tombstones and lineage ----------
  addTombstone(docId, blockId, rev, rootId) { this.q('INSERT OR REPLACE INTO tombstones (doc_id, block_id, deleted_rev, root_id) VALUES (?, ?, ?, ?)').run(docId, blockId, rev, rootId); }
  getTombstone(docId, blockId) { const r = this.q('SELECT * FROM tombstones WHERE doc_id = ? AND block_id = ? ORDER BY deleted_rev DESC LIMIT 1').get(docId, blockId); return r ? { blockId, deletedRev: r.deleted_rev, rootId: r.root_id } : null; }
  listTombstones(docId) { return this.q('SELECT block_id, deleted_rev, root_id FROM tombstones WHERE doc_id = ? ORDER BY deleted_rev, block_id').all(docId).map((r) => ({ blockId: r.block_id, deletedRev: r.deleted_rev, rootId: r.root_id })); }
  addLineage(docId, rev, from, to, relation) { this.q('INSERT INTO lineage (doc_id, rev, from_id, to_id, relation) VALUES (?, ?, ?, ?, ?)').run(docId, rev, from, to, relation); }
  lineageFrom(docId, from) { return this.q('SELECT rev, to_id, relation FROM lineage WHERE doc_id = ? AND from_id = ? ORDER BY id').all(docId, from).map((r) => ({ rev: r.rev, to: r.to_id, relation: r.relation })); }

  // ---------- audit (append-only, hash-chained per document) ----------
  appendAudit(docId, { at, actor, type, data = {} }) {
    const last = this.q('SELECT seq, hash FROM audit WHERE doc_id = ? ORDER BY seq DESC LIMIT 1').get(docId);
    const seq = (last?.seq ?? 0) + 1;
    const prev = last?.hash ?? AUDIT_GENESIS;
    const text = j(data);
    const hash = auditHash(prev, docId, seq, at, actor, type, text);
    this.q('INSERT INTO audit (doc_id, seq, at, actor, type, data, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(docId, seq, at, actor, type, text, prev, hash);
    return { seq, hash };
  }
  listAudit(docId, { after = 0, limit = 200, type = null } = {}) {
    const rows = type
      ? this.q('SELECT * FROM audit WHERE doc_id = ? AND seq > ? AND type = ? ORDER BY seq LIMIT ?').all(docId, after, type, limit)
      : this.q('SELECT * FROM audit WHERE doc_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(docId, after, limit);
    return rows.map((r) => ({ seq: r.seq, at: r.at, actor: r.actor, type: r.type, data: p(r.data), hash: r.hash }));
  }
  auditActors(docId) { return this.q('SELECT DISTINCT actor FROM audit WHERE doc_id = ?').all(docId).map((r) => r.actor); }
  auditRows(docId) { return this.q('SELECT * FROM audit WHERE doc_id = ? ORDER BY seq').all(docId); }

  // ---------- accounting ----------
  sizes(docId = null) {
    const w = docId ? ' WHERE doc_id = ?' : '';
    const a = docId ? [docId] : [];
    const one = (sql) => Number(this.q(sql).get(...a)?.n ?? 0);
    return {
      revisions: one(`SELECT COUNT(*) AS n FROM revisions${w}`),
      opsBytes: one(`SELECT COALESCE(SUM(LENGTH(ops) + LENGTH(changes)), 0) AS n FROM revisions${w}`),
      keyframes: one(`SELECT COUNT(*) AS n FROM keyframes${w}`),
      assetBytes: one(docId ? 'SELECT COALESCE(SUM(bytes), 0) AS n FROM doc_assets WHERE doc_id = ?' : 'SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM assets'),
      blobBytes: docId
        ? Number(this.q('SELECT COALESCE(SUM(LENGTH(b.data)), 0) AS n FROM blobs b WHERE b.hash IN (SELECT html_hash FROM keyframes WHERE doc_id = ?)').get(docId).n)
        : one('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM blobs'),
    };
  }
}

/** Read the old single-file JSON state (kept only so existing data can be migrated). */
export function readLegacyState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
