#!/usr/bin/env node
// For whoever runs the server, on the server itself: accounts, moderation, backups.
// It works directly on the data folder (HERC_DATA), with the same settings as the server.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore } from './store.js';
import { Engine } from './engine.js';
import { createAuth, authConfig } from './auth.js';
import { hashPassword } from './passwords.js';
import { createMailer } from './mail.js';
import { eraseAccount } from './erase.js';
import { TERMS_VERSION } from './settings.js';
import { harnessFromEnv } from './varro/index.js';
import { VarroService } from './varro/service.js';
import { Ledger, nextUtcMonth, utcMonthStart } from './varro/ledger.js';

const FILES = ['herculaneum.db', 'auth.db'];
const LEGAL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'legal');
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
admin terms-notice [--send]         email each account that accepted an earlier version of the terms, once: what changed (legal/changes/<version>.txt) and the link; without --send it only shows who and the mail
admin varro-usage [--month YYYY-MM] what Varro cost this month (UTC), in euros: the server's total, then per page, person and workspace, from the ledger
admin varro-cap <workspace> <euros> set a workspace's monthly Varro allowance (never above the server's, HERC_VARRO_SERVER_CAP_EUR) | admin varro-resume lifts the pause a Mistral 402 caused
admin varro on|off <workspace>      turn Varro on or off for every page of a workspace (off by default; turning it on lets anyone who can comment send that page's text to Mistral)
admin varro start <doc>             run one Varro job over the requests waiting on a page (what the Start Varro button does; needs MISTRAL_API_KEY in this shell, and stop a running server's job first)
admin varro page-off|page-on <doc>  keep one page away from Varro whatever its workspace says (the owner's own setting, set here until the browser has it)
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
  if (cmd === 'varro') {
    const store = new SqliteStore(env.HERC_DB ?? path.join(dataDir, FILES[0]));
    try {
      const target = rest[0];
      if (a === 'on' || a === 'off') {
        if (!target || !store.getWorkspace(target)) throw new Error('varro on|off needs a workspace id that exists');
        store.tx(() => {
          store.setVarroWorkspace(target, { enabled: a === 'on' });
          store.appendAudit(`ws:${target}`, { at: Date.now(), actor: 'system:admin', type: `varro.${a}`, data: {} });
        });
        return out(a === 'on' ? `Varro is on for workspace ${target}: anyone who can comment on a page of it can send that page's text to Mistral by tagging @varro (a page whose owner kept it out stays out)` : `Varro is off for workspace ${target}`);
      }
      if (a === 'page-off' || a === 'page-on') {
        if (!target || !store.loadDoc(target)) throw new Error('varro page-off|page-on needs a document id that exists');
        new Engine({ store, reindexOnLoad: false }).setPolicy(target, { varroOff: a === 'page-off' }, 'system:admin');
        return out(a === 'page-off' ? `${target} is kept away from Varro` : `${target} follows its workspace's Varro setting again`);
      }
      if (a === 'start') {
        if (!target || !store.loadDoc(target)) throw new Error('varro start needs a document id that exists');
        // The same press as the browser's Start Varro, made from here until that control is the only way: it reads the saved waiting list and runs one job.
        const harness = harnessFromEnv({ store, env });
        if (!harness) throw new Error('varro start needs MISTRAL_API_KEY and HERC_VARRO not set to off in this environment');
        const engine = new Engine({ store, reindexOnLoad: false });
        const service = new VarroService({ engine, harness }).attach();
        const r = service.start(target, 'system:admin');
        if (!r.ok) throw new Error(r.message ?? `nothing started (${r.reason})`);
        await engine.settle();
        return out(`Varro answered ${r.started} waiting request${r.started === 1 ? '' : 's'} on ${target}`);
      }
      throw new Error('varro needs on, off, page-off, page-on or start, then a workspace or document id');
    } finally { store.close(); }
  }
  if (cmd === 'varro-usage' || cmd === 'varro-cap' || cmd === 'varro-resume') {
    const store = new SqliteStore(env.HERC_DB ?? path.join(dataDir, FILES[0]));
    try {
      if (cmd === 'varro-resume') { store.setSetting('varro.paused_until', '0'); return out('Varro is no longer paused'); }
      if (cmd === 'varro-cap') {
        const eur = Number(rest[0]);
        if (!a || !store.getWorkspace(a)) throw new Error(`varro-cap needs a workspace id that exists`);
        if (!Number.isFinite(eur) || eur < 0) throw new Error('varro-cap needs an amount in euros, such as 10');
        store.setVarroWorkspace(a, { caps: { cap_eur: eur } });
        return out(`workspace ${a}: Varro may spend up to ${eur} euros a month (never more than the server's cap)`);
      }
      const at = Date.now();
      const args = [a, ...rest];
      const at_ = args.indexOf('--month');
      let from = utcMonthStart(at);
      if (at_ >= 0) {
        const month = args[at_ + 1];
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) throw new Error('--month needs a month such as 2027-01');
        from = Date.parse(`${month}-01T00:00:00Z`);
      }
      const r = new Ledger(store).report(from, nextUtcMonth(from));
      const eur = (m) => Math.round(m) / 1_000_000;
      const rows = (xs) => xs.map(({ cost_micro, ...x }) => ({ ...x, euros: eur(cost_micro) }));
      return out({ month: new Date(from).toISOString().slice(0, 7), total: { calls: r.total.calls, refused: r.total.refused, euros: eur(r.total.cost_micro) }, pages: rows(r.pages), people: rows(r.people), workspaces: rows(r.workspaces) });
    } finally { store.close(); }
  }
  if (!['add-user', 'reset-password', 'erase-user', 'deny', 'users', 'restore-doc', 'purge', 'deleted', 'reports', 'takedown', 'allow-link', 'suspend', 'unsuspend', 'terms-notice'].includes(cmd)) return out(usage);

  const store = new SqliteStore(env.HERC_DB ?? path.join(dataDir, FILES[0]));
  const config = authConfig(env);
  const sender = () => (config.smtp ? (mailer ?? createMailer(config.smtp.url, config.smtp.from, config.smtp.replyTo)) : null);
  // Mails to people name this address for questions and take it as their Reply-To when it is one; the sending address is the last resort.
  const contact = env.HERC_CONTACT?.trim() || config.smtp?.replyTo || config.smtp?.from;
  const contactReplyTo = /^[^@\s]+@[^@\s]+$/.test(contact ?? '') ? contact : undefined;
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
      const send = sender();
      const doc = store.loadDoc(a);
      const owners = (await Promise.all(Object.entries(doc.members).filter(([, m]) => m.role === 'owner').map(([id]) => auth.findById(id)))).filter(Boolean);
      let told = 0, failed = 0;
      for (const o of owners) {
        if (!send) break;
        try {
          await send({ to: o.email, replyTo: contactReplyTo, subject: `Your Herculaneum document "${doc.title}" was taken down`, text: `The operator of Herculaneum took down your document "${doc.title}" (${a}). Its public link no longer works and no new link can be made. You can still open it when signed in.\n\nReason: ${reason}\n\nIf you think this is a mistake, you can contest it: write to ${contact}, naming the document and giving your reasons. The operator will answer, and restores the link if the decision was wrong. See the terms of use, section Reports and moderation.` });
          told++;
        } catch (e) { failed++; console.error(`takedown mail to ${o.email}: ${e.message}`); }
      }
      return out(`the link to ${a} is dead and no new one can be made; ${send ? `${told} of ${owners.length} owners emailed${failed ? `, ${failed} failed` : ''}` : 'no mail server is set, so the owners were not emailed'}`);
    }
    if (cmd === 'terms-notice') {
      // The terms say a new version is announced by email; each account is emailed once per version, so a run after a failure reaches only those left.
      if (!env.HERC_OPERATOR?.trim()) throw new Error('this server publishes no terms (HERC_OPERATOR is not set), so there is no version to announce');
      if (!config.publicUrl) throw new Error('terms-notice needs HERC_PUBLIC_URL: the mail links to the terms');
      const changesFile = path.join(LEGAL_DIR, 'changes', `${TERMS_VERSION}.txt`);
      if (!fs.existsSync(changesFile)) throw new Error(`write what terms version ${TERMS_VERSION} changed in legal/changes/${TERMS_VERSION}.txt first: the mail says it`);
      const subject = `Herculaneum's terms of use have a new version, ${TERMS_VERSION}`;
      const text = `The terms of use of Herculaneum have a new version, ${TERMS_VERSION}. You receive this mail because you accepted an earlier version when you first signed in.\n\nWhat changed\n\n${fs.readFileSync(changesFile, 'utf8').trim()}\n\nThe terms: ${config.publicUrl}/terms\nThe privacy page: ${config.publicUrl}/privacy\n\nAs the terms say, using Herculaneum after this notice means you accept the new version. If you do not accept it, you can stop using it and delete your account under Account${contact ? `, or write to ${contact}` : ''}.`;
      const people = auth.listUsers().map((u) => ({ ...u, terms: store.termsOf(u.id) }));
      // Versions are dates (YYYY-MM-DD), so earlier sorts first.
      const earlier = people.filter((u) => u.terms && u.terms.version < TERMS_VERSION);
      const due = earlier.filter((u) => !store.termsNoticeOf(u.id, TERMS_VERSION));
      const counts = `${due.length} to email (they accepted an earlier version), ${earlier.length - due.length} already emailed about this version, ${people.filter((u) => u.terms?.version === TERMS_VERSION).length} accepted this version, ${people.filter((u) => !u.terms).length} accepted no version yet (they accept this one at their next sign-in)`;
      if (![a, ...rest].includes('--send')) return out(`Terms version ${TERMS_VERSION}: ${counts}.\nNothing was sent; add --send to send.\n\nTo: ${due.map((u) => u.email).join(', ') || 'nobody'}\nSubject: ${subject}\n\n${text}`);
      const send = sender();
      if (!send) throw new Error('no mail server is set (SMTP_URL and MAIL_FROM), so nothing can be sent');
      const failed = [];
      for (const u of due) {
        try { await send({ to: u.email, replyTo: contactReplyTo, subject, text }); store.recordTermsNotice(u.id, TERMS_VERSION, Date.now()); } catch (e) { failed.push(u.email); console.error(`terms notice to ${u.email}: ${e.message}`); }
      }
      return out(`terms version ${TERMS_VERSION}: emailed ${due.length - failed.length} of ${due.length}${failed.length ? `; not sent to ${failed.join(', ')}: run it again, it emails only those not emailed yet` : ''}`);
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
