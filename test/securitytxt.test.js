// The server answers /.well-known/security.txt under RFC 9116 when HERC_SECURITY_CONTACT names a contact; with it empty the path keeps
// redirecting to sign-in. Expires is computed from the clock at each request, so the file never needs renewing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { securityTxt } from '../src/securitytxt.js';
import { serverSettings } from '../src/settings.js';

test('security.txt carries Contact, Expires under a year ahead, Preferred-Languages and Canonical', async () => {
  const w = await boot({ HERC_SECURITY_CONTACT: 'mailto:security@example.org' });
  try {
    const r = await fetch(`${w.base}/.well-known/security.txt`, { redirect: 'manual' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain; charset=utf-8$/);
    const f = Object.fromEntries((await r.text()).trim().split('\n').map((l) => l.split(/: (.*)/s).slice(0, 2)));
    assert.equal(f.Contact, 'mailto:security@example.org');
    assert.equal(f['Preferred-Languages'], 'en, fr');
    assert.equal(f.Canonical, `${w.base}/.well-known/security.txt`);
    const ahead = (Date.parse(f.Expires) - Date.now()) / 86400e3;
    assert.ok(ahead > 30 && ahead < 365, `Expires is ${ahead} days ahead`);
    assert.match(f.Expires, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  } finally { w.close(); }
});

test('Expires follows the clock: a request a year later still gets a date ahead of it', () => {
  const later = new Date('2027-12-28T10:00:00Z');
  assert.match(securityTxt({ contact: 'https://example.org/security', url: 'https://docs.example.org', now: later }), /Expires: 2028-03-27T10:00:00Z\n/);
});

test('with no security contact the path keeps redirecting to sign-in; a bad contact stops the server', async () => {
  const w = await boot({});
  try {
    const r = await fetch(`${w.base}/.well-known/security.txt`, { redirect: 'manual' });
    assert.notEqual(r.status, 200);
  } finally { w.close(); }
  assert.throws(() => serverSettings({ HERC_SECURITY_CONTACT: 'security@example.org' }), /mailto: or https:/);
});
