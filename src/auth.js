// Sign-in, built on Better Auth. Accounts, sessions and device codes live in their own SQLite file (auth.db):
// Better Auth is asynchronous, the engine's transactions are synchronous, and sharing one file would let
// one block the other.
//
// Two modes, decided at startup:
//   configured  at least one of Google, a company identity provider (OIDC), Claude, email links or passwords. Those are the only ways in.
//               Every account has a proven address: a provider or an emailed link confirmed it, or the server's admin typed it.
//               So there is no open "sign up with a password" form; people set a password once signed in (or the admin creates them).
//   local       nothing is configured. Sign-in asks for an email and checks NO password, so the server refuses
//               to run like this on anything but a loopback address. The CLI uses a key file from the data folder.
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createMailer } from './mail.js';
import { cleanEmail, isEmail } from './emails.js';
import { DatabaseSync } from 'node:sqlite';
import * as z from 'zod';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { bearer, captcha, deviceAuthorization, genericOAuth, haveIBeenPwned, magicLink } from 'better-auth/plugins';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { RateLimit, addressKey } from './limits.js';
import { setSessionCookie } from 'better-auth/cookies';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
export const isLoopback = (h) => LOOPBACK.has(h);
const CLI_CLIENT = 'herc-cli';
/** A terminal signs in as an agent by asking for the scope `agent:<name>`; no other scope is accepted. 'browser' and 'pherc' name channels, so no agent may take them. */
export const AGENT_SCOPE = 'agent:';
export const agentName = (scope) => {
  if (typeof scope !== 'string' || !scope.startsWith(AGENT_SCOPE)) return null;
  const n = scope.slice(AGENT_SCOPE.length).trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(n) && !['browser', 'pherc'].includes(n.toLowerCase()) ? n : null;
};
export { isEmail };
export const MIN_PASSWORD = 12;
const CLAUDE_ISSUER = 'https://identity.anthropic.com/users';
const DAY = 86_400_000, HOUR = 3_600_000;
/** What one caller or one address may do before the server answers 429. Tests lower these; the server never reads them from the request. */
export const SIGNUP_RATES = { accountsPerIp: 5, linksPerIp: 20, linksPerAddress: 10 }; // per day, per hour, per day

export function authConfig(env = process.env) {
  const s = (k) => (env[k] ?? '').trim();
  const pair = (a, b) => {
    if (!!s(a) !== !!s(b)) throw new Error(`${a} and ${b} must be set together`);
    return !!s(a);
  };
  const google = pair('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET') ? { clientId: s('GOOGLE_CLIENT_ID'), clientSecret: s('GOOGLE_CLIENT_SECRET') } : null;
  const oidc = pair('OIDC_ISSUER', 'OIDC_CLIENT_ID')
    ? { issuer: s('OIDC_ISSUER').replace(/\/$/, ''), clientId: s('OIDC_CLIENT_ID'), clientSecret: s('OIDC_CLIENT_SECRET') || undefined, name: s('OIDC_NAME') || 'your company account', trustEmail: s('OIDC_TRUST_EMAIL') === '1' }
    : null;
  const claude = pair('CLAUDE_CLIENT_ID', 'CLAUDE_CLIENT_SECRET') ? { clientId: s('CLAUDE_CLIENT_ID'), clientSecret: s('CLAUDE_CLIENT_SECRET') } : null;
  const smtp = pair('SMTP_URL', 'MAIL_FROM') ? { url: s('SMTP_URL'), from: s('MAIL_FROM') } : null;
  const password = s('HERC_PASSWORD') === '1';
  const turnstile = pair('HERC_TURNSTILE_SITE_KEY', 'HERC_TURNSTILE_SECRET')
    ? { siteKey: s('HERC_TURNSTILE_SITE_KEY'), secret: s('HERC_TURNSTILE_SECRET'), verifyUrl: s('HERC_TURNSTILE_VERIFY_URL') || undefined }
    : null;
  const count = (k) => { const v = Number(s(k) || 0); if (!Number.isInteger(v) || v < 0) throw new Error(`${k} must be a whole number, 0 meaning no limit`); return v; };
  return {
    google, oidc, claude, smtp, password, turnstile, maxAccounts: count('HERC_MAX_ACCOUNTS'), notify: s('HERC_NOTIFY').toLowerCase(),
    pwned: s('HERC_PWNED') !== '0', rates: { ...SIGNUP_RATES }, local: !google && !oidc && !claude && !smtp && !password,
    domains: s('ALLOWED_DOMAINS').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
    publicUrl: s('HERC_PUBLIC_URL').replace(/\/$/, ''), secret: s('HERC_SECRET'),
  };
}

/** A random value kept in a file only its owner can read. */
function keyFile(dir, name) {
  if (!dir) return randomBytes(32).toString('base64url');
  const f = path.join(dir, name);
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const v = randomBytes(32).toString('base64url');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(f, v, { mode: 0o600 });
  return v;
}

/** Local mode only: sign in with an email address and no password. */
const localSignIn = () => ({
  id: 'herc-local',
  endpoints: {
    signInLocal: createAuthEndpoint('/sign-in/local', {
      method: 'POST', body: z.object({ email: z.string(), name: z.string().optional() }),
    }, async (ctx) => {
      const email = cleanEmail(ctx.body.email);
      if (!isEmail(email)) throw new APIError('BAD_REQUEST', { message: 'Enter a valid email address' });
      const a = ctx.context.internalAdapter;
      const user = (await a.findUserByEmail(email))?.user
        ?? await a.createUser({ email, emailVerified: true, name: ctx.body.name?.trim().slice(0, 80) || email.split('@')[0] }, { method: 'local' });
      const session = await a.createSession(user.id);
      await setSessionCookie(ctx, { session, user });
      return ctx.json({ ok: true });
    }),
  },
});

/**
 * Set a password through Better Auth, never around it: only inside one of its endpoints does the haveIBeenPwned plugin see the
 * password it hashes. The endpoint has no address on the web (SERVER_ONLY); the server calls it for the signed-in person.
 */
const passwordEndpoint = () => ({
  id: 'herc-password',
  endpoints: {
    setHercPassword: createAuthEndpoint('/herc/password', {
      method: 'POST', body: z.object({ userId: z.string(), password: z.string() }), metadata: { SERVER_ONLY: true },
    }, async (c) => {
      const a = c.context.internalAdapter;
      const hash = await c.context.password.hash(c.body.password);
      const held = (await a.findAccounts(c.body.userId)).find((x) => x.providerId === 'credential');
      if (held) await a.updatePassword(c.body.userId, hash);
      else await a.linkAccount({ userId: c.body.userId, providerId: 'credential', accountId: c.body.userId, password: hash });
      return c.json({ ok: true });
    }),
  },
});

/**
 * `gate` is how the server tells sign-in about things it keeps in its own database (auth.db and herculaneum.db are separate files):
 *   suspended(userId)  true while the operator has suspended the person
 *   signedIn(userId)   called each time a session starts
 */
export async function createAuth({ config = authConfig(), dataDir = null, baseUrl, mailer = null, gate = {} }) {
  const url = config.publicUrl || baseUrl;
  const host = new URL(url).hostname;
  if (config.local && !isLoopback(host)) throw new Error('No sign-in method is configured. Set HERC_PASSWORD=1, SMTP_URL, GOOGLE_CLIENT_ID or OIDC_ISSUER before using a public address.');
  if (!isLoopback(host) && !url.startsWith('https:')) throw new Error('HERC_PUBLIC_URL must start with https:// (session cookies would travel in clear text).');

  const file = dataDir ? path.join(dataDir, 'auth.db') : ':memory:';
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA secure_delete = ON'); // a deleted account's rows are overwritten, not left in free pages
  if (dataDir) { db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL'); fs.chmodSync(file, 0o600); }
  db.exec('CREATE TABLE IF NOT EXISTS herc_device_session (token TEXT PRIMARY KEY, agent TEXT, created_at INTEGER NOT NULL)');
  const localKey = config.local ? keyFile(dataDir, 'local.key') : null;
  const allowed = (email) => !config.domains.length || config.domains.includes(cleanEmail(email).split('@')[1]);
  const send = config.smtp ? (mailer ?? createMailer(config.smtp.url, config.smtp.from)) : null;
  const sent = new Map(); // address -> times, so that nobody's inbox can be flooded
  const tooMany = (email) => {
    const now = Date.now();
    if (sent.size > 10_000) sent.clear();
    const recent = (sent.get(email) ?? []).filter((t) => now - t < 600_000);
    if (recent.length >= 3) return true;
    sent.set(email, [...recent, now]);
    return false;
  };
  const limits = new RateLimit();
  const ipOf = (c) => addressKey(c?.headers?.get?.('x-forwarded-for') ?? c?.request?.headers?.get?.('x-forwarded-for'));
  const accounts = () => Number(db.prepare('SELECT COUNT(*) AS n FROM "user"').get().n);
  // Open sign-up: strangers can create accounts. Only then do the limits per caller address apply; a company server with its own sign-in keeps its defaults.
  const open = !config.local && !!(config.google || config.claude || send) && !config.domains.length;
  const full = () => !config.local && config.maxAccounts > 0 && accounts() >= config.maxAccounts;
  const FULL = 'No new accounts are accepted right now: this service is full.';

  // Better Auth keeps its counters in module memory by default, which every server started in this process would share.
  const counters = new RateLimit();
  const providers = [
    ...(config.oidc ? [{
      providerId: 'oidc', name: config.oidc.name, clientId: config.oidc.clientId, clientSecret: config.oidc.clientSecret,
      discoveryUrl: `${config.oidc.issuer}/.well-known/openid-configuration`,
      scopes: ['openid', 'email', 'profile'], pkce: true, requireIdTokenVerification: true,
      // Only the "email" claim counts. Some providers (Entra ID) never say whether it is verified:
      // OIDC_TRUST_EMAIL=1 vouches for a directory whose addresses your company controls.
      mapProfileToUser: (p) => ({ name: p.name || p.email, ...(config.oidc.trustEmail ? { emailVerified: true } : {}) }),
    }] : []),
    // "Sign in with Claude" (beta). It only identifies the person: it gives no use of their Claude plan.
    ...(config.claude ? [{
      providerId: 'claude', name: 'Claude', clientId: config.claude.clientId, clientSecret: config.claude.clientSecret,
      discoveryUrl: `${CLAUDE_ISSUER}/.well-known/openid-configuration`, authentication: 'post',
      scopes: ['openid', 'email', 'profile'], pkce: true, requireIdTokenVerification: true,
      mapProfileToUser: (p) => ({ name: p.name || p.email }),
    }] : []),
  ];

  const secret = config.secret || keyFile(dataDir, 'auth.secret');
  const auth = betterAuth({
    appName: 'Herculaneum',
    baseURL: url, basePath: '/api/auth',
    secret,
    database: db,
    telemetry: { enabled: false },
    logger: { level: 'error' },
    session: { expiresIn: 30 * 86400, updateAge: 86400 },
    emailAndPassword: { enabled: config.password, disableSignUp: true, minPasswordLength: MIN_PASSWORD },
    // Counted per address of the caller; the server sets x-forwarded-for itself (see server.js).
    rateLimit: { enabled: !config.local, customStorage: { consume: async (key, { window, max }) => { const ok = counters.ok(key, max, window * 1000); return { allowed: ok, retryAfter: ok ? null : window }; } }, window: 60, max: 100, customRules: { '/sign-in/social': { window: 60, max: 60 }, '/sign-in/email': { window: 60, max: 10 }, '/sign-in/magic-link': { window: 600, max: 10 } } },
    socialProviders: config.google ? { google: { ...config.google, prompt: 'select_account' } } : {},
    onAPIError: { errorURL: `${url}/login` },
    databaseHooks: {
      user: {
        create: {
          before: async (user, c) => {
            // Coming back from a provider, the person is in a browser: send them to the sign-in page with the reason.
            const refuse = (code, message) => {
              if (c?.path?.startsWith('/callback') || c?.path === '/magic-link/verify') throw new APIError('FOUND', { message }, { location: `${url}/login?error=${code}` });
              throw new APIError('FORBIDDEN', { message });
            };
            // An unverified address would let someone claim a colleague's invitations.
            if (!user.emailVerified) refuse('email_not_verified', 'Your identity provider did not confirm this email address');
            if (!allowed(user.email)) refuse('domain_not_allowed', 'This email domain is not allowed here');
            if (full()) refuse('accounts_full', FULL);
            if (c && open && !limits.ok(`account-ip:${ipOf(c)}`, config.rates.accountsPerIp, DAY)) refuse('rate_limited', 'Too many accounts were created from your address. Try again tomorrow.');
          },
          // One mail to the operator per new account, so that they can look at it and suspend or deny it.
          after: async (user) => {
            if (!send || !config.notify || config.local) return;
            send({ to: config.notify, subject: 'New Herculaneum account', text: `${cleanEmail(user.email)} confirmed their address and now has an account.\n\nOn the server: admin users (the list), admin suspend ${cleanEmail(user.email)}, admin deny ${cleanEmail(user.email)} (erases it).` })
              .catch((e) => console.error(`operator mail: ${e.message}`));
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (gate.suspended?.(session.userId)) throw new APIError('FORBIDDEN', { message: 'This account is suspended' });
          },
          after: async (session) => { gate.signedIn?.(session.userId); },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (c) => {
        // A terminal asks for a scope that is either nothing or an agent name: the person reads exactly this on the approval page.
        if (c.path === '/device/code' && c.body?.scope !== undefined && !agentName(c.body.scope)) throw new APIError('BAD_REQUEST', { error: 'invalid_scope', error_description: 'An agent name has 1 to 40 letters, digits, spaces, dots, dashes or underscores, and is not "browser" or "pherc".' });
        if (c.path.startsWith('/device')) {
          const s = await getSessionFromCtx(c).catch(() => null);
          // A suspended person may hold no session, but the device flow is checked here too: nothing is approved on their behalf.
          if (s && (gate.suspended?.(s.user.id) || !s.user.emailVerified)) throw new APIError('FORBIDDEN', { message: 'This account is suspended' });
        }
        // The session can arrive as a bearer header (any case of the scheme, as the bearer plugin reads it) or as the signed session cookie that
        // get-session hands bearer clients on refresh. Both are read here, before the plugin turns one into the other.
        const h = c.request?.headers ?? c.headers;
        const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
        const given = h?.get('authorization') ?? '';
        // The context's own reader, so that a quoted value or a space before the `=` is read exactly as the session lookup will read it.
        const signed = await c.getSignedCookie(c.context.authCookies.sessionToken.name, c.context.secret).catch(() => null);
        const tokens = [given.slice(0, 7).toLowerCase() === 'bearer ' ? decode(given.slice(7).trim()).split('.')[0] : null, signed || null].filter(Boolean);
        const tagged = tokens.map((t) => db.prepare('SELECT agent FROM herc_device_session WHERE token = ?').get(t)).find(Boolean);
        if (!tagged) return;
        // A terminal never approves another sign-in: a stolen token must not mint more of them. Any device-flow session, named agent or not,
        // reaches nothing else of the sign-in system (a password, a linked account, the list of sessions), only its own session.
        if (c.path === '/device/approve' || c.path === '/device/deny') throw new APIError('FORBIDDEN', { message: 'do this in the browser' });
        if (!['/get-session', '/sign-out'].includes(c.path)) throw new APIError('FORBIDDEN', { message: 'a terminal sign-in cannot do this' });
      }),
      after: createAuthMiddleware(async (c) => {
        // A session's token is its bearer credential: no answer lists it, to anyone, so that one stolen session cannot lead to the others.
        if (c.path === '/list-sessions' && Array.isArray(c.context.returned)) return c.json(c.context.returned.map(({ token, ...rest }) => rest));
        if (c.path !== '/device/token') return;
        const out = c.context.returned;
        if (typeof out?.access_token === 'string') db.prepare('INSERT OR REPLACE INTO herc_device_session (token, agent, created_at) VALUES (?, ?, ?)').run(out.access_token, agentName(out.scope), Date.now());
      }),
    },
    plugins: [
      bearer(),
      passwordEndpoint(),
      haveIBeenPwned({ paths: ['/herc/password', '/change-password'], enabled: config.pwned }),
      ...(config.turnstile && !config.local ? [captcha({
        provider: 'cloudflare-turnstile', secretKey: config.turnstile.secret, endpoints: ['/sign-in/magic-link', '/sign-in/email'],
        siteVerifyURLOverride: config.turnstile.verifyUrl,
        ...(isLoopback(host) || config.turnstile.verifyUrl ? {} : { allowedHostnames: [host] }),
      })] : []),
      deviceAuthorization({ verificationUri: '/device', expiresIn: '10m', interval: '2s', validateClient: (id) => id === CLI_CLIENT }),
      ...(providers.length ? [genericOAuth({ config: providers })] : []),
      ...(send ? [magicLink({
        expiresIn: 600, storeToken: 'hashed',
        // The mail leads to a page with a button, so that a mail scanner opening links does not use it up.
        sendMagicLink: async ({ email, token }, c) => {
          const to = cleanEmail(email);
          if (!allowed(to)) throw new APIError('FORBIDDEN', { message: 'This email domain is not allowed here' });
          const known = await byEmail(to);
          // A suspended person gets no link, and no answer that tells them so.
          if (known && gate.suspended?.(known.id)) return;
          if (!known && full()) throw new APIError('FORBIDDEN', { message: FULL });
          if (open && (!limits.ok(`link-ip:${ipOf(c)}`, config.rates.linksPerIp, HOUR) || !limits.ok(`link-address:${to}`, config.rates.linksPerAddress, DAY))) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many links were sent. Try again later.' });
          if (tooMany(to)) throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many links were sent to this address. Try again in ten minutes.' });
          await send({ to, subject: 'Your Herculaneum sign-in link', text: `Open this link to sign in. It works once, for ten minutes.\n\n${url}/login/link?token=${encodeURIComponent(token)}\n\nIf you did not ask for it, ignore this message.` });
        },
      })] : []),
      ...(config.local ? [localSignIn()] : []),
    ],
  });
  await (await getMigrations(auth.options)).runMigrations();
  db.exec('DELETE FROM herc_device_session WHERE token NOT IN (SELECT token FROM session)'); // a session that expired or was signed out takes its tag with it
  const ctx = await auth.$context;

  const internal = ctx.internalAdapter;
  const credential = async (userId) => (await internal.findAccounts(userId)).find((a) => a.providerId === 'credential');
  const newPassword = () => randomBytes(15).toString('base64url');
  const writePassword = async (userId, password) => {
    const hash = await ctx.password.hash(password);
    if (await credential(userId)) await internal.updatePassword(userId, hash);
    else await internal.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash });
  };
  const byEmail = async (email) => (await internal.findUserByEmail(cleanEmail(email)))?.user ?? null;

  /** A session made by the device flow is a terminal's, whatever carries it; `agent` is its name when it signed in as one. */
  const deviceTag = (token) => { const r = db.prepare('SELECT agent FROM herc_device_session WHERE token = ?').get(token); return { terminal: !!r, agent: r?.agent ?? null }; };
  const sameKey = (given) => { const a = Buffer.from(given); const b = Buffer.from(localKey); return a.length === b.length && timingSafeEqual(a, b); };
  return {
    url, local: config.local, localKey,
    methods: { captcha: config.turnstile && !config.local ? config.turnstile.siteKey : null, google: !!config.google, claude: !!config.claude, oidc: config.oidc?.name ?? null, link: !!send, password: config.password, local: config.local },
    /** Can a stranger create an account here? A company provider decides for itself who it knows. */
    open,
    handler: toNodeHandler(auth),
    /** What the deletion log keeps of an address: it lets an admin find a deleted account's documents, and reveals nothing without this server's secret. */
    fingerprint(email) { return createHmac('sha256', secret).update(`address:${cleanEmail(email)}`).digest('hex'); },
    /** True when the request carries this machine's local key (the CLI, local mode only). */
    hasLocalKey(req) {
      const h = req.headers.authorization ?? '';
      return !!localKey && h.startsWith('Bearer ') && sameKey(h.slice(7).trim());
    },
    /** The signed-in person ({id, email, name}) or null. Checked on every request, so a domain that is removed loses access at once. */
    async user(req) {
      const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
      return s && s.user.emailVerified && allowed(s.user.email) ? { id: s.user.id, email: cleanEmail(s.user.email), name: s.user.name, signedInAt: new Date(s.session.createdAt).getTime(), ...deviceTag(s.session.token) } : null;
    },
    async findByEmail(email) { const u = (await ctx.internalAdapter.findUserByEmail(cleanEmail(email)))?.user; return u ? { id: u.id, email: u.email, name: u.name } : null; },
    async findById(id) { const u = await ctx.internalAdapter.findUserById(id); return u ? { id: u.id, email: u.email, name: u.name } : null; },
    allowed, close: () => db.close(),

    // ---------- accounts and passwords ----------
    async hasPassword(userId) { return !!(await credential(userId)); },
    /** The signed-in person chooses a password. With one already, the old one is required; without, a recent sign-in. */
    async setPassword(user, { password, current = '' }) {
      if (!config.password) return { ok: false, reason: 'invalid', message: 'passwords are not enabled on this server' };
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 128) return { ok: false, reason: 'invalid', message: `a password has at least ${MIN_PASSWORD} characters` };
      const held = await credential(user.id);
      if (held) {
        if (!(await ctx.password.verify({ hash: held.password, password: String(current) }))) return { ok: false, reason: 'forbidden', message: 'the current password is not right' };
      } else if (Date.now() - user.signedInAt > 3_600_000) return { ok: false, reason: 'forbidden', message: 'sign out and in again first' };
      try { await auth.api.setHercPassword({ body: { userId: user.id, password } }); } catch (e) {
        if (e instanceof APIError || e?.statusCode) return { ok: false, reason: 'invalid', message: e.message };
        throw e;
      }
      return { ok: true };
    },
    // Used by src/admin.js, on the server itself.
    async adminAddUser(email, name) {
      const address = cleanEmail(email);
      if (!isEmail(address)) throw new Error(`${email} is not an email address`);
      if (await byEmail(address)) throw new Error(`${address} already has an account; use reset-password`);
      const user = await internal.createUser({ email: address, emailVerified: true, name: name?.trim().slice(0, 80) || address.split('@')[0] }, { method: 'admin' });
      const password = newPassword(); await writePassword(user.id, password);
      return { id: user.id, email: address, password };
    },
    async adminResetPassword(email) {
      const user = await byEmail(email);
      if (!user) throw new Error(`no account for ${email}`);
      const password = newPassword(); await writePassword(user.id, password);
      await internal.deleteUserSessions(user.id);
      return { email: user.email, password };
    },
    /** Every account, oldest first, for `admin users`. */
    listUsers() {
      return db.prepare('SELECT id, email, name, emailVerified, createdAt FROM "user" ORDER BY createdAt, id').all()
        .map((u) => ({ id: u.id, email: u.email, name: u.name, confirmed: !!u.emailVerified, createdAt: new Date(u.createdAt).getTime() }));
    },
    async signOutEverywhere(userId) { await internal.deleteUserSessions(userId); },
    async deleteAccount(userId) { await internal.deleteUserSessions(userId); await internal.deleteAccounts(userId); await internal.deleteUser(userId); },
  };
}
