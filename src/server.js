// HTTP server over the engine. Every route needs a signed-in person (see auth.js) and every document route
// checks that this person may read it; a document you cannot read answers exactly like one that does not exist.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { Engine, ROLE_RANK } from './engine.js';
import { openStore } from './migrate.js';
import { claudeRegenerator, claudeCommentResponder } from './claude.js';
import { varroEnabled } from './varro/harness.js';
import { harnessFromEnv } from './varro/index.js';
import { VarroService } from './varro/service.js';
import { VARRO_ID } from './varro/switch.js';
import { OpError } from './ops.js';
import { ASSETS, PUBLIC_ASSETS, themeFrom } from './web.js';
import { securityTxt } from './securitytxt.js';
import { renderIndex, renderDoc, renderShared, renderLogin, renderDevice, renderLinkPassword, renderAccount, renderWorkspaces, renderLegal, renderFront, renderFrame, pagePolicy, chromeFamily, geckoNative, FRAME_HEADER_CSP, frameHeaderCsp, sealedHeaderCsp, FRAME_CONNECTIONS, FRAME_VARY, hasScripts } from './ui.js';
import { shownBackground } from './docbg.js';
import { lookFrom, lookFromCookie } from './look.js';
import { Workspaces } from './workspaces.js';
import { eraseAccount } from './erase.js';
import { serverSettings, TERMS_VERSION } from './settings.js';
import { frameKey, frameSite, frameTokens, viewOf } from './framedomain.js';
import { RateLimit, addressKey } from './limits.js';
import { searchDocs, indexOne } from './search.js';
import { loadTemplates } from './templates.js';
import { inspect, isHtmlName, looksBinary } from './upload.js';
import { createAuth, authConfig, isLoopback, isEmail } from './auth.js';
import { createMailer } from './mail.js';

const MAX_BODY = 5 * 1024 * 1024;

/** A body over the limit is refused with the app's own 413, and the rest of it is read and thrown away: closing the connection first would reach a proxy as a 502 (alpha review F75). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; let over = false; const chunks = [];
    if (Number(req.headers['content-length']) > MAX_BODY) { over = true; reject(new OpError('too_large', 'body too large: the limit is 5 MB')); }
    req.on('data', (c) => {
      size += c.length;
      if (over) return;
      if (size > MAX_BODY) { over = true; chunks.length = 0; reject(new OpError('too_large', 'body too large: the limit is 5 MB')); } else chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      let v; try { v = JSON.parse(raw); } catch { return reject(new OpError('invalid', 'body is not valid JSON')); }
      if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(new OpError('invalid', 'body must be a JSON object'));
      resolve(v);
    });
    req.on('error', reject);
  });
}

/**
 * better-auth writes its own answers, with neither nosniff nor a charset (alpha review F76, ASVS V3.2.1 and V4.1.1).
 * It sets its headers one by one and then calls writeHead, and on its error path removes them all first, so the
 * two are completed inside writeHead, the last moment before they go out.
 */
function sealAuthAnswer(res) {
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (...args) => {
    res.setHeader('x-content-type-options', 'nosniff');
    const type = String(res.getHeader('content-type') ?? 'application/json');
    if (!/charset=/i.test(type)) res.setHeader('content-type', `${type.split(';')[0].trim()}; charset=utf-8`);
    return writeHead(...args);
  };
}

const LEGAL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'legal');
const send = (res, code, body, type = 'application/json', headers = {}) => {
  const all = { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', ...headers };
  res.writeHead(code, Object.fromEntries(Object.entries(all).filter(([, v]) => v != null))); // a header given as null is left out
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
/** Every HTML page goes out through here: a fresh nonce for its own scripts, and the policy that says so (see pagePolicy in ui.js). */
// The theme comes from the browser's cookie (themeFrom accepts only the four known names) and is set on <html> in the page itself, so nothing flashes.
const sendPageBase = (res, render, { frames = false, captcha = false, indexable = false, frameOrigin = '' } = {}) => {
  const nonce = randomBytes(16).toString('base64');
  const theme = themeFrom(res.req?.headers.cookie);
  send(res, 200, render({ nonce, theme, look: lookFromCookie(res.req?.headers.cookie), ...(frames && frameOrigin ? { frameOrigin } : {}) }), 'text/html', { 'content-security-policy': pagePolicy(nonce, { frames, captcha, frameOrigin: frames ? frameOrigin : '' }), ...(indexable ? { 'x-robots-tag': 'index, follow' } : {}) });
};
/** A document on its own address: the policy that seals it, and a frame only this app may embed. Chrome 152 and later keep the document's
 * scripts and close its connections with Connection-Allowlist; any other browser gets the runner for the document's scripts, no DNS prefetch and no hint links, except a Firefox that meets the version gate (GECKO_NATIVE_FROM)
 * on a frame from the second domain: it keeps the scripts but still gets no DNS prefetch and no hint links. */
// `ancestor` is the app's origin when the frame comes from a second domain: a frame on another site is framed by that one origin, and X-Frame-Options (which can
// only say same origin or nobody) is left out, so frame-ancestors alone decides.
const sendFrame = (req, res, html, opts, ancestor = null, geckoFrom = undefined) => {
  const chrome = chromeFamily(req.headers);
  const sealed = !chrome && !geckoNative(req.headers, { from: geckoFrom, secondSite: Boolean(ancestor) });
  const nonce = sealed ? randomBytes(16).toString('base64') : '';
  // Firefox's native route opens script-src only: it keeps the hint-link removal and X-DNS-Prefetch-Control, since Firefox 162 with the header on still looks up dns-prefetch names (Mozilla bug 2097582).
  send(res, 200, renderFrame(html, { ...opts, sealed: !chrome, runner: sealed, nonce }), 'text/html', {
    'content-security-policy': sealed ? sealedHeaderCsp(nonce, ancestor ?? "'self'") : ancestor ? frameHeaderCsp(ancestor) : FRAME_HEADER_CSP, 'connection-allowlist': FRAME_CONNECTIONS, 'x-frame-options': ancestor ? null : 'SAMEORIGIN', vary: FRAME_VARY,
    ...(chrome ? {} : { 'x-dns-prefetch-control': 'off' }),
  });
};

function sendAsset(res, pathname) {
  const a = ASSETS.get(pathname);
  if (!a) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'content-type': a.type, 'content-length': a.body.length, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', ...(PUBLIC_ASSETS.has(pathname.slice('/assets/'.length)) ? {} : { 'cross-origin-resource-policy': 'same-origin' }) });
  return res.end(a.body);
}

/** A document's own address is for the viewer's iframe only: opened as a page, Firefox and WebKit let a link, target=_top or a meta refresh inside it
 * leave for an outside site, with the document's own text as the page. Chrome blocks that, so only a browser that says it is framing is served. */
const framed = (req) => req.headers['sec-fetch-dest'] === 'iframe';

const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 50) : []);
const redirect = (res, to) => { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); };
const LOCAL_OWNER = 'local.me';

export function createHandler({ engine, auth, settings = serverSettings({}), templates = loadTemplates(), operatorMail = null, dataDir = null, geckoFrom = undefined }) {
  const store = engine.store;
  // Frames from a second domain (HERC_FRAME_DOMAIN, decision 0036): `frame` is that site, null when frames stay on the app's own address.
  const frame = frameSite(settings.frameDomain, auth.url);
  const frameKeyed = frame && frameTokens({ key: frameKey(dataDir), now: () => engine.now() });
  const appOrigin = new URL(auth.url).origin;
  const frameOut = (req, res, html, opts, ancestor) => sendFrame(req, res, html, opts, ancestor, geckoFrom);
  const sendPage = (res, render, o = {}) => sendPageBase(res, render, { ...o, frameOrigin: frame?.origin ?? '' });
  const workspaces = new Workspaces(store, { mode: settings.mode, admins: settings.admins, maxOwned: settings.maxWorkspaces, now: engine.now });
  const rate = new RateLimit();
  const stats = { requests: {}, seconds: 0, started: Date.now() };
  const https = auth.url.startsWith('https:');
  // Strangers can create accounts here (docs/DEPLOY.md, Sign-in and access settings): the public front page and the hourly limits on documents and uploads belong to this case only.
  const signupOpen = auth.open && settings.mode === 'multi';
  const legal = settings.operator ? { operator: settings.operator, contact: settings.contact, address: settings.address, phone: settings.phone, registration: settings.registration, director: settings.director, host: settings.host, mailProvider: settings.mailProvider } : null;
  /** A report goes into the admin list and, when mail is set up, to the operator. A failed mail never loses the report. */
  const fileReport = (d, reason, how) => {
    store.addReport(d.id, reason, engine.now());
    // Every report is stored; the mail is capped server-wide so that rotating addresses cannot flood the inbox or use up the quota the password links share.
    if (rate.ok('report-mail', 20, 3_600_000)) operatorMail?.({ subject: 'Herculaneum: a page was reported', text: `${how} reported ${d.id} (${d.title}).\n\nReason: ${reason || '(none given)'}\n\nOn the server: admin reports, then admin takedown ${d.id} "<reason>" or leave it.` })
      .catch((e) => console.error(`report mail: ${e.message}`));
  };
  engine.limits = settings.limits;
  // "Everyone" must mean people who belong together: not a single workspace that any stranger can join.
  engine.companyAccess = settings.mode === 'multi' || !auth.open;
  const docSummary = (d, me) => ({
    id: d.id, title: d.title, rev: d.rev, blocks: Object.keys(d.meta).length, role: engine.roleOf(d, me),
    via: d.members[me] ? 'member' : 'company', collection: d.props.collection, workspace: d.workspaceId, updatedAt: d.updatedAt,
  });
  const linkUrl = (t) => (t && settings.publicLinks ? `${auth.url}/s/${t}` : null);
  const names = (ids) => Object.fromEntries([...new Set(ids)].map((id) => [id, id === VARRO_ID ? 'Varro' : store.getUser(id)?.display_name ?? id]));

  /** Local mode: documents pushed from the terminal belong to "me" until someone signs in; the first person to do so takes them over. */
  function claimLocal(u) {
    if (!auth.local || store.getSetting(LOCAL_OWNER)) return;
    store.setSetting(LOCAL_OWNER, u.id);
    const mine = store.docIdsOf('me');
    engine.seeDeleted = true; // deleted documents change hands too
    try {
      for (const id of mine) {
        const d = engine.doc(id);
        const m = d?.members.me;
        if (!m || m.agent) continue;
        engine.addMember(d.id, u.id, m.role, { by: 'system:claim' });
        engine.removeMember(d.id, 'me', 'me');
      }
    } finally { engine.seeDeleted = false; }
    store.setDisplayName('me', u.name);
    store.moveNotifications('me', u.id);
    // The documents pushed before anyone signed in live in the first workspace: their new owner belongs there.
    if (mine.length && !store.workspaceRole('w1', u.id)) {
      const first = !store.workspaceMembers('w1').some((m) => m.role === 'admin' && m.id !== 'me');
      store.putWorkspaceMember('w1', u.id, first ? 'admin' : 'member', engine.now());
    }
    if (store.workspaceRole('w1', 'me')) store.putWorkspaceMember('w1', 'me', 'removed', engine.now());
  }

  /** Who is asking? {id, email, name, key} or null. `key` marks this machine's CLI, which may act as anyone (HERC_USER). */
  async function whoIs(req) {
    if (auth.hasLocalKey(req)) {
      const as = String(req.headers['x-herc-user'] || 'me');
      if (as === 'me') {
        const id = store.getSetting(LOCAL_OWNER) ?? 'me';
        if (id === 'me') { store.ensureUser('me', { at: engine.now() }); workspaces.arrive({ id }); }
        return { id, name: 'me', key: true };
      }
      if (!as.includes('@')) store.ensureUser(as, { kind: 'agent', at: engine.now() }); // a bare name is a program, never a colleague
      if (!as.includes('@')) return { id: as, name: as, key: true };
      const u = await auth.findByEmail(as);
      if (!u) return null;
      store.ensureUser(u.id, { at: engine.now() }); store.setDisplayName(u.id, u.name); workspaces.arrive(u);
      return { ...u, key: true };
    }
    const u = await auth.user(req);
    if (!u || store.isSuspended(u.id)) return null;
    store.ensureUser(u.id, { at: engine.now() });
    store.setDisplayName(u.id, u.name);
    claimLocal(u);
    workspaces.arrive(u);
    engine.claimInvites(u.id, u.email);
    return u;
  }

  /** Browsers say where a request comes from; anything that changes data must come from our own pages. */
  function crossSite(req) {
    const o = req.headers.origin;
    return (o !== undefined && o !== new URL(auth.url).origin) || req.headers['sec-fetch-site'] === 'cross-site';
  }

  async function memberView(d, me, collections, agent = null) {
    const owner = engine.roleOf(d, me) === 'owner';
    const people = await Promise.all(Object.entries(d.members).map(async ([id, m]) => ({
      id, role: m.role, agent: !!m.agent, you: id === me, name: store.getUser(id)?.display_name ?? id,
      ...(owner && !m.agent ? { email: (await auth.findById(id))?.email ?? null } : {}),
    })));
    return {
      you: me, title: d.title, role: engine.roleOf(d, me), members: people, invites: owner ? store.listInvites(d.id) : [],
      access: { company: d.props.company, link: owner && !agent ? linkUrl(d.props.link) : null, companyAllowed: engine.companyAccess, linksAllowed: settings.publicLinks && !store.isTakenDown(d.id) },
      workspace: { id: d.workspaceId, name: store.getWorkspace(d.workspaceId)?.name ?? d.workspaceId }, workspaces: owner ? workspaces.list(me).map(({ id, name }) => ({ id, name })) : [],
      collection: d.props.collection, collections,
    };
  }

  // The code of every edit is large and nobody reads it by default: the list leaves it out, one proposal's own address and
  // `/code?item=` give it.
  const proposalView = (p, { full = true } = {}) => ({
    ...p,
    fresh: engine.freshness(p.id).clean,
    overlaps: p.status === 'open' ? engine.overlaps(p.id) : [],
    diff: p.status !== 'open' ? null : full ? engine.diff(p.id) : { ok: engine.diff(p.id).ok },
    itemViews: p.status === 'open' ? engine.itemViews(p.id) : [],
  });

  /** The document's head, an older revision (?rev=) or a proposal as it would look (?preview=&items=), in the viewer's frame. `ancestor` is set on the frame domain. */
  function documentFrame(req, res, url, d, ancestor = null, look = null) {
    const rev = url.searchParams.get('rev'), pv = url.searchParams.get('preview');
    const opts = { bridge: true, look };
    if (rev) { const h = engine.at(d.id, Number(rev)); return h ? frameOut(req, res, h, opts, ancestor) : send(res, 404, { error: 'no such revision' }); }
    if (pv) {
      const p = engine.proposal(pv);
      if (!p || p.docId !== d.id) return send(res, 404, { error: 'no such proposal' });
      const items = url.searchParams.get('items');
      const out = engine.preview(p.id, { items: items ? items.split(',').map(Number) : undefined });
      return out.ok ? frameOut(req, res, out.html, opts, ancestor) : send(res, 409, out);
    }
    return frameOut(req, res, d.html, opts, ancestor);
  }

  /** Everything the frame domain answers: a document's frame (with a frame token), a read-only link's frame (with its link token), and the runner asset. It reads no
   * cookie and starts no session; any other path is sent to the app's own address, without its query, so a token never travels there. */
  function frameSiteRoute(req, res, url) {
    const toApp = () => redirect(res, `${appOrigin}${url.pathname}`);
    engine.syncExternal(); // the admin tool writes from another process: an access it just took away must end a token at once
    if (req.method !== 'GET') return send(res, 405, { error: 'not here' }, 'application/json', { allow: 'GET, HEAD' });
    let r;
    // The runner, from this site itself: a redirect to the app would lose the ?v= query and land on an address cached for a year. Only the public assets, which
    // carry no cross-origin policy, because the opaque-origin frame that loads this one sends no cookie.
    if (url.pathname.startsWith('/assets/') && PUBLIC_ASSETS.has(url.pathname.slice('/assets/'.length))) return sendAsset(res, url.pathname);
    if ((r = /^\/frame\/(\w+)$/.exec(url.pathname))) {
      if (!framed(req)) return redirect(res, `${appOrigin}/d/${r[1]}`);
      const q = url.searchParams;
      const reader = frameKeyed.check(q.get('ft'), { doc: r[1], view: viewOf({ rev: q.get('rev'), preview: q.get('preview'), items: q.get('items'), look: q.get('look') }) });
      const d = reader && !store.isSuspended(reader) ? engine.doc(r[1]) : null;
      if (!d || !engine.canRead(d, reader)) return send(res, 404, { error: 'no such document, or the frame address has ended' });
      return documentFrame(req, res, url, d, appOrigin, lookFrom(q.get('look'))); // the look is part of the token's view, so only the one the app chose is honoured
    }
    if ((r = /^\/s\/([\w-]{20,64})\/frame$/.exec(url.pathname))) {
      if (!rate.ok(`link:${addressKey(req.headers['x-forwarded-for'])}`, 120, 60_000)) return send(res, 429, { error: 'too many requests, try again in a minute' });
      const d = settings.publicLinks ? engine.byLink(r[1]) : null;
      if (!d) return send(res, 404, { error: 'this link does not work, or is no longer shared' });
      return framed(req) ? frameOut(req, res, d.html, { look: lookFrom(url.searchParams.get('look')) }, appOrigin) : redirect(res, `${appOrigin}/s/${r[1]}`);
    }
    return toApp();
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://x');
    // HEAD asks for the headers GET would answer (RFC 9110, 9.3.2), and the routes below are written for GET, so a HEAD request is routed as GET.
    // No page is sent: Node marks a response bodiless when it creates it for a HEAD request, before this runs. The access log keeps the method sent.
    // The sign-in system keeps the method it was sent, so a HEAD request, such as a mail scanner's, never uses up a sign-in link.
    if (req.method === 'HEAD' && !url.pathname.startsWith('/api/auth/')) req.method = 'GET';
    // The frame domain answers its own few paths, whoever asks, and sends everything else to the app.
    if (frame && String(req.headers.host ?? '').toLowerCase() === frame.host) return frameSiteRoute(req, res, url);
    // Local mode checks no password, so it only answers to loopback names (stops DNS rebinding from a web page).
    if (auth.local) {
      let h = null; try { h = new URL(`http://${req.headers.host}`).hostname; } catch { /* malformed */ }
      if (!isLoopback(h)) return send(res, 421, { error: 'this server only answers on this machine' });
      if (req.method === 'GET' && `http://${req.headers.host}` !== auth.url && !url.pathname.startsWith('/api/') && url.pathname !== '/health') return redirect(res, auth.url + url.pathname + url.search);
    }
    const m = (re) => re.exec(url.pathname);
    let r;
    engine.syncExternal(); // the admin tool writes from another process

    const ip = addressKey(req.headers['x-forwarded-for']);
    if (req.method === 'GET' && url.pathname === '/health') return store.ping() ? send(res, 200, { ok: true }) : send(res, 500, { ok: false });
    if (req.method === 'GET' && url.pathname === '/metrics') return metrics(req, res);
    // The look's files: found by their exact path in a fixed list, never by joining a path to a folder.
    if (req.method === 'GET' && url.pathname.startsWith('/assets/')) return sendAsset(res, url.pathname);
    // Only the front page may be indexed: every other page and answer carries noindex (see send), and robots.txt asks crawlers to stop there.
    if (req.method === 'GET' && url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nAllow: /$\nDisallow: /\n', 'text/plain');
    if (req.method === 'GET' && url.pathname === '/.well-known/security.txt' && settings.securityContact) {
      return send(res, 200, securityTxt({ contact: settings.securityContact, url: auth.url }), 'text/plain', { 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' });
    }
    if (req.method === 'GET' && url.pathname === '/legal-notice') return redirect(res, '/legal');
    if (req.method === 'GET' && (r = m(/^\/(terms|privacy|legal)$/))) {
      if (!legal) return send(res, 404, { error: 'not found' });
      return sendPage(res, (o) => renderLegal(fs.readFileSync(path.join(LEGAL_DIR, `${r[1] === 'legal' ? 'notice' : r[1]}.html`), 'utf8'), { ...legal, version: TERMS_VERSION, ...o }));
    }
    // The emailed link opens a page that asks for a password; opening it uses nothing up, so a mail scanner that follows links does no harm.
    if (req.method === 'GET' && url.pathname === '/login/link') {
      const token = url.searchParams.get('token') ?? '';
      const link = auth.linkInfo(token);
      const shown = link && { ...link, known: !!(await auth.findByEmail(link.email)) };
      return sendPage(res, (o) => renderLinkPassword(shown, { token, ...o }));
    }
    if (url.pathname.startsWith('/api/auth/')) {
      if (req.method !== 'GET' && crossSite(req)) return send(res, 403, { error: 'cross-site request refused' });
      sealAuthAnswer(res);
      return auth.handler(req, res);
    }

    // A share link: read-only, for anyone who holds it. A dead link looks like one that never existed.
    if ((r = m(/^\/s\/([\w-]{20,64})(\/report|\/frame)?$/))) {
      if (!auth.local && !rate.ok(`link:${ip}`, 120, 60_000)) return send(res, 429, { error: 'too many requests, try again in a minute' });
      const d = settings.publicLinks ? engine.byLink(r[1]) : null;
      if (!d) return send(res, 404, { error: 'this link does not work, or is no longer shared' });
      if (req.method === 'GET' && !r[2]) return sendPage(res, (o) => renderShared(d, { token: r[1], legal: !!legal, ...o }), { frames: true });
      if (req.method === 'GET' && r[2] === '/frame') {
        if (frame) return send(res, 403, { error: 'this address no longer serves frames' }); // with a frame domain the app's own address never serves one: a frame here would share the app page's site
        return framed(req) ? frameOut(req, res, d.html, { look: lookFrom(url.searchParams.get('look')) }) : redirect(res, `/s/${r[1]}`);
      }
      if (req.method === 'POST' && r[2] === '/report') {
        if (crossSite(req)) return send(res, 403, { error: 'cross-site request refused' });
        if (!rate.ok(`report:${ip}`, 5, 3_600_000)) return send(res, 429, { error: 'too many reports from here' });
        const b = await readBody(req);
        fileReport(d, String(b.reason ?? '').slice(0, 1000), 'Someone with the read-only link');
        return send(res, 201, { ok: true });
      }
    }

    // With a frame domain the app's own address never serves a document's frame (the link's frame is refused above): a frame here would share the app page's site.
    if (frame && req.method === 'GET' && /^\/frame\/\w+$/.test(url.pathname)) return send(res, 403, { error: 'this address no longer serves frames' });

    const who = await whoIs(req);
    const user = who?.id;
    // Where a request comes from is decided here, from how it signed in, and never from anything the request says about itself.
    // A request with an Authorization header is a terminal's, whatever the header holds; a personal token is a terminal too (auth.user says so).
    const terminal = !!req.headers.authorization || !!who?.terminal;
    const agent = who?.agent ?? null;
    // A token's end is told on every answer it gets, so that pherc can warn before it stops working.
    if (who?.token) res.setHeader('herc-token-ends', new Date(who.token.ends).toISOString());
    const channel = agent ?? (terminal ? 'pherc' : 'browser');
    return engine.inChannel(channel, async () => {
    const toLogin = () => redirect(res, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
    if (req.method === 'GET' && url.pathname === '/login') return who ? redirect(res, '/') : sendPage(res, (o) => renderLogin(auth.methods, { legal: !!legal, terms: TERMS_VERSION, ...o }), { captcha: !!auth.methods.captcha });
    // Hosted with open sign-up: a signed-out visitor sees what this is and how to get an account, not a redirect to a sign-in form.
    if (!who && signupOpen && req.method === 'GET' && url.pathname === '/') return sendPage(res, (o) => renderFront(auth.methods, { legal: !!legal, terms: TERMS_VERSION, ...o }), { captcha: !!auth.methods.captcha, indexable: true });
    if (req.method === 'GET' && url.pathname === '/device') return who ? sendPage(res, (o) => renderDevice(who, { ends: auth.now() + auth.tokens.days.default * 86_400_000, ...o })) : toLogin();
    if (!who) return req.method === 'GET' && !url.pathname.startsWith('/api/') ? toLogin() : send(res, 401, { error: 'sign in first' });
    // Documents made and text uploaded, per person and per caller address, so that one script cannot fill the server.
    const withinUploads = (bytes, { create }) => {
      if (!signupOpen) return true;
      const r = settings.rates, h = 3_600_000;
      return [[`up-user:${user}`, r.bytesPerUser, bytes], [`up-ip:${ip}`, r.bytesPerIp, bytes], ...(create ? [[`new-user:${user}`, r.createPerUser, 1], [`new-ip:${ip}`, r.createPerIp, 1]] : [])]
        .map(([key, max, cost]) => rate.ok(key, max, h, cost)).every(Boolean);
    };
    const tooMuch = () => send(res, 429, { error: 'too many documents or too much text sent in the last hour, try again later' });
    if (!auth.local && !rate.ok(`${req.method === 'GET' ? 'r' : 'w'}:${user}`, req.method === 'GET' ? 600 : 120, 60_000)) return send(res, 429, { error: 'too many requests, try again in a minute' });
    if (req.method !== 'GET') {
      if (crossSite(req)) return send(res, 403, { error: 'cross-site request refused' });
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'send application/json' });
    }
    // Approving is a person's act, made in the browser. A terminal, the local key and an agent may ask, never decide (docs/agent/decisions/0018).
    const inBrowser = (docId) => send(res, 403, { error: 'do this in the browser', reason: 'browser', ...(docId ? { open: `${auth.url}/d/${docId}` } : {}) });
    const alone = (d) => Object.keys(d.members).every((id) => id === user) && !store.listInvites(d.id).length && !d.props.company && !d.props.link;
    // A token ends its own life here, whatever its kind: even a read token may be put away by the terminal that holds it.
    if (req.method === 'POST' && url.pathname === '/api/tokens/self/revoke') {
      if (!who.token) return send(res, 403, { error: 'only a token can revoke itself' });
      return send(res, 200, { ok: auth.revokeOwn(user, who.token.id) });
    }
    if (who.token?.kind === 'read') {
      // A read token reads: GET, and not the settings of who may open a page (they hold the read-only link).
      if (req.method !== 'GET' || /^\/api\/docs\/\w+\/access$/.test(url.pathname)) return send(res, 403, { error: 'a read token cannot do this', kind: 'read' });
    }
    if (agent) {
      // An agent reads, comments, replies, proposes and creates pages. Anything else is refused, whatever the route.
      const may = req.method === 'GET' ? !/^\/api\/docs\/\w+\/access$/.test(url.pathname)
        : /^\/api\/docs(\/upload)?$/.test(url.pathname) || /^\/api\/docs\/\w+\/(comments|proposals|edit|rewrite)$/.test(url.pathname) || /^\/api\/proposals\/\w+\/(reject|refresh)$/.test(url.pathname);
      if (!may) return send(res, 403, { error: 'an agent sign-in cannot do this', agent });
    }
    // Tokens are made, listed and revoked in the browser by the person, never by a token, the local key or a terminal.
    if (url.pathname === '/api/tokens' || url.pathname.startsWith('/api/tokens/')) {
      if (who.key || terminal) return send(res, 403, { error: 'do this in the browser, signed in to an account' });
      if (req.method === 'GET' && url.pathname === '/api/tokens') return send(res, 200, { tokens: auth.tokens.list(user), fresh: auth.tokens.fresh(who), hasPassword: auth.methods.password && (await auth.hasPassword(user)), days: auth.tokens.days });
      if (req.method === 'POST' && url.pathname === '/api/tokens') {
        const out = await auth.tokens.create(who, await readBody(req));
        return send(res, out.ok ? 201 : out.reason === 'paused' ? 429 : out.reason === 'forbidden' ? 403 : out.reason === 'quota' ? 409 : 400, out);
      }
      if (req.method === 'POST' && url.pathname === '/api/tokens/revoke-all') return send(res, 200, { ok: true, revoked: auth.tokens.revokeAll(user) });
      if ((r = m(/^\/api\/tokens\/([\w-]+)\/revoke$/)) && req.method === 'POST') return auth.tokens.revoke(user, r[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such token' });
      return send(res, 404, { error: 'not found' });
    }
    if (req.method === 'GET' && url.pathname === '/account') { const hasPassword = auth.methods.password && (await auth.hasPassword(user)); return sendPage(res, (o) => renderAccount(who, { password: auth.methods.password, hasPassword, link: auth.methods.link, deletable: !terminal && !auth.local, tokens: !terminal, nameFields: who.key ? null : auth.nameFields(user), ...o })); }
    // How the person appears to others (decision 0033). A browser session or a full token may save it; the local key may act as anyone, so it may not.
    if (req.method === 'POST' && url.pathname === '/api/account/name') {
      if (who.key) return send(res, 403, { error: 'do this in the browser, signed in to an account' });
      const taken = new Set([...store.agentIds(), ...auth.agentTokenNames()].map((n) => String(n).toLowerCase()));
      const out = await auth.setName(user, await readBody(req), { reserved: (n) => taken.has(n) });
      if (out.ok) store.setDisplayName(user, out.name);
      return send(res, out.ok ? 200 : out.reason === 'taken' ? 409 : 400, out.ok ? { ok: true, first: out.first, last: out.last, username: out.username, show: out.show, name: out.name } : { ok: false, reason: out.reason, field: out.field, error: out.message, message: out.message });
    }
    if (req.method === 'POST' && url.pathname === '/api/account/delete') {
      if (terminal || auth.local) return send(res, 403, { error: 'do this in the browser, signed in to an account' });
      const b = await readBody(req);
      const expected = who.email ?? who.name;
      if (String(b.confirm ?? '').trim().toLowerCase() !== String(expected).toLowerCase()) return send(res, 400, { error: `type ${expected} to delete your account` });
      const out = await eraseAccount({ engine, store, auth, user, email: who.email });
      return send(res, 200, { ok: true, hidden: out.hidden.length });
    }
    // A first password is chosen through the emailed link, which proves the mailbox: the signed-in person asks for it here, with no captcha to solve.
    if (req.method === 'POST' && url.pathname === '/api/account/password-link') {
      if (who.key || terminal || !who.email) return send(res, 403, { error: 'do this in the browser' });
      const out = await auth.requestLink(who.email, ip ?? 'unknown');
      return send(res, out.ok ? 200 : out.status, out.ok ? { ok: true } : { error: out.message, message: out.message });
    }
    if (req.method === 'POST' && url.pathname === '/api/account/password') {
      if (who.key || terminal) return send(res, 403, { error: 'do this in the browser' });
      const b = await readBody(req);
      const out = await auth.setPassword(who, b);
      return send(res, out.ok ? 200 : out.reason === 'paused' ? 429 : out.reason === 'forbidden' ? 403 : 400, out);
    }
    const wsCode = (out) => (out.ok ? 200 : { forbidden: 403, invalid: 400, quota: 413 }[out.reason] ?? 409);
    const wsMissing = () => send(res, 404, { error: 'no such workspace' });
    const invitations = () => { const p = workspaces.pending(user, who.email); const n = names(p.map((x) => x.by).filter(Boolean)); return p.map((x) => ({ ...x, byName: x.by ? n[x.by] : null })); };
    if (req.method === 'GET' && url.pathname === '/api/workspaces/invitations') return send(res, 200, invitations());
    if (req.method === 'POST' && (url.pathname === '/api/workspaces/invitations/accept' || url.pathname === '/api/workspaces/invitations/decline')) {
      // Joining is the person's own act: never a terminal's, the machine key's or an agent's.
      if (who.key || terminal || agent) return send(res, 403, { error: 'do this in the browser' });
      const b = await readBody(req);
      const out = url.pathname.endsWith('accept') ? workspaces.accept(user, who.email, String(b.workspace ?? '')) : workspaces.decline(user, who.email, String(b.workspace ?? ''));
      return send(res, wsCode(out), out);
    }
    if (req.method === 'GET' && url.pathname === '/workspaces') {
      const list = workspaces.list(user);
      const id = url.searchParams.get('w') ?? list[0]?.id;
      return sendPage(res, (o) => renderWorkspaces({ list, current: id ? workspaces.view(id, user) : null, mode: settings.mode, invitations: invitations() }, who, { ...o }));
    }
    if (url.pathname === '/api/workspaces') {
      if (req.method === 'GET') return send(res, 200, workspaces.list(user));
      const b = await readBody(req);
      const out = workspaces.create(b.name, user);
      return send(res, out.ok ? 201 : wsCode(out), out);
    }
    if ((r = m(/^\/api\/workspaces\/(\w+)(?:\/(\w+))?(?:\/(\w+))?$/))) {
      const [, ws, sub, act] = r;
      const view = workspaces.view(ws, user);
      if (!view) return wsMissing();
      if (req.method === 'GET' && !sub) return send(res, 200, { ...view, usage: store.usage(ws), limits: settings.limits });
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
      const b = await readBody(req);
      let out;
      if (!sub) out = workspaces.update(ws, { name: b.name, joinDomain: b.joinDomain }, user, who.email);
      else if (sub === 'members' && !act) {
        const email = String(b.user ?? '').trim().toLowerCase();
        const byId = view.members.find((x) => x.id === b.user);
        if (byId) out = workspaces.add(ws, { user: byId.id, role: b.role }, user);
        else if (!isEmail(email)) return send(res, 400, { error: 'add people by email address' });
        else if (!auth.allowed(email)) return send(res, 400, { error: 'this email domain is not allowed here' });
        else out = workspaces.add(ws, { email, role: b.role }, user);
      } else if (sub === 'members' && act === 'restore') out = workspaces.restore(ws, { user: String(b.user ?? '') }, user);
      else if (sub === 'members' && act === 'remove') out = workspaces.remove(ws, b.invite ? { invite: Number(b.invite) } : { user: String(b.user ?? '') }, user);
      else return send(res, 404, { error: 'not found' });
      return send(res, wsCode(out), out);
    }
    const inbox = (all) => {
      const list = engine.notifications(user, { unread: !all }); const n = names(list.map((x) => x.actor));
      return list.map((x) => ({ ...x, actorName: n[x.actor] }));
    };
    const collections = () => [...new Set(mine().map((d) => d.collection).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const find = (q) => searchDocs(store, mine(), q);
    const mine = () => engine.listDocs(user);
    const readable = (id) => { const d = engine.doc(id); return d && engine.canRead(d, user) ? d : null; };

    if (req.method === 'GET' && url.pathname === '/api/me') return send(res, 200, { id: user, name: who.name, email: who.email ?? null, db: store.dbId(), channel, agent, token: who.token ? { kind: who.token.kind, name: who.token.name, ends: new Date(who.token.ends).toISOString() } : null });
    if (req.method === 'GET' && url.pathname === '/') {
      const q = url.searchParams.get('q') ?? '';
      return sendPage(res, (o) => renderIndex({ docs: find(q).map((x) => ({ ...x, bg: shownBackground(engine.doc(x.id), o.look) })), q, templates: templates.map(({ id, title }) => ({ id, title })), notifications: inbox(false), workspaces: workspaces.list(user), invitations: invitations() }, who, { legal: !!legal, ...o }), { frames: true }); // Home may frame our own sealed frame address (the frame domain's when set): a tile opens the viewer in this page
    }
    if (req.method === 'GET' && (r = m(/^\/d\/(\w+)$/))) {
      const d = readable(r[1]);
      if (d) engine.markRead(user, d.id);
      return d ? sendPage(res, (o) => renderDoc(d, who, { role: engine.roleOf(d, user), unread: inbox(false).length, ...o }), { frames: true }) : send(res, 404, { error: 'no such document, or it has not been shared with you' });
    }

    // The document itself: the head, an older revision (?rev=) or a proposal as it would look (?preview=&items=).
    if (req.method === 'GET' && (r = m(/^\/frame\/(\w+)$/))) {
      if (!framed(req)) return redirect(res, `/d/${r[1]}`);
      const d = readable(r[1]);
      if (!d) return send(res, 404, { error: 'no such document, or it has not been shared with you' });
      return documentFrame(req, res, url, d, null, lookFromCookie(req.headers.cookie)); // the browser's one choice
    }

    if (req.method === 'GET' && url.pathname === '/api/docs') return send(res, 200, find(url.searchParams.get('q')));
    if (req.method === 'GET' && url.pathname === '/api/templates') return send(res, 200, templates.map(({ id, title }) => ({ id, title })));
    if (req.method === 'GET' && url.pathname === '/api/notifications') return send(res, 200, inbox(url.searchParams.get('all') === '1'));
    if (req.method === 'POST' && url.pathname === '/api/notifications/read') { const b = await readBody(req); return send(res, 200, engine.markRead(user, b.doc ? String(b.doc) : null)); }
    if (req.method === 'POST' && url.pathname === '/api/docs') {
      const b = await readBody(req);
      const t = b.template ? templates.find((x) => x.id === b.template) : null;
      if (b.template && !t) return send(res, 400, { error: `no template called ${b.template}` });
      const html = t ? t.html : b.html;
      if (typeof html !== 'string' || !html.trim()) return send(res, 400, { error: 'html is required' });
      if (typeof b.collection === 'string' && b.collection.trim().length > 80) return send(res, 400, { error: 'a collection name has at most 80 characters' });
      if (!withinUploads(Buffer.byteLength(html), { create: true })) return tooMuch();
      const workspaceId = b.workspace ? String(b.workspace) : workspaces.home(user);
      if (b.workspace && !store.workspaceRole(workspaceId, user)) return wsMissing();
      const d = engine.createDoc({ title: String(b.title || t?.title || 'Untitled'), html, owner: user, workspaceId });
      if (typeof b.collection === 'string' && b.collection.trim()) engine.setCollection(d.id, b.collection, user);
      return send(res, 201, docSummary(d, user));
    }
    // A page added from the browser: the same creation, size limit, quotas and hourly upload limits as POST /api/docs, one file per request.
    if (req.method === 'POST' && url.pathname === '/api/docs/upload') {
      const b = await readBody(req);
      const filename = String(b.filename ?? '').slice(0, 255);
      if (!isHtmlName(filename)) return send(res, 415, { error: `${filename || 'This file'} is not an HTML page. Only .html and .htm files can be added.` });
      if (typeof b.html !== 'string' || !b.html.trim()) return send(res, 400, { error: `${filename} is empty.` });
      if (looksBinary(b.html)) return send(res, 415, { error: `${filename} is not text, so it cannot be an HTML page.` });
      if (!withinUploads(Buffer.byteLength(b.html), { create: true })) return tooMuch();
      const workspaceId = b.workspace ? String(b.workspace) : workspaces.home(user);
      if (b.workspace && !store.workspaceRole(workspaceId, user)) return wsMissing();
      const seen = inspect(b.html, filename);
      const d = engine.createDoc({ title: seen.title, html: b.html, owner: user, workspaceId });
      return send(res, 201, { ...docSummary(d, user), external: seen.external, more: seen.more });
    }
    if ((r = m(/^\/api\/docs\/(\w+)(?:\/(\w+))?(?:\/(\w+))?(?:\/(\w+))?$/))) {
      const d = readable(r[1]);
      if (!d) return send(res, 404, { error: 'no such document' });
      const [, , sub, a3, a4] = r;
      if (sub === 'comments' && a3 && store.getComment(a3)?.docId !== d.id) return send(res, 404, { error: 'no such comment' });
      if (req.method === 'POST' && sub === 'report' && !a3) {
        if (!rate.ok(`report:${ip}`, 5, 3_600_000) || !rate.ok(`report-user:${user}`, 5, 3_600_000)) return send(res, 429, { error: 'too many reports from here' });
        fileReport(d, String((await readBody(req)).reason ?? '').slice(0, 1000), `${who.email ?? who.name} (signed in)`);
        return send(res, 201, { ok: true });
      }
      const code = (out) => (out.ok ? 200 : out.reason === 'forbidden' ? 403 : out.reason === 'invalid' ? 400 : out.reason === 'quota' ? 413 : 409);
      const reply = (out, okCode = 200) => send(res, out.ok ? okCode : code(out), out);
      // An agent's push to a page that others can see is a suggestion: 202, with the proposal to review.
      const proposed = (out) => send(res, out.ok ? 202 : code(out), out.ok ? { ok: true, proposed: true, proposal: proposalView(out.proposal) } : out);
      if (req.method === 'GET' && !sub) return send(res, 200, { ...docSummary(d, user), html: d.html, meta: d.meta, policy: d.policy });
      // What the viewer needs to open this document in place from Home: its title, its page background (the server's reading) and whether it carries scripts.
      if (req.method === 'GET' && sub === 'look' && !a3) return send(res, 200, { title: d.title, rev: d.rev, bg: shownBackground(d, lookFromCookie(req.headers.cookie)), scripts: hasScripts(d.html) });
      // The frame's address on the frame domain, with a frame token for this reader and this view; 404 where frames stay on the app's own address.
      // The frame there gets no cookie, so the browser's look (the herc_look cookie, which this request carries) goes into the address and the token's view.
      if (req.method === 'POST' && sub === 'frame' && !a3) {
        if (!frame) return send(res, 404, { error: 'frames are served from this address' });
        const b = await readBody(req);
        const pick = (k, re) => (b[k] === undefined ? null : re.test(String(b[k])) ? String(b[k]) : false);
        const v = { rev: pick('rev', /^\d{1,9}$/), preview: pick('preview', /^\w{1,40}$/), items: pick('items', /^[\d,]{0,200}$/), head: pick('head', /^\d{1,9}$/), look: lookFromCookie(req.headers.cookie) };
        if (Object.values(v).includes(false)) return send(res, 400, { error: 'rev, preview, items and head are numbers or ids' });
        const query = new URLSearchParams(Object.entries(v).filter(([, x]) => x !== null));
        query.set('ft', frameKeyed.mint({ doc: d.id, view: viewOf(v), reader: user }));
        return send(res, 200, { url: `${frame.origin}/frame/${d.id}?${query}` });
      }
      if (req.method === 'GET' && sub === 'history') return send(res, 200, engine.history(d.id));
      if (req.method === 'GET' && sub === 'rev' && a3) { const h = engine.at(d.id, Number(a3)); return h ? send(res, 200, h, 'text/plain') : send(res, 404, { error: 'no such revision' }); }
      if (req.method === 'GET' && sub === 'revision' && a3) { const v = engine.revision(d.id, Number(a3)); return v ? send(res, 200, v) : send(res, 404, { error: 'no such revision' }); }
      if (req.method === 'GET' && sub === 'audit') return send(res, 200, engine.auditLog(d.id, { limit: Number(url.searchParams.get('limit') ?? 200), after: Number(url.searchParams.get('after') ?? 0) }));
      if (req.method === 'GET' && sub === 'verify') return send(res, 200, engine.verify(d.id));
      if (req.method === 'GET' && sub === 'tombstones') return send(res, 200, engine.tombstones(d.id));
      if (req.method === 'GET' && sub === 'comments') return send(res, 200, engine.listComments(d.id, { includeResolved: url.searchParams.get('resolved') !== '0' }));
      if (req.method === 'GET' && sub === 'proposals') return send(res, 200, engine.listProposals(d.id, url.searchParams.get('status') ?? 'open').map((p) => proposalView(p, { full: false })));
      if (req.method === 'GET' && sub === 'names') {
        const ps = engine.listProposals(d.id, null);
        return send(res, 200, names([...Object.keys(d.members), ...engine.history(d.id).map((x) => x.author), ...store.listComments(d.id).map((c) => c.author), ...ps.flatMap((p) => [p.author, p.requester]), ...store.auditActors(d.id)]));
      }
      if (req.method === 'GET' && sub === 'members') return send(res, 200, await memberView(d, user, collections(), agent || who.token?.kind === 'read'));
      if (req.method === 'GET' && sub === 'people') return send(res, 200, engine.people(d.id, user));
      // Varro's state on this page for its readers: thread ids only (3.5). Read tokens may read it; nothing else here changes anything.
      if (req.method === 'GET' && sub === 'varro' && !a3) return send(res, 200, engine.varro ? engine.varro.state(d.id, user) : { canCall: false, canStart: false, working: [], waiting: [], asked: [], pausedUntil: null });
      // The press that starts Varro (3.5): the browser only, never a token, a terminal or an agent, since it spends on its people's behalf.
      if (req.method === 'POST' && sub === 'varro' && a3 === 'start') {
        if (terminal || agent) return inBrowser(d.id);
        return reply(engine.varro ? engine.varro.start(d.id, user) : { ok: false, reason: 'invalid', message: 'Varro is not on for this page.' });
      }
      if (sub === 'access') {
        if (engine.roleOf(d, user) !== 'owner') return send(res, 403, { ok: false, reason: 'forbidden' });
        if (req.method === 'GET') return send(res, 200, { company: d.props.company, link: linkUrl(d.props.link) });
        const b = await readBody(req);
        if (b.link && !settings.publicLinks) return send(res, 403, { ok: false, reason: 'forbidden', message: 'read-only links are turned off on this server' });
        const out = engine.setAccess(d.id, { company: b.company, link: b.link }, user);
        return reply(out.ok ? { ...out, link: linkUrl(out.link) } : out);
      }
      if (req.method === 'POST' && sub === 'workspace') { const b = await readBody(req); return reply(engine.moveDoc(d.id, String(b.workspace ?? ''), user)); }
      if (req.method === 'POST' && sub === 'collection') { const b = await readBody(req); return reply(engine.setCollection(d.id, typeof b.name === 'string' ? b.name : null, user)); }
      if (req.method === 'POST' && sub === 'members' && !a3) { // {user: email or id, role, agent}
        const b = await readBody(req);
        let id = String(b.user ?? '').trim();
        if (!Object.hasOwn(ROLE_RANK, b.role)) return send(res, 400, { ok: false, reason: 'invalid', message: 'a valid role is required' }); // checked before the account lookup, so the answer never depends on it
        if (id.includes('@')) {
          const email = id.toLowerCase();
          if (!isEmail(email)) return send(res, 400, { error: 'not a valid email address' });
          if (!auth.allowed(email)) return send(res, 400, { error: 'this email domain is not allowed here' });
          const u = await auth.findByEmail(email);
          if (!u) { const o = engine.invite(d.id, email, b.role, user); return reply(o.ok ? { ok: true } : o); } // the same answer as for an address with an account
          id = u.id;
          store.ensureUser(id, { at: engine.now() }); store.setDisplayName(id, u.name);
        } else if (!b.agent && !d.members[id] && !who.key) return send(res, 400, { error: 'add people by email address' });
        else if (b.agent && (await auth.findById(id))) return send(res, 400, { error: 'that is a person, not an agent' });
        return reply(engine.setMember(d.id, id, b.role, { agent: b.agent ?? !!d.members[id]?.agent, by: user }));
      }
      if (req.method === 'POST' && sub === 'members' && a3 === 'remove') {
        const b = await readBody(req);
        return reply(b.invite ? engine.cancelInvite(d.id, Number(b.invite), user) : engine.removeMember(d.id, String(b.user ?? ''), user));
      }
      if (req.method === 'POST' && sub === 'proposals') {
        const b = await readBody(req);
        // A proposal on a thread that already has an open one revises it; an agent may amend only a proposal it opened itself.
        const open = agent && b.threadId ? engine.listProposals(d.id).find((x) => x.threadId === b.threadId) : null;
        if (open && !(open.author === user && open.channel === agent)) return send(res, 403, { error: 'an agent may only revise a proposal it opened itself', agent });
        const out = engine.propose({ docId: d.id, author: user, requester: (who.key && b.requester) || user, threadId: b.threadId ?? null, kind: b.kind ?? null, intent: b.intent || '', ops: b.ops, unit: b.unit ?? null, items: b.items ?? null });
        return send(res, out.ok ? 201 : code(out), out.ok ? { ...out, proposal: proposalView(out.proposal) } : out);
      }
      if (req.method === 'POST' && sub === 'edit') {
        const b = await readBody(req);
        if (agent && !alone(d)) return proposed(engine.propose({ docId: d.id, author: user, intent: `Edit by ${agent}`, ops: b.ops }));
        return reply(engine.directEdit({ docId: d.id, user, ops: b.ops }));
      }
      if (req.method === 'POST' && sub === 'rewrite') { // herc push <file> --doc <id>: a new version of an existing document
        const b = await readBody(req);
        if (typeof b.html !== 'string' || !b.html.trim()) return send(res, 400, { error: 'html is required' });
        if (b.baseRev != null && !Number.isInteger(b.baseRev)) return send(res, 400, { error: 'baseRev must be a whole number' });
        if (!withinUploads(Buffer.byteLength(b.html), { create: false })) return tooMuch();
        if (agent && !alone(d)) return proposed(engine.propose({ docId: d.id, author: user, intent: `New version pushed by ${agent}`, ops: [{ op: 'rewrite', html: b.html }] }));
        return reply(engine.directEdit({ docId: d.id, user, ops: [{ op: 'rewrite', html: b.html }], baseRev: b.baseRev ?? null }));
      }
      // Deleting a page is a person's act, made in the browser: no token of any kind, no Authorization header and no local key (decision 0028 item 6).
      if (req.method === 'POST' && sub === 'delete') { if (terminal || agent) return inBrowser(d.id); const b = await readBody(req); return reply(engine.deleteDoc(d.id, user, { title: b.title })); }
      if (req.method === 'POST' && sub === 'restore') { const b = await readBody(req); return reply(engine.restoreRevision(d.id, Number(b.rev), user)); }
      if (req.method === 'POST' && sub === 'revert') { const b = await readBody(req); return reply(engine.revertRevision(d.id, Number(b.rev), user, { apply: !!b.apply })); }
      if (req.method === 'POST' && sub === 'comments' && !a3) {
        const b = await readBody(req);
        return reply(engine.addComment({ docId: d.id, user, body: b.body, blockId: b.blockId ?? null, quote: b.quote ?? null, range: b.range ?? null, threadId: b.threadId ?? null, people: ids(b.people) }), 201);
      }
      if (req.method === 'POST' && sub === 'comments' && a3 && a4 === 'edit') { const b = await readBody(req); return reply(engine.editComment(a3, user, b.body, ids(b.people))); }
      if (req.method === 'POST' && sub === 'comments' && a3 && a4 === 'delete') return reply(engine.deleteComment(a3, user));
      if (req.method === 'POST' && sub === 'comments' && a3 && (a4 === 'resolve' || a4 === 'reopen')) return terminal ? inBrowser(d.id) : reply(engine.resolveThread(a3, user, a4 === 'resolve', { undo: a4 === 'reopen' && (await readBody(req)).undo === true }));
    }

    if ((r = m(/^\/api\/proposals\/(\w+)(?:\/(\w+))?$/))) {
      const p = engine.proposal(r[1]);
      if (!p || !readable(p.docId)) return send(res, 404, { error: 'no such proposal' });
      const act = r[2];
      if (req.method === 'GET' && !act) return send(res, 200, proposalView(p));
      if (req.method === 'GET' && act === 'code') {
        const k = Number(url.searchParams.get('item') ?? 0);
        const out = engine.itemCode(p.id, k);
        return send(res, out.ok ? 200 : 409, out);
      }
      if (req.method === 'GET' && act === 'preview') {
        const items = url.searchParams.get('items');
        const out = engine.preview(p.id, { items: items ? items.split(',').map(Number) : undefined });
        return send(res, out.ok ? 200 : 409, out);
      }
      if (req.method === 'POST' && act === 'accept') {
        if (terminal) return inBrowser(p.docId);
        const b = await readBody(req);
        const out = engine.accept(p.id, user, { seenVersion: b.seenVersion, items: b.items ?? null });
        return send(res, out.ok ? 200 : out.reason === 'forbidden' ? 403 : 409, out);
      }
      if (req.method === 'POST' && act === 'reject') {
        // Withdrawing is the one way to close a proposal from a terminal, and only the one you opened (an agent: the one it opened).
        if (terminal && !(p.author === user && (!agent || p.channel === agent))) return inBrowser(p.docId);
        const b = await readBody(req);
        const out = engine.reject(p.id, user, b.reason || '');
        return send(res, out.ok ? 200 : 403, out);
      }
      if (req.method === 'POST' && act === 'refresh' && !['commenter', 'editor', 'owner'].includes(engine.roleOf(engine.doc(p.docId), user))) return send(res, 403, { error: 'forbidden' });
      if (req.method === 'POST' && act === 'refresh') return send(res, 200, await engine.refresh(p.id));
    }
    return send(res, 404, { error: 'not found' });
    });
  }

  /** Prometheus text format, only with the token; without one the address does not exist. */
  function metrics(req, res) {
    const given = Buffer.from(req.headers.authorization ?? ''); const want = Buffer.from(`Bearer ${settings.metricsToken}`);
    if (!settings.metricsToken || given.length !== want.length || !timingSafeEqual(given, want)) return send(res, 404, { error: 'not found' });
    const c = store.counts();
    const lines = [
      ...Object.entries(stats.requests).map(([k, v]) => `herculaneum_http_requests_total{status="${k}"} ${v}`),
      `herculaneum_http_request_seconds_total ${stats.seconds.toFixed(3)}`,
      ...Object.entries(c).map(([k, v]) => `herculaneum_${k} ${v}`),
      `herculaneum_uptime_seconds ${Math.round((Date.now() - stats.started) / 1000)}`,
      `process_resident_memory_bytes ${process.memoryUsage().rss}`,
    ];
    return send(res, 200, `${lines.join('\n')}\n`, 'text/plain');
  }

  return (req, res) => {
    const start = performance.now();
    const method = req.method;
    // The caller's address: what the proxy in front of us added last, or the connection itself. Never what a client claims.
    const forwarded = settings.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() : '';
    req.headers['x-forwarded-for'] = forwarded || req.socket.remoteAddress || 'unknown';
    if (https) res.setHeader('strict-transport-security', 'max-age=31536000');
    res.on('finish', () => {
      const seconds = (performance.now() - start) / 1000;
      const k = `${Math.floor(res.statusCode / 100)}xx`;
      stats.requests[k] = (stats.requests[k] ?? 0) + 1; stats.seconds += seconds;
      // Share links and sign-in tokens are secrets: they stay out of the log.
      if (settings.accessLog && req.url !== '/health') console.log(JSON.stringify({ at: new Date().toISOString(), method, path: req.url.split('?')[0].replace(/^\/s\/[^/]+/, '/s/…'), status: res.statusCode, ms: Math.round(seconds * 1000) }));
    });
    route(req, res).catch((e) => {
      if (res.headersSent) return res.end();
      if (e instanceof OpError) return send(res, e.code === 'quota' || e.code === 'too_large' ? 413 : 400, { error: e.message, code: e.code });
      console.error(e);
      send(res, 500, { error: 'internal error' });
    }).finally(() => engine.trim());
  };
}

export async function startServer({ dbFile = ':memory:', legacyFile = null, dataDir = null, host = '127.0.0.1', port = 4180, regenerator = null, commentResponder = null, config = authConfig({}), settings = serverSettings({}), mailer = null, now = () => Date.now(), geckoFrom = undefined, varroHarness = null, varroEnv = null } = {}) {
  if (config.local && !isLoopback(host)) throw new Error(`Refusing to listen on ${host} without a sign-in method: set GOOGLE_CLIENT_ID or OIDC_ISSUER first.`);
  // Listen first (port 0 picks a free port, and the public address depends on it), answer once sign-in is ready.
  let handler = (req, res) => send(res, 503, { error: 'starting' });
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  try {
    const actual = server.address().port;
    const engine = new Engine({ store: openStore(dbFile, { legacyFile }), regenerator, commentResponder, cacheBytes: settings.cacheBytes });
    const { store } = engine;
    // Varro, the built-in agent: on only with a harness (tests pass one; the entry point passes the environment, where the key is read and nowhere else).
    const harness = varroHarness ?? (varroEnv ? harnessFromEnv({ store, env: varroEnv, fullText: !!config.local && varroEnv.HERC_VARRO_FULL_TEXT === '1', now }) : null);
    const varro = harness ? new VarroService({ engine, harness }).attach() : null;
    // The first sign-in records which terms the person accepted (the sign-in page says so); only where terms are published.
    const gate = { suspended: (id) => store.isSuspended(id), signedIn: (id) => { if (settings.operator && !store.termsOf(id)) store.acceptTerms(id, TERMS_VERSION, Date.now()); } };
    const auth = await createAuth({ config, dataDir, mailer, gate, now, baseUrl: `http://${isLoopback(host) || host === '0.0.0.0' ? '127.0.0.1' : host}:${actual}` });
    for (const r of auth.repaired) { store.setDisplayName(r.id, r.name); }
    const mailOut = config.smtp ? (mailer ?? createMailer(config.smtp.url, config.smtp.from, config.smtp.replyTo)) : null;
    const to = config.notify || (isEmail(settings.contact) ? settings.contact : '');
    handler = createHandler({ engine, auth, settings, dataDir, geckoFrom, operatorMail: mailOut && to ? (m) => mailOut({ to, ...m }) : null });
    // Keep the search text current between requests, one document at a time, so that no search has a backlog to do.
    let timer = null;
    const indexSoon = (ms) => {
      timer = setTimeout(() => {
        let more = false;
        try { more = indexOne(engine.store); } catch (e) { if (!server.listening) return; console.error(`search index: ${e.message}`); }
        indexSoon(more ? 25 : 2000);
      }, ms);
      timer.unref();
    };
    indexSoon(1000);
    const lapse = varro ? setInterval(() => varro.sweep(), 3_600_000) : null;
    lapse?.unref();
    server.on('close', () => { clearTimeout(timer); clearInterval(lapse); });
    return { server, engine, auth, port: actual, varro };
  } catch (e) { server.close(); throw e; }
}

// Run directly: node src/server.js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4180);
  const host = process.env.HOST ?? '127.0.0.1';
  const dataDir = path.resolve(process.env.HERC_DATA ?? '.herculaneum');
  const dbFile = process.env.HERC_DB ?? path.join(dataDir, 'herculaneum.db');
  const legacyFile = process.env.HERC_STATE ?? path.join(dataDir, 'state.json');
  const key = !!process.env.ANTHROPIC_API_KEY && varroEnabled(); // HERC_VARRO=off switches Varro's hooks off whatever keys are set
  try {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const settings = serverSettings();
    const { server, engine, auth, varro } = await startServer({ dbFile, legacyFile, dataDir, host, port, config: authConfig(), settings, regenerator: key ? claudeRegenerator() : null, commentResponder: key ? claudeCommentResponder() : null, varroEnv: process.env });
    const mig = engine.store.migrated;
    const ways = [auth.methods.google && 'Google', auth.methods.claude && 'Claude', auth.methods.oidc && 'OIDC', auth.methods.link && 'email link', auth.methods.password && 'password', auth.local && 'local (no password)'].filter(Boolean).join(' + ');
    console.log(`herculaneum listening on ${auth.url} (db: ${dbFile}, sign-in: ${ways}, claude: ${key ? 'on' : 'off'}, varro: ${varro ? 'ready (on for the workspaces that turn it on)' : 'off'})${mig?.docs ? `; migrated ${mig.docs} documents from ${legacyFile}` : ''}`);
    if (auth.open) console.log(`warning: ALLOWED_DOMAINS is empty, so anyone can create an account here${settings.mode === 'multi' ? '' : '. Sharing with "everyone" is off; set ALLOWED_DOMAINS, or HERC_WORKSPACES=multi for public sign-up'}`);
    if (auth.open && !auth.methods.captcha) console.log('warning: public sign-up without Cloudflare Turnstile (HERC_TURNSTILE_SITE_KEY and HERC_TURNSTILE_SECRET): bots can request password links');
    if (auth.open && settings.mode === 'multi' && !settings.operator) console.log('warning: public sign-up without HERC_OPERATOR and HERC_CONTACT: no terms, privacy or legal notice page is shown');
    if (settings.operator && (!settings.address || !settings.contact || !settings.phone || !settings.host || !settings.mailProvider)) console.log('warning: the legal notice needs HERC_ADDRESS, HERC_CONTACT and HERC_PHONE (a second way to reach you besides email), and the privacy page HERC_HOST (the hosting provider) and HERC_MAIL_PROVIDER');
    const stop = () => { server.close(() => process.exit(0)); server.closeIdleConnections(); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  } catch (e) { console.error(e.code === 'EADDRINUSE' ? `port ${port} is already in use` : e.message); process.exit(1); }
}
