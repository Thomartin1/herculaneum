// The emailed link travels by real SMTP: a sink on a local port stands in for the mail provider, and the server uses its own mailer (nodemailer).
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startServer } from '../src/server.js';
import { authConfig } from '../src/auth.js';
import { browser } from './helpers.js';

/** Just enough SMTP to accept one message and keep what was sent. */
async function sink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let data = ''; let body = false; let buf = '';
    const say = (l) => sock.write(`${l}\r\n`);
    say('220 sink ESMTP');
    sock.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (body) { if (line === '.') { body = false; messages.push(data); data = ''; say('250 queued'); } else data += `${line}\n`; continue; }
        if (/^(EHLO|HELO)/i.test(line)) say('250 sink');
        else if (/^DATA/i.test(line)) { body = true; say('354 go'); }
        else if (/^QUIT/i.test(line)) { say('221 bye'); sock.end(); }
        else say('250 ok');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, messages, close: () => server.close() };
}

test('the emailed link is delivered by SMTP and opens the page where the person chooses a password and is signed in', async () => {
  const smtp = await sink();
  const app = await startServer({ port: 0, config: authConfig({ SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: 'herculaneum@example.org' }) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const b = browser(base);
    assert.equal((await b.post('/api/auth/herc/link', { email: 'ann.lefevre@example.org' })).status, 200);
    for (let i = 0; i < 100 && !smtp.messages.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /To: ann\.lefevre@example\.org/i); assert.match(smtp.messages[0], /From: herculaneum@example\.org/i);
    // A long line travels quoted-printable, as any mail client undoes it.
    const text = smtp.messages[0].replace(/=\n/g, '').replace(/=3D/g, '=');
    const token = new URL(text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
    assert.ok(token);
    assert.equal((await b.get('/api/me')).status, 401, 'the link alone signs nobody in');
    assert.equal((await b.post('/api/auth/herc/link/complete', { token, password: 'une-phrase-peu-probable-93' })).status, 200);
    assert.equal((await b.get('/api/me')).body.email, 'ann.lefevre@example.org');
  } finally { app.server.close(); smtp.close(); }
});

// MAIL_REPLY_TO (HERC-162 part reply-to): the mail sent from MAIL_FROM names a person-read address; unset adds nothing.
async function linkMail(env) {
  const smtp = await sink();
  const app = await startServer({ port: 0, config: authConfig({ SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: 'herculaneum@example.org', ...env }) });
  try {
    await browser(`http://127.0.0.1:${app.port}`).post('/api/auth/herc/link', { email: 'ann.lefevre@example.org' });
    for (let i = 0; i < 100 && !smtp.messages.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(smtp.messages.length, 1);
    return smtp.messages[0];
  } finally { app.server.close(); smtp.close(); }
}

test('MAIL_REPLY_TO is the Reply-To of the emailed link', async () => {
  assert.match(await linkMail({ MAIL_REPLY_TO: 'support@example.org' }), /^Reply-To: support@example\.org$/mi);
});

test('an empty MAIL_REPLY_TO adds no Reply-To', async () => {
  assert.doesNotMatch(await linkMail({ MAIL_REPLY_TO: '' }), /^Reply-To:/mi);
  assert.doesNotMatch(await linkMail({}), /^Reply-To:/mi);
});

test('a message with its own Reply-To keeps it over MAIL_REPLY_TO (the takedown mail keeps HERC_CONTACT)', async () => {
  const smtp = await sink();
  try {
    const { createMailer } = await import('../src/mail.js');
    await createMailer(`smtp://127.0.0.1:${smtp.port}`, 'herculaneum@example.org', 'support@example.org')({ to: 'a@example.org', subject: 's', text: 't', replyTo: 'contact@example.org' });
    assert.match(smtp.messages[0], /^Reply-To: contact@example\.org$/mi);
    assert.doesNotMatch(smtp.messages[0], /support@example\.org/);
  } finally { smtp.close(); }
});

test('MAIL_REPLY_TO that is not one address stops the server from starting', () => {
  assert.throws(() => authConfig({ SMTP_URL: 'smtp://unused', MAIL_FROM: 'h@example.org', MAIL_REPLY_TO: 'a@example.org, b@example.org' }), /MAIL_REPLY_TO/);
});
