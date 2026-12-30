// Open sign-up for the alpha: a public front page, sign-up by an emailed link that opens the page where the password is chosen,
// behind Cloudflare Turnstile, limits per address and per person, a cap on accounts, and the operator's review of each account.
// The world (mail in a list, stand-ins for Turnstile and Have I Been Pwned) is in helpers-signup.js; everything else is the real server over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { startServer } from '../src/server.js';
import { serverSettings } from '../src/settings.js';
import { TERMS_VERSION } from '../src/settings.js';
import { run } from '../src/admin.js';
import { browser } from './helpers.js';
import { world, HTML, PASSWORD, BREACHED } from './helpers-signup.js';

test('front page: a stranger reads what it is and can sign up; only this page may be indexed', async () => {
  const w = await world();
  try {
    const out = browser(w.base);
    const home = await out.get('/');
    assert.equal(home.status, 200);
    assert.match(home.body, /Share an HTML page/); assert.match(home.body, /Get an account/); assert.match(home.body, /type="email"/);
    for (const href of ['/terms', '/privacy', '/legal']) assert.match(home.body, new RegExp(`href="${href}"`));
    assert.match(home.body, /id="ts"/, 'the Turnstile widget is on the sign-up form');
    assert.match(home.body, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
    for (const p of ['/terms', '/privacy', '/legal']) assert.equal((await out.get(p)).status, 200, p);

    const raw = await fetch(`${w.base}/`);
    assert.doesNotMatch(raw.headers.get('x-robots-tag') ?? '', /noindex/);
    const csp = raw.headers.get('content-security-policy');
    assert.match(csp, /script-src 'nonce-[^']+' https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /frame-ancestors 'none'/);
    for (const p of ['/login', '/terms', '/privacy', '/legal', '/health']) assert.match((await fetch(`${w.base}${p}`)).headers.get('x-robots-tag') ?? '', /noindex/, `${p} is not indexed`);
    assert.equal((await out.get('/robots.txt')).body, 'User-agent: *\nAllow: /$\nDisallow: /\n');

    const ann = await w.join('ann.lefevre@example.org');
    await ann.b.post('/api/docs', { title: 'Plan du trimestre', html: HTML });
    const mine = await ann.b.get('/');
    assert.match(mine.body, /Plan du trimestre/); assert.doesNotMatch(mine.body, /Get an account/);
    assert.match((await fetch(`${w.base}/d/d1`, { redirect: 'manual' })).headers.get('location') ?? '', /^\/login/, 'documents stay behind sign-in');
  } finally { w.close(); }
});

// The alpha answered HEAD / with 401 while GET / answered 200: only GET was routed, so HEAD fell through to the sign-in check.
test('HEAD on the home page answers like GET, without the page, signed out and signed in; it never uses up an emailed link', async () => {
  const w = await world();
  try {
    // Date and framing differ between any two answers, and each page has its own script nonce.
    const comparable = (r) => Object.fromEntries([...r.headers].filter(([k]) => !['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(k))
      .map(([k, v]) => [k, k === 'content-security-policy' ? v.replace(/'nonce-[^']+'/g, "'nonce'") : v]));
    const both = async (p, cookie = '') => {
      const headers = { cookie };
      const get = await fetch(`${w.base}${p}`, { headers, redirect: 'manual' }); const page = await get.text();
      const head = await fetch(`${w.base}${p}`, { method: 'HEAD', headers, redirect: 'manual' });
      return { get, page, head, body: await head.text() };
    };

    const out = await both('/');
    assert.equal(out.head.status, 200);
    assert.equal(out.head.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(out.head.headers.get('x-robots-tag'), 'index, follow', 'the front page stays the one indexable page');
    assert.deepEqual(comparable(out.head), comparable(out.get));
    assert.equal(out.body, '');
    assert.match(out.page, /Get an account/, 'GET still sends the front page');

    const ann = await w.join('ann.lefevre@example.org');
    const cookie = ann.b.cookies().map(({ name, value }) => `${name}=${value}`).join('; ');
    const mine = await both('/', cookie);
    assert.equal(mine.head.status, 200);
    assert.deepEqual(comparable(mine.head), comparable(mine.get));
    assert.equal(mine.body, '');
    assert.doesNotMatch(mine.page, /Get an account/, 'signed in, the home page is the document list');

    const b = browser(w.base); const { token } = await w.ask(b, 'bruno.marchand@example.org');
    await fetch(`${w.base}/login/link?token=${encodeURIComponent(token)}`, { method: 'HEAD', redirect: 'manual' });
    assert.equal((await w.choose(b, token)).status, 200, 'the link still works after a HEAD request to it');
    assert.equal((await b.get('/api/me')).status, 200);
  } finally { w.close(); }
});

test('sign-up: Turnstile first, then the emailed link opens a page where the password is chosen; the operator hears of each account once', async () => {
  const w = await world({ env: { ALLOWED_DOMAINS: 'example.org' } });
  try {
    const b = browser(w.base);
    assert.equal((await w.ask(b, 'ann@example.org', null)).r.status, 400, 'no token');
    assert.equal((await w.ask(b, 'ann@example.org', 'forged')).r.status, 403, 'a token Cloudflare refuses');
    assert.equal(w.mail.length, 0, 'no mail before the check passes');
    assert.equal((await w.ask(b, 'eve@evil.org')).r.status, 403, 'the email domain rule still applies');
    assert.equal(w.mail.length, 0);

    const { r, token, mail } = await w.ask(b, 'Ann@example.org');
    assert.equal(r.status, 200); assert.ok(token);
    assert.match(mail.text, /30 minutes/); assert.match(mail.text, /create your Herculaneum account/i);
    assert.equal((await b.get('/api/me')).status, 401, 'asking for a link signs nobody in');
    assert.equal((await b.get(`/login/link?token=${token}`)).status, 200, 'opening the page uses nothing up');
    assert.match((await b.get(`/login/link?token=${token}`)).body, /Choose a password for <b>ann@example\.org<\/b>/);
    assert.equal((await b.get('/api/me')).status, 401, 'the page signs nobody in');
    assert.equal(w.mail.filter((m) => m.to === 'operator@example.org').length, 0, 'nothing to review before the account exists');

    assert.equal((await w.choose(b, token, 'too short')).status, 400);
    assert.equal((await w.choose(b, token, 'x'.repeat(129))).status, 400);
    assert.equal((await w.choose(b, token, BREACHED)).status, 400, 'a breached password is refused');
    const done = await w.choose(b, token);
    assert.equal(done.status, 200); assert.equal(done.body.created, true);
    assert.equal((await b.get('/api/me')).body.email, 'ann@example.org');
    const told = w.mail.filter((m) => m.to === 'operator@example.org');
    assert.equal(told.length, 1); assert.match(told[0].text, /ann@example\.org/); assert.match(told[0].text, /admin suspend ann@example\.org/);
    assert.equal(w.mail.filter((m) => m.to === 'ann@example.org').at(-1).subject, 'Your Herculaneum password changed', 'a mail on every set');

    assert.equal((await w.choose(browser(w.base), token)).status, 400, 'the link works once');
    assert.match((await browser(w.base).get(`/login/link?token=${token}`)).body, /already used or has expired/);
    const again = browser(w.base); const second = await w.ask(again, 'ann@example.org');
    assert.match(second.mail.text, /account already exists/i, 'the mail for a known address says so');
    assert.equal((await w.choose(again, second.token, 'une-autre-phrase-rare-71')).body.created, false);
    assert.equal(w.mail.filter((m) => m.to === 'operator@example.org').length, 1, 'choosing a new password is not a new account');
  } finally { w.close(); }
});

test('accounts are capped; a full service mails no link to a new address and refuses a link already sent', async () => {
  const w = await world({ env: { HERC_MAX_ACCOUNTS: '2' } });
  try {
    await w.join('ann@example.org');
    const late = browser(w.base); const pending = await w.ask(late, 'zoe@example.org');
    await w.join('bob@example.org');
    const full = await w.ask(browser(w.base), 'chloe@example.org');
    assert.equal(full.r.status, 200, 'the screen answers as for any address');
    assert.equal(full.token, null); assert.match(full.mail.text, /full/);
    const v = await w.choose(late, pending.token);
    assert.equal(v.status, 403); assert.match(v.body.message, /full/);
    assert.equal((await late.get('/api/me')).status, 401);
    const known = await w.ask(browser(w.base), 'ann@example.org');
    assert.ok(known.token, 'people who have an account can still choose a new password');
  } finally { w.close(); }
});

test('limits: emailed links and new accounts per address, documents and uploads per person and per address', async () => {
  const w = await world({ rates: { accountsPerIp: 2, linksPerIp: 4, linksPerAddress: 2 }, docRates: { createPerUser: 2, createPerIp: 3, bytesPerUser: 2000, bytesPerIp: 4000 } });
  try {
    // links per address: the third request for one address in a day is refused, before the shorter ten-minute rule
    const b = browser(w.base);
    assert.equal((await w.ask(b, 'ann@example.org')).r.status, 200);
    assert.equal((await w.ask(b, 'ann@example.org')).r.status, 200);
    const third = await w.ask(b, 'ann@example.org');
    assert.equal(third.r.status, 429); assert.match(third.r.body.message, /Try again later/);
    // links per caller address: the fourth link of the hour, whoever it is for
    assert.equal((await w.ask(b, 'bob@example.org')).r.status, 200);
    assert.equal((await w.ask(b, 'chloe@example.org')).r.status, 429, 'the hour allows four links from one address');
  } finally { w.close(); }

  const x = await world({ rates: { accountsPerIp: 2 }, docRates: { createPerUser: 2, createPerIp: 4, bytesPerUser: 2000, bytesPerIp: 4000 } });
  try {
    const ann = await x.join('ann@example.org'); const bob = await x.join('bob@example.org');
    const late = browser(x.base); const { token } = await x.ask(late, 'chloe@example.org');
    const refused = await x.choose(late, token);
    assert.equal(refused.status, 403, 'a third account from one address in a day'); assert.match(refused.body.message, /Too many accounts/);
    assert.equal((await late.get('/api/me')).status, 401);

    assert.equal((await ann.b.post('/api/docs', { title: 'Un', html: HTML })).status, 201);
    assert.equal((await ann.b.post('/api/docs', { title: 'Deux', html: HTML })).status, 201);
    assert.equal((await ann.b.post('/api/docs', { title: 'Trois', html: HTML })).status, 429, 'a person makes two documents an hour');
    assert.equal((await bob.b.post('/api/docs', { title: 'Quatre', html: HTML })).status, 201, 'another person still can');
    assert.equal((await bob.b.post('/api/docs', { title: 'Cinq', html: HTML })).status, 429, 'but the address has had four tries in the hour');
    assert.equal((await ann.b.get('/api/docs')).status, 200, 'reading is not limited by this');

    const big = `<p>${'x'.repeat(1500)}</p>`;
    assert.equal((await ann.b.post('/api/docs/d1/rewrite', { html: big })).status, 200);
    assert.equal((await ann.b.post('/api/docs/d1/rewrite', { html: big.replace('x', 'y') })).status, 429, 'about 2 KB of text an hour per person');
  } finally { x.close(); }
});

// F46: pages added from the home page count against the same hourly limits as POST /api/docs.
test('pages uploaded from the browser count against the hourly document and text limits', async () => {
  const x = await world({ docRates: { createPerUser: 2, createPerIp: 100, bytesPerUser: 2000, bytesPerIp: 100000 } });
  try {
    const ann = await x.join('ann@example.org'); const bob = await x.join('bob@example.org');
    const up = (who, name, html = HTML) => who.b.post('/api/docs/upload', { filename: name, html });
    assert.equal((await up(ann, 'un.html')).status, 201);
    assert.equal((await ann.b.post('/api/docs', { title: 'Deux', html: HTML })).status, 201, 'a page made the other way counts too');
    const no = await up(ann, 'trois.html');
    assert.equal(no.status, 429); assert.match(no.body.error, /try again later/);
    assert.equal((await up(bob, 'quatre.html')).status, 201, 'another person still can');
    assert.equal((await up(bob, 'big.html', `<p>${'x'.repeat(2500)}</p>`)).status, 429, 'about 2 KB of text an hour per person');
    assert.equal((await ann.b.get('/api/docs')).body.length, 2, 'a refused upload leaves nothing behind');
  } finally { x.close(); }
});

test('the operator reviews: suspended, unsuspended, denied and unconfirmed people on pages, API, bearer tokens and the device flow', async () => {
  let clock = Date.now(); // the three links an address may ask for in ten minutes are spent by then
  const w = await world({ now: () => clock });
  try {
    const ann = await w.join('ann@example.org');
    await ann.b.post('/api/docs', { title: 'Plan du trimestre', html: HTML });
    const link = (await ann.b.post('/api/docs/d1/access', { link: true })).body.link.replace(/^https?:\/\/[^/]+/, w.base);
    const bearer = async (state) => {
      const d = await w.device(ann.b);
      assert.equal(d.approved.status, 200, `${state}: the code is approved ${JSON.stringify([d.code, d.approved.body])}`);
      const token = (await d.poll()).body.access_token; assert.ok(token, state);
      return { authorization: `Bearer ${token}` };
    };
    // What a person can reach: pages, the API, a terminal's bearer token. `open` says whether they should get through.
    const reach = async (b, auth, open, state) => {
      const code = (r) => (open ? r.status === 200 : r.status === 401 || r.status === 302);
      for (const p of ['/d/d1', '/account', '/workspaces']) assert.ok(code(await b.get(p)), `${state}: page ${p}`);
      assert.equal((await b.get('/')).body.includes('Get an account'), !open, `${state}: the home page`);
      for (const p of ['/api/me', '/api/docs', '/api/docs/d1']) assert.ok(code(await b.get(p)), `${state}: API ${p}`);
      assert.equal((await browser(w.base).get('/api/docs/d1', auth)).status, open ? 200 : 401, `${state}: bearer token`);
    };

    const held = await bearer('confirmed');
    await reach(ann.b, held, true, 'confirmed');
    assert.equal((await fetch(link)).status, 200);

    // an approved code that is not yet exchanged
    const waiting = await w.device(ann.b);
    await w.admin('suspend', 'ann@example.org');
    await reach(ann.b, held, false, 'suspended');
    assert.equal((await fetch(link)).status, 404, 'suspended: the share link stops answering');
    assert.notEqual((await waiting.poll()).status, 200, 'suspended: an approved code gets no token');
    const again = browser(w.base); const asked = await w.ask(again, 'ann@example.org');
    assert.equal(asked.r.status, 200); assert.equal(asked.token, null, 'suspended: no link is sent, and the answer is the same');
    const old = browser(w.base); const lateLink = w.mail.length;
    await w.admin('unsuspend', 'ann@example.org');
    const fresh = await w.ask(old, 'ann@example.org'); assert.ok(fresh.token && w.mail.length > lateLink);
    await w.admin('suspend', 'ann@example.org');
    assert.equal((await w.choose(old, fresh.token)).status, 403);
    assert.equal((await old.get('/api/me')).status, 401, 'suspended: a link sent earlier opens nothing');

    await w.admin('unsuspend', 'ann@example.org');
    clock += 11 * 60_000;
    const back = await w.ask(ann.b, 'ann@example.org'); await w.choose(ann.b, back.token);
    const newToken = await bearer('unsuspended');
    await reach(ann.b, newToken, true, 'unsuspended');
    assert.equal((await fetch(link)).status, 404, 'unsuspended: links stay off until the operator allows them');

    // between the operator's flag and the sign-out of their sessions, nothing is approved for them either
    const live = await w.join('dora@example.org');
    w.engine.store.suspend(live.id, Date.now());
    const sneaky = await w.device(live.b);
    assert.equal(sneaky.approved.status, 403, 'suspended: a device code is not approved, session or not');
    assert.equal((await live.b.get('/api/me')).status, 401);
    w.engine.store.unsuspend(live.id);

    // unconfirmed: an account whose address was never confirmed holds no access, whatever session it has
    const bob = await w.join('bob@example.org'); const bobBearer = (await (async () => { const d = await w.device(bob.b); return { authorization: `Bearer ${(await d.poll()).body.access_token}` }; })());
    const db = w.authDb(); db.prepare('UPDATE "user" SET emailVerified = 0 WHERE email = ?').run('bob@example.org'); db.close();
    assert.equal((await bob.b.get('/api/me')).status, 401, 'unconfirmed: API');
    assert.equal((await bob.b.get('/account')).status, 302, 'unconfirmed: pages');
    assert.equal((await browser(w.base).get('/api/me', bobBearer)).status, 401, 'unconfirmed: bearer token');
    assert.equal((await w.device(bob.b)).approved.status, 403, 'unconfirmed: a real pending device code is not approved');

    // denied: the account is erased, and the links of documents only they owned die even when they had been allowed again; a co-owner keeps theirs
    await w.admin('allow-link', 'd1');
    assert.equal((await fetch(link)).status, 200);
    await ann.b.post('/api/docs', { title: 'Calendrier', html: HTML });
    const shared = (await ann.b.post('/api/docs/d2/access', { link: true })).body.link.replace(/^https?:\/\/[^/]+/, w.base);
    assert.equal((await ann.b.post('/api/docs/d2/members', { user: 'bob@example.org', role: 'owner' })).status, 200);
    await w.admin('deny', 'ann@example.org');
    await reach(ann.b, newToken, false, 'denied');
    assert.equal(await w.auth.findByEmail('ann@example.org'), null);
    assert.match(w.engine.store.getUser(ann.id).display_name, /^erased-/);
    assert.equal((await fetch(link)).status, 404);
    assert.equal((await fetch(shared)).status, 200, 'a document with another owner keeps its link');
    assert.equal(w.engine.doc('d2').members[bob.id].role, 'owner');
  } finally { w.close(); }
});

test('the first sign-in records the version of the terms and the date; later sign-ins keep it', async () => {
  const w = await world();
  try {
    const before = Date.now();
    const ann = await w.join('ann@example.org');
    const first = w.engine.store.termsOf(ann.id);
    assert.equal(first.version, TERMS_VERSION); assert.ok(first.at >= before && first.at <= Date.now());
    const b = browser(w.base); await w.choose(b, (await w.ask(b, 'ann@example.org')).token);
    assert.deepEqual(w.engine.store.termsOf(ann.id), first);
    const terms = (await browser(w.base).get('/terms')).body;
    assert.match(terms, new RegExp(`Version ${TERMS_VERSION}`));
    assert.match((await browser(w.base).get('/login')).body, /By signing in you accept the <a href="\/terms">terms<\/a> \(version /);
  } finally { w.close(); }
  const bare = await world({ env: { HERC_OPERATOR: '' } });
  try {
    const ann = await bare.join('ann@example.org');
    assert.equal(bare.engine.store.termsOf(ann.id), null, 'no terms are published, so none is accepted');
  } finally { bare.close(); }
});

test('passwords chosen on the link page or changed under Account are checked against breaches, sending a hash prefix only', async () => {
  const w = await world();
  try {
    const b = browser(w.base); const { token } = await w.ask(b, 'ann@example.org');
    const refused = await w.choose(b, token, BREACHED);
    assert.equal(refused.status, 400); assert.match(refused.body.message, /compromised/);
    assert.equal((await w.choose(b, token)).status, 200, 'a refused password leaves the link unused');
    const ann = { b, id: (await b.get('/api/me')).body.id };
    assert.equal(await w.auth.hasPassword(ann.id), true);
    const sha = createHash('sha1').update(BREACHED).digest('hex').toUpperCase();
    assert.equal(w.hibp.urls[0], `https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`);
    const changed = await b.post('/api/account/password', { current: PASSWORD, password: BREACHED });
    assert.equal(changed.status, 400); assert.match(changed.body.message, /compromised/);
    assert.equal((await b.post('/api/account/password', { current: PASSWORD, password: 'une-autre-phrase-rare-71' })).status, 200);
    for (const u of w.hibp.urls) assert.match(u, /\/range\/[0-9A-F]{5}$/, 'five characters of the hash, nothing else');
    assert.equal((await b.post('/api/auth/change-password', { currentPassword: 'une-autre-phrase-rare-71', newPassword: 'une-troisieme-phrase-44' })).status, 404, 'one route changes passwords: the Account page');
    assert.equal((await b.post('/api/auth/verify-password', { password: 'une-autre-phrase-rare-71' })).status, 404, 'no route checks a password around the pause');
    assert.equal((await browser(w.base).post('/api/auth/herc/password', { userId: ann.id, password: 'x'.repeat(20) })).status, 404, 'the password endpoint has no address on the web');
  } finally { w.close(); }
});

test('admin users: sign-up date, confirmed state, terms and usage of each account', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann@example.org'); await w.join('bob@example.org');
    await ann.b.post('/api/docs', { title: 'Plan du trimestre', html: HTML });
    const db = w.authDb(); db.prepare('UPDATE "user" SET emailVerified = 0 WHERE email = ?').run('bob@example.org'); db.close();
    await w.admin('suspend', 'bob@example.org');
    const rows = await w.admin('users');
    const today = new Date().toISOString().slice(0, 10);
    const a = rows.find((r) => r.email === 'ann@example.org'); const b = rows.find((r) => r.email === 'bob@example.org');
    assert.deepEqual({ ...a, bytes: undefined }, { email: 'ann@example.org', signedUp: today, confirmed: true, password: true, suspended: false, terms: { version: TERMS_VERSION, on: today }, docs: 1, bytes: undefined });
    assert.ok(a.bytes >= HTML.length);
    assert.equal(b.confirmed, false); assert.equal(b.suspended, true); assert.equal(b.docs, 0);
  } finally { w.close(); }
});

test('a company server (sign-up limited to its domains) keeps its defaults: no front page, no alpha limits', async () => {
  const w = await world({ env: { ALLOWED_DOMAINS: 'example.org' }, rates: { accountsPerIp: 1, linksPerIp: 1, linksPerAddress: 1 }, docRates: { createPerUser: 1, createPerIp: 1, bytesPerUser: 100, bytesPerIp: 100 } });
  try {
    const home = await fetch(`${w.base}/`, { redirect: 'manual' });
    assert.equal(home.status, 302); assert.match(home.headers.get('location'), /^\/login/);
    const ann = await w.join('ann@example.org');
    for (const who of ['bob@example.org', 'chloe@example.org']) assert.ok((await w.join(who)).id, `${who} gets an account despite one link and one account per address`);
    for (const t of ['Un', 'Deux', 'Trois']) assert.equal((await ann.b.post('/api/docs', { title: t, html: HTML.repeat(3) })).status, 201, t);
    assert.equal((await ann.b.post('/api/docs/d1/rewrite', { html: HTML.repeat(5) })).status, 200);
  } finally { w.close(); }
});

// Legal pages and abuse reports (F58): the texts carry the operator's details, anyone can report a page,
// the operator is mailed about it, and the owner is told why a document was taken down.
const DETAILS = { HERC_ADDRESS: 'Musterstraße 12, 10115 Berlin, Germany', HERC_PHONE: '+49 30 1234 5678', HERC_REGISTRATION: 'Amtsgericht Charlottenburg, HRB 123456 B; VAT ID DE123456789', HERC_DIRECTOR: 'Camille Lumière', HERC_HOST: 'Hôte Cloud SAS, 1 avenue de la Gare, 59100 Roubaix, France', HERC_MAIL_PROVIDER: 'Courrier Sûr SAS' };
/** The text of a legal page's main part as a reader sees it (the window title also names the operator): tags removed, < and > decoded. */
async function legalText(w, p) {
  const r = await browser(w.base).get(p); assert.equal(r.status, 200, p);
  return r.body.split('<main>')[1].replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

test('terms, privacy and the legal notice name the operator, the host and the retention', async () => {
  const w = await world({ env: { ...DETAILS, HERC_OPERATOR: 'Lumière <Digital> GmbH' } });
  try {
    const b = browser(w.base);
    const terms = await legalText(w, '/terms'), privacy = await legalText(w, '/privacy'), notice = await legalText(w, '/legal');
    for (const t of [terms, privacy, notice]) { assert.doesNotMatch(t, /\{\{|Still to complete|not set/); assert.match(t, /Lumière <Digital> GmbH/); assert.match(t, /Musterstraße 12, 10115 Berlin, Germany/); assert.match(t, /contact@example\.org/); }
    assert.match((await b.get('/terms')).body.split('<main>')[1], /Lumière &lt;Digital&gt; GmbH/, 'escaped');
    assert.match(privacy, /Courrier Sûr SAS/); assert.match(privacy, /Hôte Cloud SAS, 1 avenue de la Gare/); assert.match(privacy, /5 weeks/);
    assert.match(terms, new RegExp(`Version ${TERMS_VERSION}`));
    assert.equal((await b.get('/legal-notice')).location, '/legal');
    assert.match((await b.get('/')).body, /href="\/legal"/);
  } finally { w.close(); }
  const bare = await world({ env: { HERC_OPERATOR: '' } });
  try { assert.equal((await browser(bare.base).get('/legal')).status, 404); } finally { bare.close(); }
});

// The operator is established in Berlin (F58): the legal notice is an Impressum under section 5 of the German DDG,
// the terms choose German law and the Berlin courts, and the privacy page names the Berlin authority and says the server is in France.
test('the legal notice is an Impressum, the terms choose German law and Berlin courts, the privacy page names the Berlin authority', async () => {
  const company = await world({ env: { ...DETAILS, HERC_OPERATOR: 'Lumière Digital GmbH' } });
  try {
    const notice = await legalText(company, '/legal');
    assert.match(notice, /Legal notice \(Impressum\)/); assert.match(notice, /Information under section 5 of the German Digital Services Act/);
    assert.match(notice, /Lumière Digital GmbH\s+Musterstraße 12, 10115 Berlin, Germany/);
    assert.match(notice, /Email: contact@example\.org\s+Telephone: \+49 30 1234 5678/);
    assert.match(notice, /Amtsgericht Charlottenburg, HRB 123456 B; VAT ID DE123456789/); assert.match(notice, /Represented by: Camille Lumière/);
    assert.doesNotMatch(notice, /Publication director|Hôte Cloud/, 'French publisher details are gone; the host is named on the privacy page');
    const terms = await legalText(company, '/terms');
    assert.match(terms, /governed by the law of the Federal Republic of Germany/); assert.match(terms, /the courts of Berlin, Germany, have jurisdiction/);
    assert.doesNotMatch(terms, /French law|operator's place of business/);
    const privacy = await legalText(company, '/privacy');
    assert.match(privacy, /Berliner Beauftragte für Datenschutz und Informationsfreiheit\), Alt-Moabit 59-61, 10555 Berlin, Germany/);
    assert.match(privacy, /The server is in a data centre in France\./); assert.doesNotMatch(privacy, /CNIL/);
  } finally { company.close(); }
  // An individual has no register entry, VAT number or representative: those lines are left out, not shown as missing.
  const person = await world({ env: { HERC_OPERATOR: 'Erika Mustermann', HERC_ADDRESS: 'Beispielweg 3, 12045 Berlin, Germany', HERC_PHONE: '+49 30 9876 5432' } });
  try {
    const notice = await legalText(person, '/legal');
    assert.match(notice, /Erika Mustermann\s+Beispielweg 3, 12045 Berlin, Germany/); assert.match(notice, /Telephone: \+49 30 9876 5432/);
    assert.doesNotMatch(notice, /Represented by|Register and VAT|not set|\{\{/);
  } finally { person.close(); }
});

// Since passwords (F68) the emailed link signs nobody in: the terms must say how a person signs in now, or they tell readers something false.
test('the terms say sign-in is by password, and the emailed link proves the address and opens the page where the password is chosen', async () => {
  const w = await world({ env: { HERC_OPERATOR: 'Lumière Digital GmbH' } });
  try {
    const terms = await legalText(w, '/terms');
    assert.match(terms, /You sign in with your email address and a password/);
    assert.match(terms, /A link sent to your email address proves that it is yours and opens the page where you choose your password; if you forget your password, ask for a new link\./);
  } finally { w.close(); }
});

// The host and the mail provider are named only from HERC_HOST and HERC_MAIL_PROVIDER (F24, F58): unset, the privacy page says so.
test('the privacy page names the host and the mail provider only from their settings', async () => {
  const w = await world({ env: { ...DETAILS, HERC_OPERATOR: 'Lumière Digital GmbH', HERC_HOST: '', HERC_MAIL_PROVIDER: '' } });
  try {
    const privacy = await legalText(w, '/privacy');
    assert.match(privacy, /The hosting provider of the server: \(hosting provider not set\)\./);
    assert.match(privacy, /and operator mails: \(mail provider not set\)\./);
  } finally { w.close(); }
});

test('sign-up and front pages show the terms version that is recorded', async () => {
  const w = await world();
  try {
    const out = browser(w.base);
    for (const p of ['/', '/login']) assert.match((await out.get(p)).body, new RegExp(`terms</a> \\(version ${TERMS_VERSION}\\)`), p);
    const ann = await w.join('ann.lefevre@example.org');
    assert.match(await w.admin('users').then((u) => JSON.stringify(u)), new RegExp(`"version":"${TERMS_VERSION}"`));
  } finally { w.close(); }
});

test('a page can be reported from the share page, signed out or in, and from the document page; the operator is mailed', async () => {
  const w = await world({ env: { ...DETAILS, HERC_TRUST_PROXY: '1' } });
  try {
    const ann = await w.join('ann.lefevre@example.org');
    const bob = await w.join('bob.martin@example.org');
    const doc = (await ann.b.post('/api/docs', { title: 'Plan', html: HTML })).body.id;
    const { link } = (await ann.b.post(`/api/docs/${doc}/access`, { link: true })).body;
    const shared = (await browser(w.base).get(new URL(link).pathname)).body;
    assert.match(shared, /<a href="#" id="report">Report this page<\/a>/); assert.match(shared, /href="\/legal"/);
    assert.match((await ann.b.get(`/d/${doc}`)).body, /id="report"/);
    const before = w.mail.length;
    const post = (b, p, origin = w.base) => b.post(p, { reason: 'hameçonnage' }, { origin });
    assert.equal((await post(browser(w.base), new URL(link).pathname + '/report', 'https://evil.test')).status, 403);
    assert.equal((await post(browser(w.base), new URL(link).pathname + '/report')).status, 201, 'signed out');
    assert.equal((await post(ann.b, `/api/docs/${doc}/report`)).status, 201, 'from the document page');
    assert.equal((await post(bob.b, `/api/docs/${doc}/report`)).status, 404, 'no access, no report');
    const sent = w.mail.slice(before).filter((m) => m.subject === 'Herculaneum: a page was reported');
    assert.equal(sent.length, 2); assert.equal(sent[0].to, 'operator@example.org');
    assert.match(sent[0].text, new RegExp(`${doc} \\(Plan\\)`)); assert.match(sent[0].text, /hameçonnage/); assert.match(sent[1].text, /ann\.lefevre@example\.org/);
    assert.equal((await w.admin('reports')).length, 2);
    // Each request comes from another address, so only the per-account limit (5 an hour; one used above) can stop the signed-in reporter.
    const from = (n) => ({ origin: w.base, 'x-forwarded-for': `203.0.113.${n}` });
    const statuses = []; for (let i = 0; i < 5; i++) statuses.push((await ann.b.post(`/api/docs/${doc}/report`, { reason: 'x' }, from(i + 1))).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 429], 'the sixth signed-in report of the hour is refused');
    // Reports from the share page by many addresses are all stored, but the operator gets at most 20 mails an hour.
    const mails0 = w.mail.filter((m) => m.subject === 'Herculaneum: a page was reported').length;
    for (let i = 0; i < 25; i++) { const r = await browser(w.base).post(new URL(link).pathname + '/report', { reason: 'y' }, from(100 + i)); assert.equal(r.status, 201, JSON.stringify([i, r.body])); }
    assert.equal(w.mail.filter((m) => m.subject === 'Herculaneum: a page was reported').length, 20, `${mails0} before; capped at 20 in the hour`);
    assert.equal((await w.admin('reports')).length, 2 + 4 + 25);
  } finally { w.close(); }
});

test('taking a document down emails its owner the reason and how to contest it, and a mail failure does not undo it', async () => {
  const w = await world({ env: { ...DETAILS } });
  try {
    const ann = await w.join('ann.lefevre@example.org');
    const doc = (await ann.b.post('/api/docs', { title: 'Plan', html: HTML })).body.id;
    const { link } = (await ann.b.post(`/api/docs/${doc}/access`, { link: true })).body;
    const sent = []; const said = [];
    const env = { HERC_DATA: w.dir, HERC_WORKSPACES: 'multi', SMTP_URL: 'smtp://unused', MAIL_FROM: 'herculaneum@example.org', HERC_PASSWORD: '1', HERC_CONTACT: 'contact@example.org', HERC_OPERATOR: 'Maison Lumière SAS' };
    await run(['takedown', doc, 'phishing page imitating a bank'], { env, out: (x) => said.push(x), mailer: async (m) => { sent.push(m); } });
    assert.equal(sent.length, 1); assert.equal(sent[0].to, 'ann.lefevre@example.org');
    assert.match(sent[0].text, /Reason: phishing page imitating a bank/); assert.match(sent[0].text, /contest it: write to contact@example\.org/); assert.equal(sent[0].replyTo, 'contact@example.org');
    assert.match(said.at(-1), /1 of 1 owners emailed/);
    assert.equal((await fetch(link)).status, 404);
    await run(['allow-link', doc], { env, out: () => {} });
    // Without HERC_CONTACT the owner is told to write to MAIL_REPLY_TO, not to the unread sending address.
    const bare = { ...env, HERC_CONTACT: '', MAIL_REPLY_TO: 'support@example.org' }; const sentBare = [];
    await run(['takedown', doc, 'no contact'], { env: bare, out: () => {}, mailer: async (m) => { sentBare.push(m); } });
    assert.match(sentBare[0].text, /contest it: write to support@example\.org/); assert.equal(sentBare[0].replyTo, 'support@example.org');
    await run(['allow-link', doc], { env, out: () => {} });
    await run(['takedown', doc, 'again'], { env, out: (x) => said.push(x), mailer: async () => { throw new Error('smtp down'); } });
    assert.match(said.at(-1), /0 of 1 owners emailed, 1 failed/);
    assert.equal((await fetch(link)).status, 404, 'still down');
  } finally { w.close(); }
});

// The terms promise that the operator announces a new version by email; version 2026-12-30 is the first to need it.
test('admin terms-notice emails each account that accepted an earlier version of the terms once, saying what changed; without --send it sends nothing', async () => {
  const w = await world({ env: { HERC_PASSWORD: '1' } });
  try {
    const ann = await w.join('ann.lefevre@example.org'); const bob = await w.join('bob.martin@example.org');
    await w.join('chloe.durand@example.org');
    await w.admin('add-user', 'dan.moreau@example.org');
    // Ann and Bob signed up before this version, as the alpha's first accounts did under version 2026-12-26.
    const db = new DatabaseSync(path.join(w.dir, 'herculaneum.db'));
    for (const id of [ann.id, bob.id]) db.prepare('UPDATE kv SET v = ? WHERE k = ?').run(JSON.stringify({ version: '2026-12-26', at: Date.parse('2026-12-28T09:30:00Z') }), `terms.${id}`);
    db.close();
    const env = { HERC_DATA: w.dir, HERC_WORKSPACES: 'multi', SMTP_URL: 'smtp://unused', MAIL_FROM: 'herculaneum@example.org', HERC_OPERATOR: 'Maison Lumière SAS', HERC_CONTACT: 'contact@example.org', HERC_PUBLIC_URL: 'https://herculaneum.example' };
    const sent = []; const said = [];
    const notice = (args, mailer) => run(['terms-notice', ...args], { env, out: (x) => said.push(x), mailer });

    await notice([], async (m) => { sent.push(m); });
    assert.equal(sent.length, 0, 'a dry run sends nothing');
    assert.match(said.at(-1), /^To: ann\.lefevre@example\.org, bob\.martin@example\.org$/m);
    await notice(['--send'], async (m) => { if (m.to === 'bob.martin@example.org') throw new Error('451 4.7.1 try again later'); sent.push(m); });
    assert.match(said.at(-1), /emailed 1 of 2; not sent to bob\.martin@example\.org/);
    await notice(['--send'], async (m) => { sent.push(m); });
    await notice(['--send'], async (m) => { sent.push(m); });
    assert.deepEqual(sent.map((m) => m.to), ['ann.lefevre@example.org', 'bob.martin@example.org'], 'one mail each; Chloe accepted this version and Dan has accepted none');
    const changes = fs.readFileSync(new URL(`../legal/changes/${TERMS_VERSION}.txt`, import.meta.url), 'utf8').trim();
    for (const m of sent) {
      assert.equal(m.subject, `Herculaneum's terms of use have a new version, ${TERMS_VERSION}`);
      assert.ok(m.text.includes(`What changed\n\n${changes}\n`), 'the mail says what changed');
      assert.match(m.text, /^The terms: https:\/\/herculaneum\.example\/terms$/m);
      assert.equal(m.replyTo, 'contact@example.org');
    }
  } finally { w.close(); }
});

// Reported by the captain: an account made by the old emailed-link sign-in showed as its account ID. That sign-in saved the name "".
test('an account whose saved name is empty shows the part of its address before @, never its ID; a restart repairs both databases', async () => {
  const w = await world();
  try {
    const ann = await w.join('ann.lefevre@example.org');
    const doc = (await ann.b.post('/api/docs', { title: 'Plan du trimestre', html: HTML })).body.id;
    const bob = await w.join('bob.durand@example.org');
    await ann.b.post(`/api/docs/${doc}/members`, { user: 'bob.durand@example.org', role: 'editor' });
    const db = w.authDb(); db.prepare(`UPDATE "user" SET name = '' WHERE id = ?`).run(bob.id); db.close();
    const me = await bob.b.get('/api/me');
    assert.equal(me.body.name, 'bob.durand');
    assert.equal((await ann.b.get(`/api/docs/${doc}/names`)).body[bob.id], 'bob.durand');
    const bobRow = (await ann.b.get(`/api/docs/${doc}/members`)).body.members.find((m) => m.id === bob.id);
    assert.equal(bobRow.name, 'bob.durand');

    // Someone who never signs in again: both copies hold "" until the next start.
    w.engine.store.q('UPDATE users SET display_name = ? WHERE id = ?').run('', bob.id);
    w.engine.store.setDisplayName(bob.id, '   ');
    assert.equal(w.engine.store.getUser(bob.id).display_name, '', 'a blank name is ignored');
    const db2 = w.authDb(); db2.prepare(`UPDATE "user" SET name = '' WHERE id = ?`).run(bob.id); db2.close();
    const again = await startServer({ port: 0, dataDir: w.dir, dbFile: path.join(w.dir, 'herculaneum.db'), config: w.config, settings: serverSettings({ HERC_WORKSPACES: 'multi' }), mailer: async () => {} });
    try {
      assert.equal(again.engine.store.getUser(bob.id).display_name, 'bob.durand');
      const db3 = w.authDb(); assert.equal(db3.prepare('SELECT name FROM "user" WHERE id = ?').get(bob.id).name, 'bob.durand'); db3.close();
    } finally { again.server.close(); }
  } finally { w.close(); }
});
