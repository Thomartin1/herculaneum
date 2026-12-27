// Sign-in, built on Better Auth. Accounts, sessions and device codes live in their own SQLite file (auth.db):
// Better Auth is asynchronous, the engine's transactions are synchronous, and sharing one file would let
// one block the other.
//
// Two modes, decided at startup:
//   configured  at least one of Google, a company identity provider (OIDC), Claude, emailed links (which open the password page) or passwords. Those are the only ways in.
//               Every account has a proven address: a provider or an emailed link confirmed it, or the server's admin typed it.
//               So there is no open "sign up with a password" form; with mail, the emailed link opens the page where the password is chosen
//               (or the admin creates the account).
//   local       nothing is configured. Sign-in asks for an email and checks NO password, so the server refuses
//               to run like this on anything but a loopback address. The CLI uses a key file from the data folder.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createMailer } from './mail.js';
import { cleanEmail, isEmail } from './emails.js';
import { DatabaseSync } from 'node:sqlite';
import * as z from 'zod';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { bearer, captcha, deviceAuthorization, genericOAuth, haveIBeenPwned } from 'better-auth/plugins';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { RateLimit, addressKey } from './limits.js';
import { setSessionCookie } from 'better-auth/cookies';
import { ARGON2_FLOOR, hashPassword, needsRehash, verifyPassword } from './passwords.js';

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
/** 15 characters is what NIST SP 800-63B-4 asks of a password used alone; there are no character rules and no forced changes. */
export const MIN_PASSWORD = 15;
export const MAX_PASSWORD = 128;
/** The emailed link works once, for this long. */
const LINK_MINUTES = 30;
/** Failed sign-ins per address typed: this many in a window, then a pause. */
export const LOCKOUT = { failures: 10, windowMs: 15 * 60_000, pauseMs: 15 * 60_000 };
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
  const atLeast = (k, floor) => { const v = Number(s(k) || floor); if (!Number.isInteger(v) || v < floor) throw new Error(`${k} must be a whole number of at least ${floor}`); return v; };
  const argon2 = { memory: atLeast('HERC_ARGON2_MEMORY_KIB', ARGON2_FLOOR.memory), passes: atLeast('HERC_ARGON2_PASSES', ARGON2_FLOOR.passes) };
  const count = (k) => { const v = Number(s(k) || 0); if (!Number.isInteger(v) || v < 0) throw new Error(`${k} must be a whole number, 0 meaning no limit`); return v; };
  return {
    google, oidc, claude, smtp, password, argon2, turnstile, maxAccounts: count('HERC_MAX_ACCOUNTS'), notify: s('HERC_NOTIFY').toLowerCase(),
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
export async function createAuth({ config = authConfig(), dataDir = null, baseUrl, mailer = null, gate = {}, now = () => Date.now() }) {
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
  // The emailed link, kept as the SHA-256 of its token: a copy of auth.db opens no link.
  db.exec('CREATE TABLE IF NOT EXISTS herc_link (hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)');
  // Failed password sign-ins per address typed, known or not, so that the pause cannot tell the two apart. It survives a restart.
  db.exec('CREATE TABLE IF NOT EXISTS herc_attempts (email TEXT PRIMARY KEY, failures INTEGER NOT NULL, since INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0)');
  const localKey = config.local ? keyFile(dataDir, 'local.key') : null;
  const allowed = (email) => !config.domains.length || config.domains.includes(cleanEmail(email).split('@')[1]);
  const send = config.smtp ? (mailer ?? createMailer(config.smtp.url, config.smtp.from)) : null;
  const passwordSignIn = config.password || !!send;
  const sent = new Map(); // address -> times, so that nobody's inbox can be flooded
  const tooMany = (email) => {
    const t = now();
    if (sent.size > 10_000) sent.clear();
    const recent = (sent.get(email) ?? []).filter((x) => t - x < 600_000);
    if (recent.length >= 3) return true;
    sent.set(email, [...recent, t]);
    return false;
  };
  const limits = new RateLimit();
  const ipOf = (c) => addressKey(c?.headers?.get?.('x-forwarded-for') ?? c?.request?.headers?.get?.('x-forwarded-for'));
  const accounts = () => Number(db.prepare('SELECT COUNT(*) AS n FROM "user"').get().n);
  // Open sign-up: strangers can create accounts. Only then do the limits per caller address apply; a company server with its own sign-in keeps its defaults.
  const open = !config.local && !!(config.google || config.claude || send) && !config.domains.length;
  const full = () => !config.local && config.maxAccounts > 0 && accounts() >= config.maxAccounts;
  const FULL = 'No new accounts are accepted right now: this service is full.';

  // ---------- the emailed link, the pause after failed sign-ins, and ending sessions ----------
  const hashOf = (token) => createHash('sha256').update(String(token)).digest('hex');
  const liveLink = (token) => {
    const r = db.prepare('SELECT email, expires, used FROM herc_link WHERE hash = ?').get(hashOf(token));
    return r && !r.used && r.expires > now() ? { email: r.email } : null;
  };
  // One UPDATE decides who uses a link: two submissions at once cannot both win.
  const takeLink = (token) => db.prepare('UPDATE herc_link SET used = 1 WHERE hash = ? AND used = 0 AND expires > ?').run(hashOf(token), now()).changes === 1;
  const giveBackLink = (token) => { db.prepare('UPDATE herc_link SET used = 0 WHERE hash = ?').run(hashOf(token)); };
  const NO_LINK = 'That link was already used or has expired. Ask for a new one.';

  /** Mail a person that their password was set, changed or reset, so that someone else doing it is seen. */
  const notice = (email, what) => {
    if (!send) return;
    const verb = { set: 'was set', changed: 'was changed', reset: 'was reset through an emailed link, and every session of yours was ended' }[what];
    send({ to: email, subject: 'Your Herculaneum password changed', text: `The password of your Herculaneum account ${verb}.\n\nIf this was not you, ask for a new link at ${url}/login ("No password yet, or forgot it?") and choose a new password: that ends every other session.` })
      .catch((e) => console.error(`password notice: ${e.message}`));
  };

  /**
   * Mail a link to this address, which opens the page where the password is chosen. The answer is the same for an address that has
   * an account, one that has none and one that is suspended; only the mail differs, and only its reader sees which.
   */
  async function requestLink(email, ip) {
    const to = cleanEmail(email);
    if (!send) return { ok: false, status: 404, message: 'Sign-in links are not available on this server' };
    if (!isEmail(to)) return { ok: false, status: 400, message: 'Enter a valid email address' };
    if (!allowed(to)) return { ok: false, status: 403, message: 'This email domain is not allowed here' };
    if (open && (!limits.ok(`link-ip:${ip}`, config.rates.linksPerIp, HOUR) || !limits.ok(`link-address:${to}`, config.rates.linksPerAddress, DAY))) return { ok: false, status: 429, message: 'Too many links were sent. Try again later.' };
    if (tooMany(to)) return { ok: false, status: 429, message: 'Too many links were sent to this address. Try again in ten minutes.' };
    const known = await byEmail(to);
    if (known && gate.suspended?.(known.id)) return { ok: true };
    let text;
    if (!known && full()) text = `Someone asked to create a Herculaneum account with this address. ${FULL}\n\nIf you did not ask, ignore this message.`;
    else {
      const token = randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM herc_link WHERE email = ? OR expires < ?').run(to, now() - DAY);
      db.prepare('INSERT INTO herc_link (hash, email, expires) VALUES (?, ?, ?)').run(hashOf(token), to, now() + LINK_MINUTES * 60_000);
      const page = `${url}/login/link?token=${encodeURIComponent(token)}`;
      text = known
        ? `An account already exists for this address. Open this link to choose a new password (it works once, for ${LINK_MINUTES} minutes). Choosing one ends every session of yours, in the browser and in terminals.\n\n${page}\n\nIf you did not ask for it, ignore this message: nobody can sign in without your password.`
        : `Open this link to create your Herculaneum account and choose its password. It works once, for ${LINK_MINUTES} minutes.\n\n${page}\n\nIf you did not ask for it, ignore this message.`;
    }
    // A mail that cannot be sent is logged, never shown: the screen must not tell a real address from a refused one.
    await send({ to, subject: known ? 'Choose a new Herculaneum password' : 'Create your Herculaneum account', text }).catch((e) => console.error(`link mail: ${e.message}`));
    return { ok: true };
  }

  const attempts = {
    key: (email) => cleanEmail(email).slice(0, 254),
    /** Milliseconds left in the pause for this address, or 0. */
    paused(email) {
      db.prepare('DELETE FROM herc_attempts WHERE locked_until < ? AND since < ?').run(now(), now() - LOCKOUT.windowMs);
      const r = db.prepare('SELECT locked_until FROM herc_attempts WHERE email = ?').get(attempts.key(email));
      return r && r.locked_until > now() ? r.locked_until - now() : 0;
    },
    failed(email) {
      const t = now(), k = attempts.key(email);
      const r = db.prepare('SELECT failures, since FROM herc_attempts WHERE email = ?').get(k);
      const fresh = r && t - r.since < LOCKOUT.windowMs;
      const failures = fresh ? r.failures + 1 : 1;
      const stop = failures >= LOCKOUT.failures;
      db.prepare('INSERT OR REPLACE INTO herc_attempts (email, failures, since, locked_until) VALUES (?, ?, ?, ?)')
        .run(k, stop ? 0 : failures, fresh ? r.since : t, stop ? t + LOCKOUT.pauseMs : 0);
      db.prepare('DELETE FROM herc_attempts WHERE locked_until < ? AND since < ?').run(t, t - LOCKOUT.windowMs);
    },
    cleared(email) { db.prepare('DELETE FROM herc_attempts WHERE email = ?').run(attempts.key(email)); },
  };
  // The privacy page promises both tables are emptied of old rows without waiting for someone to use them.
  const purge = () => {
    db.prepare('DELETE FROM herc_link WHERE expires < ?').run(now());
    db.prepare('DELETE FROM herc_attempts WHERE locked_until < ? AND since < ?').run(now(), now() - LOCKOUT.windowMs);
  };
  purge();
  const purger = setInterval(purge, LOCKOUT.windowMs);
  purger.unref();
  const PAUSED = 'Too many failed sign-ins for this address. Try again in 15 minutes.';

  /** End a person's sessions: all of them, or the browser sessions other than `keep` (terminals' sessions stay). */
  async function endSessions(userId, { keep = null } = {}) {
    if (!keep) await internal.deleteUserSessions(userId);
    else {
      const doomed = (await internal.listSessions(userId)).filter((s) => s.id !== keep && !deviceTag(s.token).terminal).map((s) => s.token);
      if (doomed.length) await internal.deleteSessions(doomed);
    }
    db.exec('DELETE FROM herc_device_session WHERE token NOT IN (SELECT token FROM session)');
  }

  /** The emailed link's two endpoints: ask for one, and use it to choose the password. Neither signs anyone in on its own. */
  const linkPlugin = () => ({
    id: 'herc-link',
    endpoints: {
      requestLink: createAuthEndpoint('/herc/link', { method: 'POST', body: z.object({ email: z.string() }) }, async (c) => {
        const out = await requestLink(c.body.email, ipOf(c));
        if (!out.ok) throw new APIError(out.status === 429 ? 'TOO_MANY_REQUESTS' : out.status === 403 ? 'FORBIDDEN' : out.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', { message: out.message });
        return c.json({ ok: true });
      }),
      completeLink: createAuthEndpoint('/herc/link/complete', { method: 'POST', body: z.object({ token: z.string(), password: z.string() }) }, async (c) => {
        const { token, password } = c.body;
        if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw new APIError('BAD_REQUEST', { message: `A password has ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.` });
        const link = liveLink(token);
        if (!link) throw new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: NO_LINK });
        // Hashing runs the breached-password check: a refused password leaves the link unused.
        const hash = await c.context.password.hash(password);
        const known = await byEmail(link.email);
        if (known && gate.suspended?.(known.id)) throw new APIError('FORBIDDEN', { message: 'This account is suspended' });
        if (!known && !allowed(link.email)) throw new APIError('FORBIDDEN', { message: 'This email domain is not allowed here' });
        if (!known && full()) throw new APIError('FORBIDDEN', { message: FULL });
        if (!takeLink(token)) throw new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: NO_LINK });
        try {
          // A new account is made by the same hooks as any other (domain, cap, accounts per caller address).
          const user = known ?? await internal.createUser({ email: link.email, emailVerified: true, name: link.email.split('@')[0] }, { method: 'link' });
          await putHash(user.id, hash);
          if (known) await endSessions(user.id);
          const session = await internal.createSession(user.id);
          await setSessionCookie(c, { session, user });
          db.prepare('DELETE FROM herc_link WHERE hash = ?').run(hashOf(token));
          notice(user.email, known ? 'reset' : 'set');
          return c.json({ ok: true, created: !known });
        } catch (e) { giveBackLink(token); throw e; }
      }),
    },
  });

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
    // On a server with mail every account has a password, chosen on the page the emailed link opens; without mail only the admin makes them (HERC_PASSWORD).
    emailAndPassword: { enabled: passwordSignIn, disableSignUp: true, minPasswordLength: MIN_PASSWORD, maxPasswordLength: MAX_PASSWORD, password: { hash: (p) => hashPassword(p, config.argon2), verify: verifyPassword } },
    // Counted per address of the caller; the server sets x-forwarded-for itself (see server.js).
    rateLimit: { enabled: !config.local, customStorage: { consume: async (key, { window, max }) => { const ok = counters.ok(key, max, window * 1000); return { allowed: ok, retryAfter: ok ? null : window }; } }, window: 60, max: 100, customRules: { '/sign-in/social': { window: 60, max: 60 }, '/sign-in/email': { window: 60, max: 10 }, '/herc/link': { window: 600, max: 10 }, '/herc/link/complete': { window: 60, max: 20 } } },
    socialProviders: config.google ? { google: { ...config.google, prompt: 'select_account' } } : {},
    onAPIError: { errorURL: `${url}/login` },
    databaseHooks: {
      user: {
        create: {
          before: async (user, c) => {
            // Coming back from a provider, the person is in a browser: send them to the sign-in page with the reason.
            const refuse = (code, message) => {
              if (c?.path?.startsWith('/callback') || false) throw new APIError('FOUND', { message }, { location: `${url}/login?error=${code}` });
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
        // Counted for any address typed, so the pause says nothing about whether the account exists. Even the right password is refused during it.
        if (c.path === '/sign-in/email' && attempts.paused(c.body?.email)) throw new APIError('TOO_MANY_REQUESTS', { message: PAUSED });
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
        // Passwords change in one place, the Account page, which counts a wrong current password like a failed sign-in. A terminal is told so first.
        const gone = () => { if (['/change-password', '/set-password', '/verify-password'].includes(c.path)) throw new APIError('NOT_FOUND', { message: 'Not found' }); };
        if (!tagged) return gone();
        // A terminal never approves another sign-in: a stolen token must not mint more of them. Any device-flow session, named agent or not,
        // reaches nothing else of the sign-in system (a password, a linked account, the list of sessions), only its own session.
        if (c.path === '/device/approve' || c.path === '/device/deny') throw new APIError('FORBIDDEN', { message: 'do this in the browser' });
        if (!['/get-session', '/sign-out'].includes(c.path)) throw new APIError('FORBIDDEN', { message: 'a terminal sign-in cannot do this' });
      }),
      after: createAuthMiddleware(async (c) => {
        // A session's token is its bearer credential: no answer lists it, to anyone, so that one stolen session cannot lead to the others.
        if (c.path === '/list-sessions' && Array.isArray(c.context.returned)) return c.json(c.context.returned.map(({ token, ...rest }) => rest));
        if (c.path === '/sign-in/email') {
          const email = c.body?.email, out = c.context.returned;
          if (out?.statusCode === 401) attempts.failed(email);
          else if (c.context.newSession) {
            attempts.cleared(email);
            // A hash made before Argon2id (or with weaker settings) is rewritten now, while the password is in hand.
            const user = c.context.newSession.user, held = await credential(user.id);
            if (held && needsRehash(held.password, config.argon2)) await internal.updatePassword(user.id, await hashPassword(c.body.password, config.argon2));
          }
          return;
        }
        if (c.path !== '/device/token') return;
        const out = c.context.returned;
        if (typeof out?.access_token === 'string') db.prepare('INSERT OR REPLACE INTO herc_device_session (token, agent, created_at) VALUES (?, ?, ?)').run(out.access_token, agentName(out.scope), Date.now());
      }),
    },
    plugins: [
      bearer(),
      passwordEndpoint(),
      haveIBeenPwned({ paths: ['/herc/password', '/herc/link/complete'], enabled: config.pwned }),
      ...(config.turnstile && !config.local ? [captcha({
        provider: 'cloudflare-turnstile', secretKey: config.turnstile.secret, endpoints: ['/herc/link', '/sign-in/email'],
        siteVerifyURLOverride: config.turnstile.verifyUrl,
        ...(isLoopback(host) || config.turnstile.verifyUrl ? {} : { allowedHostnames: [host] }),
      })] : []),
      deviceAuthorization({ verificationUri: '/device', expiresIn: '10m', interval: '2s', validateClient: (id) => id === CLI_CLIENT }),
      ...(providers.length ? [genericOAuth({ config: providers })] : []),
      ...(send ? [linkPlugin()] : []),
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
    await putHash(userId, await ctx.password.hash(password));
  };
  const putHash = async (userId, hash) => {
    if (await credential(userId)) await internal.updatePassword(userId, hash);
    else await internal.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash });
  };
  const byEmail = async (email) => (await internal.findUserByEmail(cleanEmail(email)))?.user ?? null;

  /** A session made by the device flow is a terminal's, whatever carries it; `agent` is its name when it signed in as one. */
  const deviceTag = (token) => { const r = db.prepare('SELECT agent FROM herc_device_session WHERE token = ?').get(token); return { terminal: !!r, agent: r?.agent ?? null }; };
  const sameKey = (given) => { const a = Buffer.from(given); const b = Buffer.from(localKey); return a.length === b.length && timingSafeEqual(a, b); };
  return {
    url, local: config.local, localKey,
    methods: { captcha: config.turnstile && !config.local ? config.turnstile.siteKey : null, google: !!config.google, claude: !!config.claude, oidc: config.oidc?.name ?? null, link: !!send, password: passwordSignIn, local: config.local },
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
      return s && s.user.emailVerified && allowed(s.user.email) ? { id: s.user.id, email: cleanEmail(s.user.email), name: s.user.name, signedInAt: new Date(s.session.createdAt).getTime(), sessionId: s.session.id, ...deviceTag(s.session.token) } : null;
    },
    async findByEmail(email) { const u = (await ctx.internalAdapter.findUserByEmail(cleanEmail(email)))?.user; return u ? { id: u.id, email: u.email, name: u.name } : null; },
    async findById(id) { const u = await ctx.internalAdapter.findUserById(id); return u ? { id: u.id, email: u.email, name: u.name } : null; },
    allowed, close: () => { clearInterval(purger); db.close(); },

    // ---------- accounts and passwords ----------
    async hasPassword(userId) { return !!(await credential(userId)); },
    /** The page behind the emailed link: whose address it is for, or null when it was used, expired or never existed. */
    linkInfo: (token) => liveLink(token),
    /** Mail a link to an address. `ip` is the caller's, for the limits per caller. */
    requestLink,
    /**
     * The signed-in person changes the password with the current one; their other browser sessions end and a mail goes out.
     * Choosing a first password (no current one) goes through the emailed link where there is mail, so that the mailbox is proven.
     */
    async setPassword(user, { password, current = '' }) {
      if (!passwordSignIn) return { ok: false, reason: 'invalid', message: 'passwords are not enabled on this server' };
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return { ok: false, reason: 'invalid', message: `a password has ${MIN_PASSWORD} to ${MAX_PASSWORD} characters` };
      const held = await credential(user.id);
      if (held) {
        // The current password is guessed at like a sign-in: the same count and pause apply.
        if (attempts.paused(user.email)) return { ok: false, reason: 'paused', message: PAUSED };
        if (!(await verifyPassword({ hash: held.password, password: String(current) }))) { attempts.failed(user.email); return { ok: false, reason: 'forbidden', message: 'the current password is not right' }; }
        attempts.cleared(user.email);
      } else if (send) return { ok: false, reason: 'forbidden', message: 'choose your first password through the link we email you' };
      else if (now() - user.signedInAt > 3_600_000) return { ok: false, reason: 'forbidden', message: 'sign out and in again first' };
      try { await auth.api.setHercPassword({ body: { userId: user.id, password } }); } catch (e) {
        if (e instanceof APIError || e?.statusCode) return { ok: false, reason: 'invalid', message: e.message };
        throw e;
      }
      if (held) await endSessions(user.id, { keep: user.sessionId });
      notice(user.email, held ? 'changed' : 'set');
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
      const withPassword = new Set(db.prepare("SELECT userId FROM account WHERE providerId = 'credential'").all().map((r) => r.userId));
      return db.prepare('SELECT id, email, name, emailVerified, createdAt FROM "user" ORDER BY createdAt, id').all()
        .map((u) => ({ id: u.id, email: u.email, name: u.name, confirmed: !!u.emailVerified, password: withPassword.has(u.id), createdAt: new Date(u.createdAt).getTime() }));
    },
    async signOutEverywhere(userId) { await internal.deleteUserSessions(userId); },
    async deleteAccount(userId) {
      const gone = await internal.findUserById(userId);
      if (gone) { db.prepare('DELETE FROM herc_link WHERE email = ?').run(cleanEmail(gone.email)); attempts.cleared(gone.email); }
      await internal.deleteUserSessions(userId); await internal.deleteAccounts(userId); await internal.deleteUser(userId);
    },
  };
}
