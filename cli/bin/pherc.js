#!/usr/bin/env node
// pherc: the Herculaneum command-line client, published to npm as `pherc`. It holds no server code: the repository's bin/pherc.js
// adds `up`, `down`, `status` and `logs` around it for people running a server from a checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Only a server started on this machine leaves a key here (local.key); the hosted alpha never does.
const dataDir = path.resolve(process.env.HERC_DATA ?? path.join(process.cwd(), '.herculaneum'));
const port = Number(process.env.PORT ?? 4180);
const localBase = `http://127.0.0.1:${port}`;
const user = process.env.HERC_USER ?? 'me';
// `pherc login` keeps one token per server, readable by you only, and remembers the last server used.
const credFile = path.join(process.env.HERC_CONFIG ?? path.join(os.homedir(), '.config', 'herculaneum'), 'credentials.json');
const readCreds = () => { try { return JSON.parse(fs.readFileSync(credFile, 'utf8')); } catch { return { servers: {} }; } };
const writeCreds = (c) => { fs.mkdirSync(path.dirname(credFile), { recursive: true, mode: 0o700 }); fs.writeFileSync(credFile, JSON.stringify(c, null, 2), { mode: 0o600 }); fs.chmodSync(credFile, 0o600); };
const creds = readCreds();
// Outside a source checkout there is no local server to fall back to: with nothing chosen, base stays empty and commands say to log in.
const base = (process.env.HERC_URL || creds.current || (process.env.PHERC_EXTRA_USAGE ? localBase : '')).replace(/\/$/, '');
const noServer = () => new Error('no server chosen yet. Run: pherc login <server address>');
function authHeaders() {
  const token = process.env.HERC_TOKEN || creds.servers[base];
  if (token) return { authorization: `Bearer ${token}` };
  if (base !== localBase) return {};
  try { return { authorization: `Bearer ${fs.readFileSync(path.join(dataDir, 'local.key'), 'utf8').trim()}`, 'x-herc-user': user }; } catch { return {}; }
}

const [cmd, ...args] = process.argv.slice(2);
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const has = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
/** A flag that must come with a value. */
const need = (name, what) => { if (!args.includes(name)) return undefined; const v = flag(name); if (!v || v.startsWith('--')) throw new Error(`${name} needs ${what}`); return v; };
const noMoreFlags = () => { const f = args.find((a) => a.startsWith('--')); if (f) throw new Error(`unknown option ${f} for "${cmd}"`); };
const readJson = (f) => JSON.parse(f.trim().startsWith('[') || f.trim().startsWith('{') ? f : fs.readFileSync(f, 'utf8'));

/** A token has a fixed end date: say so on stderr, once per run, when fewer than 7 days remain. */
let warned = false;
function warnEnding(ends) {
  const left = ends ? (Date.parse(ends) - Date.now()) / 86_400_000 : Infinity;
  if (warned || !(left < 7)) return;
  warned = true;
  console.error(`warning: this sign-in ends on ${ends.slice(0, 10)} (${left < 1 ? 'less than a day left' : `${Math.ceil(left)} days left`}). Run: pherc login${base === localBase ? '' : ` ${base}`}`);
}

async function call(method, p, body) {
  if (!base) throw noServer();
  let res;
  try {
    res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...authHeaders() }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error(`cannot reach ${base}. Is the server running?${process.env.PHERC_EXTRA_USAGE ? ' Try: pherc up' : ''}`);
  }
  warnEnding(res.headers.get('herc-token-ends'));
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  if (res.status === 401) throw new Error(`not signed in to ${base}. Run: pherc login${base === localBase ? '' : ` ${base}`}`);
  if (!res.ok && !(json && json.reason)) throw Object.assign(new Error(`${res.status}: ${json?.error ?? text}`), { status: res.status });
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(url, agent) {
  const post = async (p, body) => { const r = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, body: await r.json().catch(() => ({})) }; };
  let start; try { start = await post('/api/auth/device/code', { client_id: 'herc-cli', ...(agent ? { scope: `agent:${agent}` } : {}) }); } catch { throw new Error(`cannot reach ${url}`); }
  if (!start.ok) throw new Error(`${url} did not start a sign-in: ${start.body.error_description ?? start.body.error ?? 'unknown error'}`);
  const c = start.body;
  out(`Open ${c.verification_uri_complete}\nand approve the code ${c.user_code}${agent ? `\nThe person who approves it reads that ${agent} may read, comment, propose and create pages, and may never approve anything.` : ''}`);
  let wait = c.interval; const end = Date.now() + c.expires_in * 1000;
  while (Date.now() < end) {
    await sleep(wait * 1000 + 100);
    const r = await post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: c.device_code, client_id: 'herc-cli' });
    if (r.ok) { creds.servers[url] = r.body.access_token; creds.current = url; writeCreds(creds); const ends = r.body.herc_ends ? ` The token ends on ${new Date(r.body.herc_ends).toISOString().slice(0, 10)}; pherc logout revokes it.` : ''; return out(agent ? `Signed in to ${url} as ${agent} (agent token). This terminal now acts as ${agent}.${ends}` : `Signed in to ${url} (full token).${ends}`); }
    if (r.body.error === 'slow_down') wait += 2;
    else if (r.body.error !== 'authorization_pending') throw new Error(r.body.error_description ?? r.body.error ?? 'sign-in failed');
  }
  throw new Error('the code expired; run pherc login again');
}

// ---------- which file is which document ----------
// `.pherc.json` sits beside the files: { "<server>": { "<file name>": { doc, db, rev, hash } } }. `db` names the server's database. `rev` and `hash` say what the
// file and the document were when they last matched, so neither side's later changes are overwritten by accident.
const sha = (t) => createHash('sha256').update(t).digest('hex');
const linkFile = (file) => path.join(path.dirname(path.resolve(file)), '.pherc.json');
function readLinks(file) {
  const f = linkFile(file);
  let t; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  try { const v = JSON.parse(t); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return v; } catch { throw new Error(`${f} is not valid JSON; fix or remove it`); }
}
const linkOf = (file) => readLinks(file)[base]?.[path.basename(file)] ?? null;
let db; const serverDb = async () => (db ??= (await call('GET', '/api/me')).db);
/** Two databases at the same address both have a d1: never mistake one for the other. */
async function sameDb(file, l) {
  if (l?.db && l.db !== (await serverDb())) throw new Error(`${file} is linked to a document in another Herculaneum database that used the address ${base}. Use pherc push ${file} --new to add it to this one`);
  return l;
}
async function saveLink(file, link) {
  link = { ...link, db: await serverDb() };
  const all = readLinks(file); (all[base] ??= {})[path.basename(file)] = link;
  const f = linkFile(file); fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(all, null, 2)}\n`); fs.renameSync(`${f}.tmp`, f);
}
const readFile = (f) => { if (!f) throw new Error('which file?'); try { return fs.readFileSync(f, 'utf8'); } catch (e) { throw new Error(e.code === 'ENOENT' ? `no such file: ${f}` : e.message); } };
/** A document id, or a file that was pushed before. */
async function docId(arg) {
  if (!base) throw noServer();
  if (!arg) throw new Error('which document? Give its id or a file you pushed');
  if (/^d\d+$/.test(arg)) return arg;
  const l = linkOf(arg);
  if (!l) throw new Error(`${arg} is neither a document id nor a file linked to a document on ${base}`);
  await sameDb(arg, l);
  return l.doc;
}
const getDoc = async (id, hint = '') => { try { return await call('GET', `/api/docs/${id}`); } catch (e) { if (e.status === 404) throw new Error(`document ${id} is gone, or no longer shared with you.${hint}`); throw e; } };
const sure = (r, what) => { if (r?.ok === false) throw new Error(`${what}: ${r.message ?? r.reason}`); return r; };

const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
function shareOptions(emails) {
  const people = (emails ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [email, role = 'commenter'] = x.split(':');
    if (!email.includes('@')) throw new Error(`"${email}" is not an email address`);
    if (!ROLES.includes(role)) throw new Error(`"${role}" is not a role (${ROLES.join(', ')})`);
    return { email, role };
  });
  const access = {};
  const i = args.indexOf('--company');
  if (i >= 0) { const v = [...ROLES.slice(0, 3), 'off'].includes(args[i + 1]) ? args[i + 1] : null; args.splice(i, v ? 2 : 1); access.company = v === 'off' ? null : v ?? 'viewer'; }
  const k = args.indexOf('--link');
  if (k >= 0) { const v = ['on', 'off'].includes(args[k + 1]) ? args[k + 1] : null; args.splice(k, v ? 2 : 1); access.link = v !== 'off'; }
  return { people, access };
}
async function applyShare(id, { people, access }) {
  const done = {};
  for (const { email, role } of people) {
    sure(await call('POST', `/api/docs/${id}/members`, { user: email, role }), `could not share ${id} with ${email}`);
    (done.shared ??= []).push({ email, role });
  }
  if (Object.keys(access).length) { const r = sure(await call('POST', `/api/docs/${id}/access`, access), `could not change who can open ${id}`); done.company = r.company; done.link = r.link; }
  return done;
}

async function push() {
  const fresh = has('--new'); const force = has('--force');
  const given = need('--doc', 'a document id'); const title = need('--title', 'a title');
  const intent = need('--propose', 'a short reason, e.g. --propose "shorter intro"');
  const collection = need('--collection', 'a name'); const workspace = need('--workspace', 'a workspace id (see: pherc workspaces)'); const emails = need('--share', 'an email address');
  const sharing = shareOptions(emails);
  noMoreFlags();
  const file = args[0]; const html = readFile(file); const hash = sha(html);
  if (fresh && given) throw new Error('--new and --doc cannot be combined');
  const known = linkOf(file); // also proves .pherc.json is readable before anything is uploaded
  const link = fresh || (given && given !== known?.doc) ? null : await sameDb(file, known);
  const id = given ?? link?.doc;
  const rec = link && link.doc === id ? link : null;
  let result;
  if (!id) {
    if (intent) throw new Error(`${file} is not linked to a document yet, so there is nothing to propose a change to. Push it first, or add --doc <id>`);
    const d = sure(await call('POST', '/api/docs', { title: title ?? path.basename(file, path.extname(file)), html, ...(workspace ? { workspace } : {}) }), 'could not create the document');
    await saveLink(file, { doc: d.id, rev: d.rev, hash });
    result = { ...d, status: 'created' };
  } else {
    if (title) throw new Error('--title only applies to a new document');
    const now = await getDoc(id, ' Use --new to push this file as a new document.');
    if (rec && rec.rev === now.rev && rec.hash === hash) result = { id, title: now.title, rev: now.rev, status: 'already up to date' };
    else {
      const moved = () => new Error(`${now.title} (${id}) has changed since this file was last pushed or pulled. Pushing would undo those changes.
  pherc pull ${file}            get the current version (refused if you have local changes)
  pherc pull ${id} other.html   put it in another file to compare
  --force                       push anyway`);
      if (rec && rec.rev !== now.rev && !force) throw moved();
      if (!intent && !rec?.hash && !force) throw new Error(`${file} was never in step with ${now.title} (${id}), so pushing could undo work there.
  pherc pull ${id} other.html   get the current version to compare
  --propose "why"               suggest this file for review instead
  --force                       replace the document with this file anyway`);
      // A proposal comes back from --propose, and from a plain push by an agent to a page that others can see.
      const r = intent ? sure(await call('POST', `/api/docs/${id}/proposals`, { intent, ops: [{ op: 'rewrite', html }] }), 'could not propose this file')
        : await call('POST', `/api/docs/${id}/rewrite`, { html, ...(force ? {} : { baseRev: now.rev }) });
      if (!intent && r.reason === 'changed') throw moved();
      if (r.proposal) {
        await saveLink(file, { ...(rec ?? { doc: id, rev: now.rev, hash: null }), proposal: r.proposal.id, proposed: hash });
        result = { id, title: now.title, rev: now.rev, status: 'proposed', proposal: r.proposal.id };
      } else {
        if (r.reason === 'forbidden') throw new Error(`only the owner can replace ${id}. Suggest your version instead: pherc push ${file} --propose "why"`);
        sure(r, 'push refused');
        await saveLink(file, { doc: id, rev: r.revision, hash });
        result = { id, title: now.title, rev: r.revision, status: 'updated' };
      }
    }
  }
  try {
    if (workspace && id) sure(await call('POST', `/api/docs/${result.id}/workspace`, { workspace }), 'could not move it to that workspace');
    if (collection) result.collection = sure(await call('POST', `/api/docs/${result.id}/collection`, { name: collection }), 'could not file it in that collection').collection;
    Object.assign(result, await applyShare(result.id, sharing));
  } catch (e) { throw new Error(`${result.id} is ${result.status}, but: ${e.message}`); }
  return out({ ...result, open: `${base}/d/${result.id}` });
}

async function pull() {
  const force = has('--force'); noMoreFlags();
  const id = await docId(args[0]);
  const d = await getDoc(id);
  const file = args[1] ?? (/^d\d+$/.test(args[0]) ? `${d.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || id}.html` : args[0]);
  const hash = sha(d.html);
  if (fs.existsSync(file) && !force) {
    const mine = sha(readFile(file)); const l = linkOf(file);
    let safe = mine === hash || (l?.doc === id && l.hash === mine);
    // Your version was proposed and accepted: it is in the document's history, nothing is lost.
    if (!safe && l?.doc === id && l.proposed === mine) { try { const p = await call('GET', `/api/proposals/${l.proposal}`); safe = p.status === 'accepted' && p.version === 1; } catch { /* treat as local changes */ } }
    if (!safe) throw new Error(`${file} has changes that are not in ${id}. Use --force to overwrite it, or pull into another file: pherc pull ${id} other.html`);
  }
  fs.writeFileSync(file, d.html);
  await saveLink(file, { doc: id, rev: d.rev, hash });
  return out({ id, title: d.title, rev: d.rev, file });
}

const usage = `${process.env.PHERC_EXTRA_USAGE ?? ''}pherc login [url] [--agent <name>] | logout | whoami       connect this terminal to a server (approved in the browser)
pherc push <file.html> [--title T]        upload a document; push the same file again to update it (comments are kept)
     --propose "why"                     suggest this version for review instead of applying it
     --share a@x.com,b@x.com:editor      share it too (commenter unless you say otherwise)
     --company [role] | --link           open it to everyone here (viewer by default) | make a read-only link
     --collection NAME | --workspace W | --doc <doc> | --new | --force
pherc pull <file|doc> [out.html]          get the current version (never overwrites your local changes without --force)
pherc new <template> [--title T]          start from a template | pherc templates
pherc docs [words...]                     list, or search titles and text
pherc share <doc> [email[:role],...] [--company role|off] [--link on|off]
pherc people <doc>                        who can be tagged with @Name in a comment
pherc workspaces                          the workspaces you are in
pherc workspace <id> | create <name> | invite <id> <email> [admin] | remove <id> <user|invite:N> | domain <id> <domain|off>
pherc collection <doc> <name>|--none      file a document in a collection, or take it out
pherc inbox [--all] [--read]              what is new for you; --read marks it read
pherc show <doc> | history <doc> | rev <doc> <n> | revision <doc> <n>
pherc verify <doc>                        check the audit chain and replay every revision against its hash
pherc audit <doc> [--after N]             append-only audit log
pherc revert <doc> <rev> [--apply]        undo one revision as a proposal (or apply it)
pherc restore <doc> <rev>                 make an earlier version current again (owner; adds a revision)
pherc comments <doc> | comment <doc> <text...> [--block B] [--quote Q] [--thread T]
pherc resolve <doc> <thread> | edit-comment <doc> <comment> <text...> | delete-comment <doc> <comment>
pherc preview <proposal> [--items 0,2]    the document as it would look (html)
pherc tombstones <doc>
pherc members <doc> | add-member <doc> <email> <role> | add-member <doc> claude commenter --agent
pherc remove-member <doc> <id|invite:N>
pherc propose <doc> <ops.json|json> <intent...> [--thread T] [--requester U]
pherc propose <doc> <items.json> <intent...> --unit "the part of the page"   one revision, one item per comment (see cli/README.md)
pherc proposals <doc> | diff <proposal> | accept <proposal> (prints the page's address: approving is done in the browser) | reject <proposal> [reason] (your own only) | refresh <proposal>
pherc edit <doc> <ops.json|json>
<doc> is a document id or a file you pushed. Files and documents are matched in .pherc.json, beside the file.
client env: HERC_URL, HERC_TOKEN, HERC_USER (local server only: act as an email or agent)${process.env.PHERC_EXTRA_USAGE ? '\nserver env: see .env.example' : ''}`;

// Commands whose first argument is a document: a pushed file works too.
const ON_DOC = new Set(['show', 'history', 'rev', 'revision', 'verify', 'audit', 'revert', 'restore', 'tombstones', 'members', 'add-member', 'remove-member', 'propose', 'proposals', 'comments', 'comment', 'resolve', 'edit-comment', 'delete-comment', 'edit', 'people', 'collection']);

function browserOnly(r) { console.log(`Approving, rejecting and resolving are done by a person in the browser: ${r.open}`); process.exitCode = 2; }
const answer = (r) => (r?.error === 'do this in the browser' && r.open ? browserOnly(r) : out(r));

async function main() {
  if (ON_DOC.has(cmd)) args[0] = await docId(args[0]);
  switch (cmd) {
    case 'up': case 'down': case 'status': case 'logs':
      throw new Error(`pherc ${cmd} runs a Herculaneum server from its source checkout; this package only talks to a server. Sign in to one with: pherc login <address>`);
    case 'login': { const agent = need('--agent', 'a name, e.g. --agent Varro'); noMoreFlags(); if (!args[0] && !base) throw noServer(); return login((args[0] ?? base).replace(/\/$/, ''), agent); }
    case 'logout': {
      if (!base) throw noServer();
      if (creds.servers[base]) { try { await call('POST', '/api/tokens/self/revoke', {}); } catch (e) { if (e.status === 404) { try { await call('POST', '/api/auth/sign-out', {}); } catch { /* server gone */ } } /* else: server gone, forget the token anyway */ } delete creds.servers[base]; }
      if (creds.current === base) delete creds.current;
      writeCreds(creds); return out(`signed out of ${base}`);
    }
    case 'whoami': return out({ server: base, ...(await call('GET', '/api/me')) });
    case 'push': return push();
    case 'pull': return pull();
    case 'docs': return out(await call('GET', `/api/docs${args.length ? `?q=${encodeURIComponent(args.join(' '))}` : ''}`));
    case 'templates': return out(await call('GET', '/api/templates'));
    case 'new': {
      const title = need('--title', 'a title'); noMoreFlags();
      if (!args[0]) throw new Error('which template? See: pherc templates');
      const d = await call('POST', '/api/docs', { template: args[0], ...(title ? { title } : {}) });
      return out({ ...d, open: `${base}/d/${d.id}` });
    }
    case 'share': {
      const access = shareOptions(''); noMoreFlags();
      const id = await docId(args[0]); const { people } = shareOptions(args.slice(1).join(','));
      if (!people.length && !Object.keys(access.access).length) throw new Error('share with whom? Give email addresses, --company or --link');
      return out({ id, ...(await applyShare(id, { people, access: access.access })) });
    }
    case 'people': return out(await call('GET', `/api/docs/${args[0]}/people`));
    case 'workspaces': return out(await call('GET', '/api/workspaces'));
    case 'workspace': {
      const [a, b, c, d] = args;
      const post = async (p, body, what) => out(sure(await call('POST', p, body), what));
      if (a === 'create') return post('/api/workspaces', { name: args.slice(1).join(' ') }, 'could not create it');
      if (a === 'invite' && b && c) return post(`/api/workspaces/${b}/members`, { user: c, role: d ?? 'member' }, 'could not invite');
      if (a === 'remove' && b && c) return post(`/api/workspaces/${b}/members/remove`, c.startsWith('invite:') ? { invite: Number(c.slice(7)) } : { user: c }, 'could not remove');
      if (a === 'domain' && b && c) return post(`/api/workspaces/${b}`, { joinDomain: c === 'off' ? null : c }, 'could not change the domain');
      if (a && !b) return out(await call('GET', `/api/workspaces/${a}`));
      throw new Error('usage: pherc workspace <id> | create <name> | invite <id> <email> [admin] | remove <id> <user|invite:N> | domain <id> <domain|off>');
    }
    case 'collection': {
      const none = has('--none'); noMoreFlags(); const name = args.slice(1).join(' ');
      if (!none && !name) throw new Error('which collection? Give a name, or --none');
      return out(sure(await call('POST', `/api/docs/${args[0]}/collection`, { name: none ? null : name }), 'could not change the collection'));
    }
    case 'inbox': {
      const all = has('--all'); const read = has('--read'); noMoreFlags();
      const list = await call('GET', `/api/notifications${all ? '?all=1' : ''}`);
      if (read) await call('POST', '/api/notifications/read', {});
      return out(list);
    }
    case 'show': return out((await call('GET', `/api/docs/${args[0]}`)).html);
    case 'history': return out(await call('GET', `/api/docs/${args[0]}/history`));
    case 'add-member': { const agent = args.includes('--agent'); return out(await call('POST', `/api/docs/${args[0]}/members`, { user: args[1], role: args[2], agent })); }
    case 'members': return out(await call('GET', `/api/docs/${args[0]}/members`));
    case 'remove-member': return out(await call('POST', `/api/docs/${args[0]}/members/remove`, args[1]?.startsWith('invite:') ? { invite: Number(args[1].slice(7)) } : { user: args[1] }));
    case 'propose': {
      const threadId = flag('--thread'); const requester = flag('--requester'); const unitFlag = flag('--unit');
      const body = readJson(args[1]);
      // An items file: [{ threadId, title, summary, ops }, ...] or { unit, items: [...] }, one item per comment.
      const items = Array.isArray(body) ? (body.some((x) => x && typeof x === 'object' && 'ops' in x) ? body : null) : body.items;
      if (items) {
        const unit = unitFlag ?? body.unit;
        if (!unit) throw new Error('an items file needs the part of the page it covers: --unit "the simulation" (or "unit" in the file)');
        return out(await call('POST', `/api/docs/${args[0]}/proposals`, { unit, items, intent: args.slice(2).join(' '), requester }));
      }
      return out(await call('POST', `/api/docs/${args[0]}/proposals`, { ops: body, intent: args.slice(2).join(' '), threadId, requester }));
    }
    case 'proposals': return out(await call('GET', `/api/docs/${args[0]}/proposals`));
    case 'diff': return out((await call('GET', `/api/proposals/${args[0]}`)).diff);
    // Accepting is done in the browser, by a person: the terminal only says where.
    case 'accept': { const p = sure(await call('GET', `/api/proposals/${args[0]}`), `no proposal ${args[0]}`); return browserOnly({ open: `${base}/d/${p.docId}` }); }
    case 'rev': return out(await call('GET', `/api/docs/${args[0]}/rev/${args[1]}`));
    case 'revision': return out(await call('GET', `/api/docs/${args[0]}/revision/${args[1]}`));
    case 'verify': { const r = await call('GET', `/api/docs/${args[0]}/verify`); out(r); if (!r.ok) process.exitCode = 2; return; }
    case 'audit': { const after = flag('--after'); return out(await call('GET', `/api/docs/${args[0]}/audit?limit=500${after ? `&after=${after}` : ''}`)); }
    case 'revert': { const apply = args.includes('--apply'); return out(await call('POST', `/api/docs/${args[0]}/revert`, { rev: Number(args[1]), apply })); }
    case 'restore': return out(await call('POST', `/api/docs/${args[0]}/restore`, { rev: Number(args[1]) }));
    case 'tombstones': return out(await call('GET', `/api/docs/${args[0]}/tombstones`));
    case 'preview': { const items = flag('--items'); const r = await call('GET', `/api/proposals/${args[0]}/preview${items ? `?items=${items}` : ''}`); return out(r.ok ? r.html : r); }
    case 'comments': return out(await call('GET', `/api/docs/${args[0]}/comments`));
    case 'comment': { const blockId = flag('--block'); const quote = flag('--quote'); const threadId = flag('--thread'); return out(await call('POST', `/api/docs/${args[0]}/comments`, { body: args.slice(1).join(' '), blockId, quote, threadId })); }
    case 'resolve': return answer(await call('POST', `/api/docs/${args[0]}/comments/${args[1]}/resolve`));
    case 'edit-comment': return out(await call('POST', `/api/docs/${args[0]}/comments/${args[1]}/edit`, { body: args.slice(2).join(' ') }));
    case 'delete-comment': return out(await call('POST', `/api/docs/${args[0]}/comments/${args[1]}/delete`));
    case 'reject': return answer(await call('POST', `/api/proposals/${args[0]}/reject`, { reason: args.slice(1).join(' ') }));
    case 'refresh': return out(await call('POST', `/api/proposals/${args[0]}/refresh`));
    case 'edit': return out(await call('POST', `/api/docs/${args[0]}/edit`, { ops: readJson(args[1]) }));
    default: return out(usage);
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
