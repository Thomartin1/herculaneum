// The backup heartbeat (deploy/herc-heartbeat.sh) against stand-ins for date and the mail sender. Intent: the
// captain's goal that someone hears within about half an hour when the nightly backup stops: one mail when the last
// success is older than 26 hours, one when it recovers, never one every hour in between.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEPLOY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy');
const T0 = Date.UTC(2026, 11, 29, 3, 0, 0) / 1000; // a night's backup finished at 03:00 UTC
const H = 3600;

function rig({ mailFails = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-heartbeat-'));
  const bin = path.join(root, 'bin'); const state = path.join(root, 'state'); const app = path.join(root, 'app');
  for (const d of [bin, app]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(app, '.env'), 'HERC_NOTIFY=ops@example.org\n');
  const mails = path.join(root, 'mails.log');
  const clock = path.join(root, 'now');
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  put('date', `cat '${clock}'`);
  // herc-mail.py is called as: python3 -I herc-mail.py <env> <subject> <text>
  put('python3', `echo "$4|$5" >> '${mails}'; ${mailFails ? 'exit 1' : 'exit 0'}`);
  return {
    state,
    at: (hoursAfterT0) => fs.writeFileSync(clock, String(T0 + hoursAfterT0 * H)),
    success: (hoursAfterT0) => { fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'last-success'), String(T0 + hoursAfterT0 * H)); },
    run: () => spawnSync('/bin/sh', [path.join(DEPLOY, 'herc-heartbeat.sh')], {
      env: { PATH: `${bin}:${process.env.PATH}`, HERC_APP: app, HERC_BACKUP_STATE: state },
      encoding: 'utf8',
    }),
    mails: () => (fs.existsSync(mails) ? fs.readFileSync(mails, 'utf8').trim().split('\n').map((l) => l.split('|')[0]) : []),
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('mails once when the last success passes 26 hours, once on recovery, and stays quiet between', () => {
  const t = rig();
  try {
    t.success(0);
    t.at(25); assert.equal(t.run().status, 0); assert.deepEqual(t.mails(), []);
    t.at(27); assert.equal(t.run().status, 0); assert.deepEqual(t.mails(), ['Herculaneum backup is late']);
    t.at(28); assert.equal(t.run().status, 0); assert.equal(t.mails().length, 1, 'no second mail for the same outage');
    t.success(29); t.at(30); assert.equal(t.run().status, 0);
    assert.deepEqual(t.mails(), ['Herculaneum backup is late', 'Herculaneum backup is back']);
    t.at(31); t.run(); assert.equal(t.mails().length, 2, 'no second recovery mail');
  } finally { t.done(); }
});

test('a mail that could not be sent is tried again the next hour', () => {
  const bad = rig({ mailFails: true });
  try {
    bad.success(0); bad.at(27);
    const r = bad.run();
    assert.equal(r.status, 1);
    assert.equal(fs.existsSync(path.join(bad.state, 'alerted')), false);
    assert.deepEqual(bad.mails(), ['Herculaneum backup is late'], 'the send was attempted');
    bad.run(); assert.equal(bad.mails().length, 2, 'attempted again');
  } finally { bad.done(); }
});

test('a server with no recorded success is measured from the first check, not alarmed at once', () => {
  const t = rig();
  try {
    t.at(0); assert.equal(t.run().status, 0); assert.deepEqual(t.mails(), []);
    t.at(25); t.run(); assert.deepEqual(t.mails(), []);
    t.at(27); t.run(); assert.deepEqual(t.mails(), ['Herculaneum backup is late']);
  } finally { t.done(); }
});
