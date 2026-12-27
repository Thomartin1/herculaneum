// The only file that touches Herculaneum's internals: it starts a private server (memory database, free port, local
// sign-in) and hands out one HTTP client per persona. Everything a persona does goes through the HTTP API, as the app does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../../src/server.js';
import { serverSettings } from '../../src/settings.js';

export async function boot({ commentResponder = null, regenerator = null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-bench-'));
  const app = await startServer({ port: 0, dataDir, settings: serverSettings({}), commentResponder, regenerator });
  const base = `http://127.0.0.1:${app.port}`;
  const client = (headers) => {
    const go = async (method, p, body, extra = {}) => {
      const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...headers, ...extra, ...(method === 'POST' ? { 'content-type': 'application/json', origin: base } : {}) }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
      return { status: r.status, body: j, csp: r.headers.get('content-security-policy') ?? '' };
    };
    return { get: (p, extra) => go('GET', p, undefined, extra), post: (p, b) => go('POST', p, b) };
  };
  const signIn = async (email, name) => {
    const r = await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, name }) });
    const me = client({ cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') });
    me.id = (await me.get('/api/me')).body.id;
    return me;
  };
  /** A program on this machine using the CLI's key, acting under its own name (how a local agent reaches the server today). */
  const program = (name) => { const c = client({ authorization: `Bearer ${fs.readFileSync(path.join(dataDir, 'local.key'), 'utf8').trim()}`, 'x-herc-user': name }); c.id = name; return c; };
  const anonymous = client({});
  const close = async () => { await app.engine.settle(); await new Promise((r) => { app.server.close(r); app.server.closeAllConnections?.(); }); fs.rmSync(dataDir, { recursive: true, force: true }); };
  return { base, signIn, program, anonymous, settle: () => app.engine.settle(), close };
}

/** The real model behind the same two hooks (needs ANTHROPIC_API_KEY), or any module exporting { commentResponder, regenerator }. */
export async function liveAgent(which) {
  if (which === 'claude') { const m = await import('../../src/claude.js'); return { commentResponder: m.claudeCommentResponder(), regenerator: m.claudeRegenerator() }; }
  const m = await import(path.resolve(which));
  return m.default ?? m;
}
