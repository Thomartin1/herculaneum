// npm run try / try.command: a scratch server for trying things by hand, and the server the browser checks run against.
// Local sign-in on a free loopback port, a fresh data folder under the system temp folder that is removed on stop, the three
// documents of examples/ and four people. It never touches .herculaneum and never uses port 4180.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 4180;
// The same four people, with the same addresses, as bench/run.js.
export const PEOPLE = ['owner', 'editor', 'commenter', 'viewer'].map((role) => ({ role, name: role[0].toUpperCase() + role.slice(1), email: `${role}@bench.test` }));

/** A person signed in over HTTP. `get` and `post` return { status, body }. */
export async function signIn(base, email, name) {
  const r0 = await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, name }) });
  if (!r0.ok) throw new Error(`could not sign in ${email}: ${r0.status}`);
  const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const go = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', cookie, ...(method === 'POST' ? { origin: base } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, body: j };
  };
  return { email, cookie, get: (p) => go('GET', p), post: (p, b = {}) => go('POST', p, b) };
}

/** Starts the scratch server. `frameDomain` (a name that is another site than 127.0.0.1, such as `localhost`) serves the documents' frames from it, on the same port. `varroProvider` replaces the model's provider (tests). Resolves { base, port, dir, people, docs, engine, signIn(email), stop() }; `stop` closes it and removes the data. */
export async function startScratch({ seed = true, frameDomain = '', geckoFrom = undefined, varroEnv = {}, varroOn = false, varroProvider = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-try-'));
  let app;
  try {
    // Port 0 asks the system for a free port; the default port is refused so a running real server is never mistaken for this one.
    for (let tries = 0; ; tries++) {
      app = await startServer({ port: 0, dbFile: path.join(dir, 'herculaneum.db'), dataDir: dir, config: authConfig({}), settings: serverSettings({ HERC_FRAME_DOMAIN: frameDomain }), geckoFrom, varroEnv });
      if (app.port !== DEFAULT_PORT) break;
      app.server.close();
      if (tries > 5) throw new Error(`could not get a free port other than ${DEFAULT_PORT}`);
    }
    // The checks pass a scripted stand-in here, so no model is ever called; the harness around it is the real one.
    if (varroProvider && app.varro) app.varro.harness.provider = varroProvider;
    const base = `http://127.0.0.1:${app.port}`;
    const docs = [];
    if (seed) {
      const people = {};
      for (const p of PEOPLE) people[p.role] = await signIn(base, p.email, p.name);
      for (const file of fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.html')).sort()) {
        const html = fs.readFileSync(path.join(ROOT, 'examples', file), 'utf8');
        const title = html.match(/<title>([^<]*)<\/title>/i)?.[1].trim() || file;
        const made = await people.owner.post('/api/docs', { title, html });
        if (made.status !== 201) throw new Error(`could not add ${file}: ${JSON.stringify(made.body)}`);
        for (const p of PEOPLE.filter((x) => x.role !== 'owner')) await people.owner.post(`/api/docs/${made.body.id}/members`, { user: p.email, role: p.role });
        docs.push({ id: made.body.id, title, file });
      }
    }
    // Varro is off in every workspace until switched on; the scratch pages all sit in the owner's own workspace.
    const workspace = docs.length ? ((await (await signIn(base, PEOPLE[0].email, PEOPLE[0].name)).get('/api/docs')).body ?? []).find((d) => d.id === docs[0].id)?.workspace ?? null : null;
    if (varroOn && app.varro && workspace) app.engine.store.setVarroWorkspace(workspace, { enabled: true });
    let stopped = false;
    const stop = async () => {
      if (stopped) return; stopped = true;
      await new Promise((r) => { app.server.close(r); app.server.closeAllConnections(); });
      fs.rmSync(dir, { recursive: true, force: true });
    };
    return { base, port: app.port, dir, engine: app.engine, frameDomain, workspace, varroOn: !!(varroOn && app.varro && workspace), people: PEOPLE, docs, signIn: (email, name) => signIn(base, email, name), stop };
  } catch (e) {
    app?.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** What `npm run try` does: start the scratch server and print how to use it. Exported so a launcher can run it from here without a file argument. */
export async function main() {
  const { guard } = await import('./guard.js');
  if (guard()) process.exit(1);
  // The model key comes from the environment and nowhere else. The server's own allowance is 9 euros unless HERC_VARRO_SERVER_CAP_EUR says otherwise; full text is kept in the ledger so a try can be read back.
  const varroEnv = { MISTRAL_API_KEY: process.env.MISTRAL_API_KEY, HERC_VARRO: process.env.HERC_VARRO, HERC_VARRO_PROVIDER: process.env.HERC_VARRO_PROVIDER, HERC_VARRO_SERVER_CAP_EUR: process.env.HERC_VARRO_SERVER_CAP_EUR ?? '9', HERC_VARRO_FULL_TEXT: process.env.HERC_VARRO_FULL_TEXT ?? '1' };
  const s = await startScratch({ varroEnv, varroOn: true });
  console.log(`\nScratch Herculaneum: ${s.base}/login`);
  console.log('Sign in with any of these (no password; a name is only asked the first time):');
  for (const p of s.people) console.log(`  ${p.role.padEnd(10)} ${p.email}`);
  console.log(`\nThe owner shares ${s.docs.length} documents with the other three: ${s.docs.map((d) => d.file).join(', ')}.`);
  if (s.varroOn) {
    console.log(`\nVarro is on for these pages (workspace ${s.workspace}). Sign in as commenter or editor, open a page, comment on a part and tag @varro (or press Ask Varro), for example "@varro make this sentence shorter", then press Start Varro in the header: a tag only joins the waiting list.`);
    console.log(`Its proposal waits for review; nothing applies on its own. The server's Varro allowance for this run is ${varroEnv.HERC_VARRO_SERVER_CAP_EUR} euros.`);
  } else console.log('\nVarro is off: it needs MISTRAL_API_KEY in the environment, and HERC_VARRO must not be "off".');
  console.log(`Data: ${s.dir} (removed when you stop with Ctrl+C or close the window). Your own data and port ${DEFAULT_PORT} are not used.`);
  let ending = false;
  const end = async () => { if (ending) return; ending = true; await s.stop(); console.log('Stopped; scratch data removed.'); process.exit(0); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, end);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
