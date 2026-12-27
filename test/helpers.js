import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { run } from '../src/admin.js';
import { serverSettings } from '../src/settings.js';

/** A server in local mode, and a way to sign people in. */
export async function boot(env = {}, extra = {}) {
  const app = await startServer({ port: 0, settings: serverSettings(env), ...extra });
  const base = `http://127.0.0.1:${app.port}`;
  const signIn = async (email) => {
    const r0 = await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const go = async (method, p, body, headers = {}) => {
      const r = await fetch(base + p, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie, ...headers, ...(method === 'POST' ? { origin: base } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j, location: r.headers.get('location') };
    };
    const me = { get: (p, headers) => go('GET', p, undefined, headers), post: (p, b = {}) => go('POST', p, b) };
    me.id = (await me.get('/api/me')).body.id;
    return me;
  };
  return { ...app, base, signIn, close: () => app.server.close() };
}

/** A browser with its own cookies, over the real HTTP interface: `get` and `post` answer {status, body, location}. */
export function browser(base) {
  const jar = new Map();
  const go = async (method, p, body, headers = {}) => {
    const r = await fetch(p.startsWith('http') ? p : base + p, {
      method, redirect: 'manual',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { origin: base } : {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (/max-age=0/i.test(c)) jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, body: j, location: r.headers.get('location') };
  };
  return { get: (p, h) => go('GET', p, undefined, h), post: (p, b = {}, h) => go('POST', p, b, h), cookies: () => [...jar].map(([name, value]) => ({ name, value })) };
}

/** A password server on a temporary folder, with the admin CLI pointed at it, and one signed-in client per name. */
export async function passwordServer(names, { workspaces = 'single' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-del-'));
  const env = { HERC_PASSWORD: '1', HERC_DATA: dir };
  const app = await startServer({ port: 0, dataDir: dir, dbFile: path.join(dir, 'herculaneum.db'), config: authConfig(env), settings: serverSettings({ HERC_WORKSPACES: workspaces }) });
  const base = `http://127.0.0.1:${app.port}`;
  const said = [];
  const admin = (...args) => run(args, { env: { ...env, PORT: String(app.port) }, out: (x) => said.push(x) }).then(() => said.at(-1));
  const people = {};
  for (const n of names) {
    const { password } = await admin('add-user', `${n}@acme.com`, n);
    const c = browser(base);
    assert.equal((await c.post('/api/auth/sign-in/email', { email: `${n}@acme.com`, password })).status, 200);
    c.id = (await c.get('/api/me')).body.id; c.email = `${n}@acme.com`; c.password = password;
    people[n] = c;
  }
  const dbBytes = () => ['herculaneum.db', 'herculaneum.db-wal'].map((f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)) : Buffer.alloc(0)));
  const holds = (marker) => dbBytes().some((b) => b.includes(marker));
  return { dir, base, app, admin, said, people, holds, close: () => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

