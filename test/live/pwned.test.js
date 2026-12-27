// Opt-in and needs internet: npm run test:live. It asks the real Have I Been Pwned service, which npm test and npm run check
// never reach (test/signup.test.js answers for it with a stand-in), so it sits in test/live/, which they do not collect.
// Run it when the breach check, its settings or Better Auth change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startServer } from '../../src/server.js';
import { authConfig } from '../../src/auth.js';
import { browser } from '../helpers.js';

// In the real corpus: its SHA-1 suffix was listed 21,613 times in range 648B5 when this test was written.
const BREACHED = 'password1234567';

test('live: a password set under Account is checked against the real Have I Been Pwned', async () => {
  const mail = [];
  const config = authConfig({ SMTP_URL: 'smtp://unused', MAIL_FROM: 'herculaneum@example.org', HERC_PASSWORD: '1', ALLOWED_DOMAINS: 'example.org' });
  const app = await startServer({ port: 0, config, mailer: async (m) => mail.push(m) });
  try {
    const a = browser(`http://127.0.0.1:${app.port}`);
    await a.post('/api/auth/sign-in/magic-link', { email: 'ann@example.org', callbackURL: '/' });
    const token = new URL(mail[0].text.match(/https?:\S+/)[0]).searchParams.get('token');
    await a.get(`/api/auth/magic-link/verify?token=${token}&callbackURL=%2F&errorCallbackURL=%2Flogin`);
    assert.equal((await a.get('/api/me')).body.email, 'ann@example.org');

    const refused = await a.post('/api/account/password', { password: BREACHED });
    assert.equal(refused.status, 400);
    assert.match(refused.body.message, /compromised/, 'the service lists this password, so it is refused');
    // A password manager's kind of password, new on every run, so that no breach can hold it. An unreachable service refuses it too.
    const set = await a.post('/api/account/password', { password: randomBytes(18).toString('base64url') });
    assert.equal(set.status, 200, `a password in no breach is accepted (${set.body?.message ?? ''})`);
  } finally { app.server.close(); }
});
