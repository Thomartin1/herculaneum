// Passwords on a server with mail: every account has one, chosen on the page the emailed link opens, and the link alone signs nobody in.
// The ask behind it: "What prevents someone else from entering the same email? I believe setting a password should be required."
// The world (mail in a list, stand-ins for Turnstile and Have I Been Pwned) is in helpers-signup.js; everything else is the real server over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { hashPassword as scrypt } from 'better-auth/crypto';
import { startServer } from '../src/server.js';
import { authConfig, LOCKOUT } from '../src/auth.js';
import { serverSettings } from '../src/settings.js';
import { ARGON2_FLOOR } from '../src/passwords.js';
import { browser, passwordServer } from './helpers.js';
import { world as bare, GOOD, PASSWORD } from './helpers-signup.js';

const OTHER = 'une-autre-phrase-rare-71';
// The server counts sign-ins per caller address (10 a minute); each try here comes from a new one, so that only the per-address pause is at work.
const world = (o = {}) => bare({ ...o, env: { HERC_TRUST_PROXY: '1', ...o.env } });
let caller = 0;
const from = () => ({ 'x-captcha-response': GOOD, 'x-forwarded-for': `10.${(caller >> 16) & 255}.${(caller >> 8) & 255}.${caller++ & 255}` });
const signIn = (b, email, password) => b.post('/api/auth/sign-in/email', { email, password }, from());
const stored = (w, email) => {
  const db = w.authDb();
  try { return db.prepare("SELECT a.password FROM account a JOIN user u ON u.id = a.userId WHERE a.providerId = 'credential' AND u.email = ?").get(email)?.password ?? null; } finally { db.close(); }
};
const noticesTo = (w, email) => w.mail.filter((m) => m.to === email && m.subject === 'Your Herculaneum password changed');

test('the screen answers the same for an address with an account and one without; only the mail differs', async () => {
  const w = await world();
  try {
    await w.join('ann@example.org');
    const known = await w.ask(browser(w.base), 'ann@example.org');
    const unknown = await w.ask(browser(w.base), 'zoe@example.org');
    assert.equal(known.r.status, unknown.r.status);
    assert.deepEqual(known.r.body, unknown.r.body);
    assert.match(known.mail.text, /account already exists/i);
    assert.doesNotMatch(unknown.mail.text, /already exists/i);
    assert.match(unknown.mail.text, /create your Herculaneum account/i);
  } finally { w.close(); }
});

test('the link is no way in: the old sign-in endpoint is gone, and a link expires after 30 minutes and never works twice', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  try {
    const b = browser(w.base);
    const { token } = await w.ask(b, 'ann@example.org');
    assert.equal((await b.get(`/api/auth/magic-link/verify?token=${token}&callbackURL=%2F`)).status, 404);
    assert.equal((await b.get('/api/me')).status, 401);
    const db = w.authDb();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM herc_link WHERE hash = ?').get(token).n, 0, 'the table holds a hash, never the token');
    db.close();

    clock += 31 * 60_000;
    assert.equal((await w.choose(b, token)).status, 400, 'expired');
    assert.match((await b.get(`/login/link?token=${token}`)).body, /already used or has expired/);
    const fresh = await w.ask(b, 'ann@example.org');
    clock += 29 * 60_000;
    assert.equal((await w.choose(b, fresh.token)).status, 200, 'still good at 29 minutes');
    assert.equal((await w.choose(browser(w.base), fresh.token)).status, 400, 'used');
    const newer = await w.ask(browser(w.base), 'bob@example.org'); const newest = await w.ask(browser(w.base), 'bob@example.org');
    assert.equal((await w.choose(browser(w.base), newer.token)).status, 400, 'a newer link replaces the older one');
    assert.equal((await w.choose(browser(w.base), newest.token)).status, 200);
  } finally { w.close(); }
});

test('passwords are Argon2id with at least 19 MiB and 2 passes; an older scrypt hash verifies once and is rewritten', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=1\$/.exec(stored(w, 'ann@example.org'));
    assert.ok(m, 'an Argon2id hash in the PHC format');
    assert.ok(Number(m[1]) >= 19 * 1024 && Number(m[1]) >= ARGON2_FLOOR.memory); assert.ok(Number(m[2]) >= 2);

    const db = w.authDb();
    db.prepare("UPDATE account SET password = ? WHERE providerId = 'credential' AND userId = ?").run(await scrypt(PASSWORD), ann.id); db.close();
    assert.doesNotMatch(stored(w, 'ann@example.org'), /^\$argon2id/);
    assert.equal((await signIn(browser(w.base), 'ann@example.org', OTHER)).status, 401);
    assert.doesNotMatch(stored(w, 'ann@example.org'), /^\$argon2id/, 'a wrong password rewrites nothing');
    assert.equal((await signIn(browser(w.base), 'ann@example.org', PASSWORD)).status, 200);
    assert.match(stored(w, 'ann@example.org'), /^\$argon2id\$/);
    assert.equal((await signIn(browser(w.base), 'ann@example.org', PASSWORD)).status, 200, 'the rewritten hash verifies');
  const timed = await w.admin('argon2-time');
  assert.equal(timed.memoryKiB, ARGON2_FLOOR.memory); assert.equal(timed.passes, ARGON2_FLOOR.passes);
  assert.equal(timed.msPerHash.length, 5); assert.ok(timed.medianMs > 0);
  } finally { w.close(); }
  assert.throws(() => authConfig({ HERC_ARGON2_MEMORY_KIB: '4096' }), /at least 19456/);
  assert.throws(() => authConfig({ HERC_ARGON2_PASSES: '1' }), /at least 2/);
});

test('sign-in needs the captcha, and a wrong password and an unknown address answer alike', async () => {
  const w = await world();
  try {
    await w.join('ann@example.org');
    const b = browser(w.base);
    assert.equal((await b.post('/api/auth/sign-in/email', { email: 'ann@example.org', password: PASSWORD })).status, 400, 'no captcha token');
    const wrong = await signIn(b, 'ann@example.org', OTHER); const nobody = await signIn(b, 'nobody@example.org', OTHER);
    assert.equal(wrong.status, 401); assert.deepEqual(wrong.body, nobody.body);
    assert.equal((await signIn(b, 'ann@example.org', PASSWORD)).status, 200);
  } finally { w.close(); }
});

test('10 failed sign-ins for one address, known or not, pause it for 15 minutes, even for the right password; the pause survives a restart', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  try {
    await w.join('ann@example.org');
    const b = browser(w.base);
    assert.deepEqual([LOCKOUT.failures, LOCKOUT.windowMs, LOCKOUT.pauseMs], [10, 15 * 60_000, 15 * 60_000], 'the limits the plan set');
    for (const who of ['ann@example.org', 'ghost@example.org']) {
      for (let i = 0; i < 10; i++) assert.equal((await signIn(b, who, `wrong-password-${i}-xx`)).status, 401, `${who} try ${i + 1}`);
    }
    assert.equal((await signIn(b, 'ann@example.org', PASSWORD)).status, 429, 'the right password is refused during the pause');
    assert.equal((await signIn(b, 'ghost@example.org', OTHER)).status, 429, 'an address with no account is paused the same way');
    await w.join('bob@example.org');
    assert.equal((await signIn(browser(w.base), 'bob@example.org', PASSWORD)).status, 200, 'another address is unaffected');

    // The pause is in auth.db: a restarted server reads it.
    w.server.close();
    const again = await startServer({ port: 0, dataDir: w.dir, dbFile: path.join(w.dir, 'herculaneum.db'), config: w.config, settings: serverSettings({ HERC_WORKSPACES: 'multi', HERC_TRUST_PROXY: '1' }), mailer: async () => {}, now: () => clock });
    try {
      const c = browser(`http://127.0.0.1:${again.port}`);
      assert.equal((await c.post('/api/auth/sign-in/email', { email: 'ann@example.org', password: PASSWORD }, from())).status, 429, 'still paused after a restart');
      clock += LOCKOUT.pauseMs + 1000;
      assert.equal((await c.post('/api/auth/sign-in/email', { email: 'ann@example.org', password: PASSWORD }, from())).status, 200, 'the pause ends after 15 minutes');
    } finally { again.server.close(); }
  } finally { w.close(); }
});

test('nine failures spread over more than 15 minutes never pause, and a good sign-in clears the count', async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  try {
    await w.join('ann@example.org');
    const b = browser(w.base);
    for (let i = 0; i < LOCKOUT.failures - 1; i++) await signIn(b, 'ann@example.org', `wrong-password-${i}-xx`);
    assert.equal((await signIn(b, 'ann@example.org', PASSWORD)).status, 200, 'nine failures leave it open');
    for (let i = 0; i < 9; i++) await signIn(b, 'ann@example.org', `wrong-password-${i}-yy`);
    assert.equal((await signIn(b, 'ann@example.org', PASSWORD)).status, 200, 'nine more failures after a success still leave it open');
    clock += LOCKOUT.windowMs + 1000;
    for (let i = 0; i < LOCKOUT.failures - 1; i++) await signIn(b, 'ann@example.org', `wrong-password-${i}-zz`);
    assert.equal((await signIn(b, 'ann@example.org', PASSWORD)).status, 200, 'the window restarted');
  } finally { w.close(); }
});

test('a reset ends every session of the person, terminals included, and mails them; they come out signed in', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const other = browser(w.base); assert.equal((await signIn(other, 'ann@example.org', PASSWORD)).status, 200);
    const d = await w.device(ann.b); const terminal = { authorization: `Bearer ${(await d.poll()).body.access_token}` };
    assert.equal((await browser(w.base).get('/api/me', terminal)).status, 200);
    const notices = noticesTo(w, 'ann@example.org').length;

    const forgot = browser(w.base); const { token } = await w.ask(forgot, 'ann@example.org');
    assert.equal((await ann.b.get('/api/me')).status, 200, 'asking for a link ends nothing');
    assert.equal((await w.choose(forgot, token, OTHER)).status, 200);
    assert.equal((await ann.b.get('/api/me')).status, 401); assert.equal((await other.get('/api/me')).status, 401);
    assert.equal((await browser(w.base).get('/api/me', terminal)).status, 401, 'the terminal session ended too');
    assert.equal((await forgot.get('/api/me')).body.email, 'ann@example.org', 'the new browser is signed in');
    assert.equal(noticesTo(w, 'ann@example.org').length, notices + 1, 'a mail on every reset');
    assert.equal((await signIn(browser(w.base), 'ann@example.org', PASSWORD)).status, 401, 'the old password is gone');
    assert.equal((await signIn(browser(w.base), 'ann@example.org', OTHER)).status, 200);
  } finally { w.close(); }
});

test('changing the password with the current one ends the other browser sessions and keeps the terminal; a wrong current one changes nothing', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const other = browser(w.base); await signIn(other, 'ann@example.org', PASSWORD);
    const d = await w.device(ann.b); const terminal = { authorization: `Bearer ${(await d.poll()).body.access_token}` };
    const notices = noticesTo(w, 'ann@example.org').length;

    const wrong = await ann.b.post('/api/account/password', { current: OTHER, password: 'une-troisieme-phrase-44' });
    assert.equal(wrong.status, 403);
    assert.equal((await other.get('/api/me')).status, 200, 'a wrong current password ends nothing');
    assert.equal(noticesTo(w, 'ann@example.org').length, notices);

    assert.equal((await ann.b.post('/api/account/password', { current: PASSWORD, password: OTHER })).status, 200);
    assert.equal((await ann.b.get('/api/me')).status, 200, 'this browser stays signed in');
    assert.equal((await other.get('/api/me')).status, 401, 'the other browser is signed out');
    assert.equal((await browser(w.base).get('/api/me', terminal)).status, 200, 'the terminal keeps its session');
    assert.equal(noticesTo(w, 'ann@example.org').length, notices + 1, 'a mail on every change');
    assert.equal((await ann.b.post('/api/account/password', { current: OTHER, password: 'x'.repeat(14) })).status, 400, 'under 15 characters');
    assert.equal((await ann.b.post('/api/account/password', { current: OTHER, password: 'x'.repeat(129) })).status, 400, 'over 128 characters');
    const spaces = 'a b c d e f g h i j k l m n o p';
    assert.equal((await ann.b.post('/api/account/password', { current: OTHER, password: spaces })).status, 200, 'no character rules');
  } finally { w.close(); }
});

test('an account made before passwords has an open session that keeps working, and chooses its password through the link page', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const db = w.authDb(); db.prepare("DELETE FROM account WHERE providerId = 'credential' AND userId = ?").run(ann.id); db.close();
    assert.equal(await w.auth.hasPassword(ann.id), false);
    assert.equal((await ann.b.get('/api/me')).status, 200, 'its open session keeps working');
    assert.match((await ann.b.get('/account')).body, /Email me the link/);
    assert.equal((await ann.b.post('/api/account/password', { password: PASSWORD })).status, 403, 'a first password is not set without the mailbox');

    const before = w.mail.length;
    assert.equal((await ann.b.post('/api/account/password-link', {})).status, 200);
    const mail = w.mail.slice(before).find((m) => m.to === 'ann@example.org');
    assert.match(mail.text, /account already exists/i);
    const token = new URL(mail.text.match(/https?:\S+/)[0]).searchParams.get('token');
    assert.equal((await w.choose(browser(w.base), token)).status, 200);
    assert.equal((await signIn(browser(w.base), 'ann@example.org', PASSWORD)).status, 200);
    assert.equal((await ann.b.get('/api/me')).status, 401, 'choosing it ended the old session');
  } finally { w.close(); }
});

test('without mail the link has no address, and the sign-in page offers no link', async () => {
  const app = await startServer({ port: 0, config: authConfig({ HERC_PASSWORD: '1' }) });
  try {
    const b = browser(`http://127.0.0.1:${app.port}`);
    assert.equal((await b.post('/api/auth/herc/link', { email: 'ann@acme.com' })).status, 404);
    assert.equal((await b.post('/api/auth/herc/link/complete', { token: 'x', password: PASSWORD })).status, 404);
    assert.doesNotMatch((await b.get('/login')).body, /No password yet/);
    assert.equal((await b.post('/api/account/password-link', {})).status, 401);
  } finally { app.server.close(); }
});

test('a used link row is deleted at once, and rows past their time (a link once expired, an attempts row 15 minutes after the last try) are purged when the server starts (what the privacy page promises)', async () => {
  const w = await world();
  try {
    const b = browser(w.base);
    const { token } = await w.ask(b, 'ann@example.org');
    assert.equal((await w.choose(b, token, PASSWORD)).status, 200);
    const old = Date.now() - 20 * 60_000; // expired a minute ago would do for the link; the attempts row is 20 minutes past its last try
    let db = w.authDb();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM herc_link').get().n, 0, 'the used link is gone');
    db.prepare('INSERT INTO herc_link (hash, email, expires) VALUES (?, ?, ?)').run('old', 'x@example.org', old);
    db.prepare('INSERT INTO herc_attempts (email, failures, since, locked_until) VALUES (?, ?, ?, ?)').run('x@example.org', 3, old, 0);
    db.close();
    w.server.close();
    const again = await startServer({ port: 0, dataDir: w.dir, dbFile: path.join(w.dir, 'herculaneum.db'), config: w.config, settings: serverSettings({ HERC_WORKSPACES: 'multi', HERC_TRUST_PROXY: '1' }), mailer: async () => {} });
    try {
      db = w.authDb();
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM herc_link').get().n, 0, 'an old link row is purged at start');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM herc_attempts').get().n, 0, 'an old attempts row is purged at start');
      db.close();
    } finally { again.server.close(); }
  } finally { w.close(); }
});

test('the Account page of a person with a password asks for 15 characters and offers the link for a forgotten one; a server without mail offers no link', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org');
    const page = (await ann.b.get('/account')).body;
    assert.match(page, /New password \(15 to 128 characters\)/);
    assert.match(page, /minLength="15"/i, 'the field refuses fewer than 15 characters');
    assert.doesNotMatch(page, /12 characters/);
    assert.match(page, /Forgot it\?/);
    assert.match(page, /Email me a link/);
  } finally { w.close(); }
  const bare = await passwordServer(['dee']);
  try {
    const page = (await bare.people.dee.get('/account')).body;
    assert.match(page, /New password \(15 to 128 characters\)/, 'the same rule without mail');
    assert.doesNotMatch(page, /Forgot it\?|Email me a link/, 'no mail, no link to ask for');
  } finally { bare.close(); }
});
