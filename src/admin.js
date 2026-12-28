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
import { hashPassword } from './passwords.js';
import { createMailer } from './mail.js';
import { eraseAccount } from './erase.js';

const FILES = ['herculaneum.db', 'auth.db'];
const usage = `admin add-user <email> [name]      create an account with a generated password (needs HERC_PASSWORD=1)
admin reset-password <email>        new password, and sign them out everywhere
admin users                         every account: sign-up date, confirmed or not, password set or not, suspended or not, terms accepted, documents and bytes held
admin deny <email>                  refuse a new account: erase it and hide its documents (erase-user does the same)
admin erase-user <email> [--purge]  delete the account, hide the documents only they own (--purge erases them) and replace their name in the history
admin restore-doc <doc>             bring back a deleted document (not its old link)
admin purge <doc> --yes             erase a document's content for good, deleted or not (legal requests); it cannot be undone
admin deleted                       the documents deleted so far: id, date, who, and whether they are erased
admin reports                       pages reported by anyone (also mailed to the operator when mail is set)
admin takedown <doc> <reason>       kill a document's link, refuse new ones and email its owners the reason | admin allow-link <doc>
admin suspend <email>               sign them out, refuse them, kill the links of their documents | admin unsuspend <email>
admin backup <folder>               a consistent copy, safe while the server runs
admin restore <backup> --yes        replace the data with a backup; stop the server first
admin check                         replay every document against its history
admin argon2-time                   time one password hash with this server's HERC_ARGON2_* settings (aim near 100 ms on the server itself)`;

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
  engine.seeDeleted = true; // a hidden document must still verify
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

export async function run(argv, { env = process.env, out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2)), mailer = null } = {}) {
  const [cmd, a, ...rest] = argv;
  const dataDir = path.resolve(env.HERC_DATA ?? '.herculaneum');
  const need = (v, what) => { if (!v) throw new Error(`${cmd} needs ${what}`); return v; };
  if (cmd === 'backup') return out(`backup written to ${backup(dataDir, path.resolve(need(a, 'a folder')))}`);
  if (cmd === 'argon2-time') {
    const { argon2 } = authConfig(env);
    const runs = [];
    for (let i = 0; i < 5; i++) { const t = performance.now(); await hashPassword('a password to time', argon2); runs.push(Math.round(performance.now() - t)); }
    return out({ memoryKiB: argon2.memory, passes: argon2.passes, msPerHash: runs, medianMs: runs.toSorted((x, y) => x - y)[2] });
  }
  if (cmd === 'check') { const r = check(dataDir); out(r); if (r.bad.length) process.exitCode = 2; return; }
  if (cmd === 'restore') {
    need(a, 'a backup folder');
    if (!rest.includes('--yes')) throw new Error('restore replaces the current data: stop the server, then add --yes');
    const port = Number(env.PORT ?? 4180);
    if (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)) throw new Error(`a server is answering on port ${port}: stop it first`);
    const r = restore(dataDir, path.resolve(a)); out(r); if (r.bad.length) process.exitCode = 2; return;
  }
  if (!['add-user', 'reset-password', 'erase-user', 'deny', 'users', 'restore-doc', 'purge', 'deleted', 'reports', 'takedown', 'allow-link', 'suspend', 'unsuspend'].includes(cmd)) return out(usage);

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
        email: u.email, signedUp: day(u.createdAt), confirmed: u.confirmed, password: u.password, suspended: store.isSuspended(u.id),
        terms: store.termsOf(u.id) ? { version: store.termsOf(u.id).version, on: day(store.termsOf(u.id).at) } : null, ...store.ownedUsage(u.id),
      })));
    }
    if (cmd === 'takedown') {
      docExists(a);
      store.tx(() => { store.takedown(a, rest.join(' ') || 'taken down', Date.now()); store.closeReports(a, Date.now()); store.appendAudit(a, { at: Date.now(), actor: 'system:admin', type: 'doc.takedown', data: {} }); });
      // The owners are told why and how to contest; a mail that cannot be sent is reported, never undoes the takedown.
      const reason = rest.join(' ') || 'taken down';
      const send = config.smtp ? (mailer ?? createMailer(config.smtp.url, config.smtp.from, config.smtp.replyTo)) : null;
      const doc = store.loadDoc(a);
      const owners = (await Promise.all(Object.entries(doc.members).filter(([, m]) => m.role === 'owner').map(([id]) => auth.findById(id)))).filter(Boolean);
      const contact = env.HERC_CONTACT?.trim() || config.smtp?.replyTo || config.smtp?.from;
      let told = 0, failed = 0;
      for (const o of owners) {
        if (!send) break;
        try {
          await send({ to: o.email, replyTo: /^[^@\s]+@[^@\s]+$/.test(contact) ? contact : undefined, subject: `Your Herculaneum document "${doc.title}" was taken down`, text: `The operator of Herculaneum took down your document "${doc.title}" (${a}). Its public link no longer works and no new link can be made. You can still open it when signed in.\n\nReason: ${reason}\n\nIf you think this is a mistake, you can contest it: write to ${contact}, naming the document and giving your reasons. The operator will answer, and restores the link if the decision was wrong. See the terms of use, section Reports and moderation.` });
          told++;
        } catch (e) { failed++; console.error(`takedown mail to ${o.email}: ${e.message}`); }
      }
      return out(`the link to ${a} is dead and no new one can be made; ${send ? `${told} of ${owners.length} owners emailed${failed ? `, ${failed} failed` : ''}` : 'no mail server is set, so the owners were not emailed'}`);
    }
    if (cmd === 'deleted') return out(store.deletionLog());
    if (cmd === 'restore-doc') {
      docExists(a);
      const ok = store.tx(() => { const r = store.unhideDoc(a); if (r) store.appendAudit(a, { at: Date.now(), actor: 'system:admin', type: 'doc.restore-deleted', data: {} }); return r; });
      return out(ok ? `${a} is back, without its old link` : `${a} is not deleted`);
    }
    if (cmd === 'purge') {
      if (!rest.includes('--yes')) throw new Error('purge erases the document for good, including from its history: add --yes');
      if (!store.loadDoc(need(a, 'a document id')) && !store.isHidden(a)) throw new Error(`no document ${a}`);
      if (!store.loadDoc(a)) throw new Error(`${a} is already erased`);
      store.purgeDoc(a, 'system:admin', Date.now());
      return out(`${a} is erased. Older backups still hold it: delete them too if the request covers them.`);
    }
    if (cmd === 'allow-link') return out(store.restoreTakedown(docExists(a)) ? `${a} may have a link again` : `${a} was not taken down`);
    if (cmd === 'erase-user' && !(await auth.findByEmail(need(a, 'an email address')))) { // the account is gone; its hidden documents may not be
      const ids = store.docsHiddenFor(auth.fingerprint(a));
      if (!ids.length) throw new Error(`no account for ${a}, and no deleted documents of theirs`);
      if (!rest.includes('--purge')) return out(`${a} has no account. Deleted documents of theirs: ${ids.join(', ')}. Add --purge to erase them for good.`);
      const engine = new Engine({ store, reindexOnLoad: false });
      for (const id of ids) engine.purgeDoc(id, 'system:erase-user');
      return out(`${a} has no account. Erased for good: ${ids.join(', ')}.`);
    }
    const u = await account(a);
    if (cmd === 'suspend') {
      const owned = store.docIdsOf(u.id).filter((id) => store.loadDoc(id).members[u.id].role === 'owner');
      store.tx(() => { store.suspend(u.id, Date.now()); for (const id of owned) store.takedown(id, 'owner suspended', Date.now()); });
      await auth.signOutEverywhere(u.id);
      return out(`${u.email} is suspended; ${owned.length} of their documents can no longer have a link`);
    }
    if (cmd === 'unsuspend') return out(store.unsuspend(u.id) ? `${u.email} can sign in again (links stay off: admin allow-link <doc>)` : `${u.email} was not suspended`);
    if (cmd === 'erase-user' || cmd === 'deny') {
      const engine = new Engine({ store, reindexOnLoad: false });
      const r = await eraseAccount({ engine, store, auth, user: u.id, email: u.email, purge: [a, ...rest].includes('--purge') });
      return out(`${u.email} is erased. Hidden: ${r.hidden.join(', ') || 'none'}${r.hidden.length ? (r.purged.length ? ' (erased for good)' : ' (admin purge <doc> erases them)') : ''}. Left, still owned by someone else: ${r.left.join(', ') || 'none'}.${r.earlier.length ? ` Deleted earlier under this address: ${r.earlier.join(', ')}${r.purged.length ? ' (erased for good)' : ' (add --purge to erase them)'}.` : ''}`);
    }
  } finally { auth.close(); store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  run(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
