import { startServer } from '../src/server.js';
import { serverSettings } from '../src/settings.js';

/** A server in local mode, and a way to sign people in. */
export async function boot(env = {}, extra = {}) {
  const app = await startServer({ port: 0, settings: serverSettings(env), ...extra });
  const base = `http://127.0.0.1:${app.port}`;
  const signIn = async (email) => {
    const r0 = await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const go = async (method, p, body) => {
      const r = await fetch(base + p, { method, redirect: 'manual', headers: { 'content-type': 'application/json', cookie, ...(method === 'POST' ? { origin: base } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j };
    };
    const me = { get: (p) => go('GET', p), post: (p, b = {}) => go('POST', p, b) };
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
  return { get: (p, h) => go('GET', p, undefined, h), post: (p, b = {}, h) => go('POST', p, b, h) };
}
