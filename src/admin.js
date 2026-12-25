#!/usr/bin/env node
// For whoever runs the server, on the server itself: accounts, moderation, backups.
// It works directly on the data folder (HERC_DATA), with the same settings as the server.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore } from './store.js';
import { Engine } from './engine.js';
import { createAuth, authConfig } from './auth.js';
import { cleanEmail } from './emails.js';

const FILES = ['herculaneum.db', 'auth.db'];
const usage = `admin add-user <email> [name]      create an account with a generated password (needs HERC_PASSWORD=1)
admin reset-password <email>        new password, and sign them out everywhere
admin users                         every account: sign-up date, confirmed or not, suspended or not, terms accepted, documents and bytes held
admin deny <email>                  refuse a new account: erase it, kill the links of its documents (erase-user does the same)
admin erase-user <email>            delete the account and replace their name in the history
admin reports                       pages reported through their read-only link
admin takedown <doc> <reason>       kill a document's link and refuse new ones | admin allow-link <doc>
admin suspend <email>               sign them out, refuse them, kill the links of their documents | admin unsuspend <email>
admin backup <folder>               a consistent copy, safe while the server runs
admin restore <backup> --yes        replace the data with a backup; stop the server first
admin check                         replay every document against its history`;

export function backup(dataDir, into) {
  const dir = path.join(into, new Date().toISOString().replace(/[:.]/g, '-'));
  if (!fs.existsSync(path.join(dataDir, FILES[0]))) throw new Error(`no database in ${dataDir}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of FILES) {
    const from = path.join(dataDir, f);
    if (!fs.existsSync(from)) continue;
    const db = new DatabaseSync(from);
    try { db.prepare('VACUUM INTO ?').run(path.join(dir, f)); } finally { db.close(); }
    fs.chmodSync(path.join(dir, f), 0o600);
  }
  const secret = path.join(dataDir, 'auth.secret');
  if (fs.existsSync(secret)) { fs.copyFileSync(secret, path.join(dir, 'auth.secret')); fs.chmodSync(path.join(dir, 'auth.secret'), 0o600); }
  return dir;
}

/** Every document must replay to what is stored. Returns the ones that do not. */
export function check(dataDir) {
  const engine = new Engine({ store: new SqliteStore(path.join(dataDir, FILES[0])), reindexOnLoad: false });
  const bad = []; let n = 0;
  for (const id of engine.store.docIds()) { n++; const r = engine.verify(id); if (!r.ok) bad.push({ id, problems: r.problems }); engine.trim(); }
  engine.store.close();
  return { documents: n, bad };
}

/** The current files are moved aside, never deleted. */
export function restore(dataDir, from) {
  if (!fs.existsSync(path.join(from, FILES[0]))) throw new Error(`${from} is not a backup (no ${FILES[0]})`);
  for (const f of FILES.filter((x) => fs.existsSync(path.join(from, x)))) {
    const db = new DatabaseSync(path.join(from, f), { readOnly: true });
    try { if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error(`${f} in this backup is damaged`); } finally { db.close(); }
  }
  const aside = path.join(dataDir, `replaced-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const f of [...FILES.flatMap((x) => [x, `${x}-wal`, `${x}-shm`]), 'auth.secret']) if (fs.existsSync(path.join(dataDir, f))) fs.renameSync(path.join(dataDir, f), path.join(aside, f));
  for (const f of [...FILES, 'auth.secret']) if (fs.existsSync(path.join(from, f))) { fs.copyFileSync(path.join(from, f), path.join(dataDir, f)); fs.chmodSync(path.join(dataDir, f), 0o600); }
  return { restored: from, previous: aside, ...check(dataDir) };
}

export async function run(argv, { env = process.env, out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2)) } = {}) {
  const [cmd, a, ...rest] = argv;
  const dataDir = path.resolve(env.HERC_DATA ?? '.herculaneum');
  const need = (v, what) => { if (!v) throw new Error(`${cmd} needs ${what}`); return v; };
  if (cmd === 'backup') return out(`backup written to ${backup(dataDir, path.resolve(need(a, 'a folder')))}`);
  if (cmd === 'check') { const r = check(dataDir); out(r); if (r.bad.length) process.exitCode = 2; return; }
  if (cmd === 'restore') {
    need(a, 'a backup folder');
    if (!rest.includes('--yes')) throw new Error('restore replaces the current data: stop the server, then add --yes');
    const port = Number(env.PORT ?? 4180);
    if (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)) throw new Error(`a server is answering on port ${port}: stop it first`);
    const r = restore(dataDir, path.resolve(a)); out(r); if (r.bad.length) process.exitCode = 2; return;
  }
  if (!['add-user', 'reset-password', 'erase-user', 'deny', 'users', 'reports', 'takedown', 'allow-link', 'suspend', 'unsuspend'].includes(cmd)) return out(usage);

  const store = new SqliteStore(env.HERC_DB ?? path.join(dataDir, FILES[0]));
  const config = authConfig(env);
  const auth = await createAuth({ config, dataDir, baseUrl: `http://127.0.0.1:${Number(env.PORT ?? 4180)}` });
  const account = async (email) => { const u = await auth.findByEmail(need(email, 'an email address')); if (!u) throw new Error(`no account for ${email}`); return u; };
  const docExists = (id) => { if (!store.loadDoc(need(id, 'a document id'))) throw new Error(`no document ${id}`); return id; };
  try {
    if (cmd === 'add-user') {
      if (!config.password) throw new Error('passwords are not enabled: set HERC_PASSWORD=1 (with another sign-in method, people just sign in)');
      const u = await auth.adminAddUser(need(a, 'an email address'), rest.join(' '));
      if (!auth.allowed(u.email)) out(`warning: ${u.email} is outside ALLOWED_DOMAINS and will be refused`);
      return out({ email: u.email, password: u.password, note: 'shown once: pass it on privately; they can change it under Account' });
    }
    if (cmd === 'reset-password') {
      if (!config.password) throw new Error('passwords are not enabled: set HERC_PASSWORD=1');
      return out(await auth.adminResetPassword(need(a, 'an email address')));
    }
    if (cmd === 'reports') return out(store.openReports());
    if (cmd === 'users') {
      const day = (at) => new Date(at).toISOString().slice(0, 10);
      return out(auth.listUsers().map((u) => ({
        email: u.email, signedUp: day(u.createdAt), confirmed: u.confirmed, suspended: store.isSuspended(u.id),
        terms: store.termsOf(u.id) ? { version: store.termsOf(u.id).version, on: day(store.termsOf(u.id).at) } : null, ...store.ownedUsage(u.id),
      })));
    }
    if (cmd === 'takedown') {
      docExists(a);
      store.tx(() => { store.takedown(a, rest.join(' ') || 'taken down', Date.now()); store.closeReports(a, Date.now()); store.appendAudit(a, { at: Date.now(), actor: 'system:admin', type: 'doc.takedown', data: {} }); });
      return out(`the link to ${a} is dead and no new one can be made`);
    }
    if (cmd === 'allow-link') return out(store.restoreTakedown(docExists(a)) ? `${a} may have a link again` : `${a} was not taken down`);
    const u = await account(a);
    if (cmd === 'suspend') {
      const owned = store.docIdsOf(u.id).filter((id) => store.loadDoc(id).members[u.id].role === 'owner');
      store.tx(() => { store.suspend(u.id, Date.now()); for (const id of owned) store.takedown(id, 'owner suspended', Date.now()); });
      await auth.signOutEverywhere(u.id);
      return out(`${u.email} is suspended; ${owned.length} of their documents can no longer have a link`);
    }
    if (cmd === 'unsuspend') return out(store.unsuspend(u.id) ? `${u.email} can sign in again (links stay off: admin allow-link <doc>)` : `${u.email} was not suspended`);
    if (cmd === 'erase-user' || cmd === 'deny') {
      // The links of documents they alone own stop with them: nobody is left to answer for what those pages show. A co-owner keeps theirs.
      const owned = store.docIdsOf(u.id).filter((id) => { const m = store.loadDoc(id).members; return m[u.id].role === 'owner' && !Object.entries(m).some(([o, x]) => o !== u.id && x.role === 'owner'); });
      store.tx(() => { for (const id of owned) store.takedown(id, 'owner erased', Date.now()); });
      await auth.deleteAccount(u.id);
      store.tx(() => {
        for (const w of store.workspacesOf(u.id)) store.putWorkspaceMember(w.id, u.id, 'removed', Date.now());
        for (const i of store.workspaceInvitesFor(cleanEmail(u.email))) store.deleteWorkspaceInvite(i.id);
        for (const i of store.invitesFor(cleanEmail(u.email))) store.deleteInvite(i.id);
        store.eraseUser(u.id);
      });
      return out(`${u.email} is erased. Documents they alone owned stay, without anyone to manage them, and their links are dead; documents with another owner are unchanged.`);
    }
  } finally { auth.close(); store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  run(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
