// The sign-in link travels by real SMTP: a sink on a local port stands in for the mail provider, and the server uses its own mailer (nodemailer).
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

test('the sign-in link is delivered by SMTP and signs the person in', async () => {
  const smtp = await sink();
  const app = await startServer({ port: 0, config: authConfig({ SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: 'herculaneum@example.org' }) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const b = browser(base);
    assert.equal((await b.post('/api/auth/sign-in/magic-link', { email: 'ann.lefevre@example.org', callbackURL: '/' })).status, 200);
    for (let i = 0; i < 100 && !smtp.messages.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /To: ann\.lefevre@example\.org/i); assert.match(smtp.messages[0], /From: herculaneum@example\.org/i);
    const token = new URL(smtp.messages[0].match(/https?:\/\/\S+/)[0]).searchParams.get('token');
    assert.ok(token);
    await b.get(`/api/auth/magic-link/verify?token=${token}&callbackURL=%2F&errorCallbackURL=%2Flogin`);
    assert.equal((await b.get('/api/me')).body.email, 'ann.lefevre@example.org');
  } finally { app.server.close(); smtp.close(); }
});
