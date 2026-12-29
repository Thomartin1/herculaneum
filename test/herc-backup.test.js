// The server's backup script (deploy/herc-backup.sh), run against stand-ins for docker, flock, age, rclone, tar, df
// and date. Intent: a defect seen on the alpha server's first live release check on 28 Dec 2026. A backup started at
// 11:35:10 UTC while an update held the shared lock waited until 11:36:53, then uploaded under the name it had taken
// at start, 20261228-1135: the name of the copy the update had made just before installing, which its upload replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEPLOY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy');
const STARTED = Date.UTC(2026, 11, 28, 11, 35, 10) / 1000;
const LOCK_FREED = Date.UTC(2026, 11, 28, 11, 36, 53) / 1000;

function stub(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

test('a backup that waited for an update names its copy when it gets the lock, so the update\'s copy is kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-backup-'));
  try {
    const mk = (p) => { fs.mkdirSync(path.join(root, p), { recursive: true }); return path.join(root, p); };
    const app = mk('app'); const conf = mk('conf'); const bin = mk('bin');
    const log = path.join(root, 'calls.log');
    const locked = path.join(root, 'locked');
    fs.writeFileSync(path.join(app, '.env'), 'HERC_NOTIFY=ops@example.org\n', { mode: 0o600 });
    fs.writeFileSync(path.join(conf, 'target'), 'REMOTE=store:herc-backups\n');
    // The clock reads the start time until flock returns, then the time the update let the lock go.
    stub(bin, 'flock', `touch '${locked}'`);
    stub(bin, 'date', `for a; do f=$a; done; if [ -e '${locked}' ]; then t=${LOCK_FREED}; else t=${STARTED}; fi
/bin/date -u -r "$t" "$f" 2>/dev/null || /bin/date -u -d "@$t" "$f"`);
    stub(bin, 'docker', `echo "docker $*" >> '${log}'`);
    stub(bin, 'df', `printf 'Use%%\\n 44%%\\n'`);
    stub(bin, 'tar', 'exit 0');
    stub(bin, 'age', 'for a; do [ "$prev" = -o ] && : > "$a"; prev=$a; done');
    stub(bin, 'rclone', `echo "rclone $*" >> '${log}'`);
    const r = spawnSync('/bin/sh', [path.join(DEPLOY, 'herc-backup.sh')], {
      env: { PATH: `${bin}:${process.env.PATH}`, HERC_APP: app, HERC_BACKUP_CONF: conf, HERC_STAGING: path.join(root, 'staging'), HERC_LOCK: path.join(root, 'lock'), HERC_BACKUP_STATE: path.join(root, 'state') },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
    const uploads = calls.filter((c) => c.startsWith('rclone ') && c.includes(' copyto '));
    assert.deepEqual(uploads.map((c) => c.split(' ').pop()), ['store:herc-backups/daily/20261228-113653.tar.gz.age']);
    assert.ok(calls.includes('docker compose -f ' + path.join(app, 'compose.cloud.yaml') + ' exec -T app node src/admin.js backup /data/backups/20261228-113653'), calls.join('\n'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Intent: the backup heartbeat (goal part 2, monitoring): herc-heartbeat.sh reads the time of the last success that the
// backup keeps in its state folder, so a failed run must never refresh it.
function runBackup({ rcloneExit }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-backup-state-'));
  const mk = (p) => { fs.mkdirSync(path.join(root, p), { recursive: true }); return path.join(root, p); };
  const app = mk('app'); const conf = mk('conf'); const bin = mk('bin'); const state = path.join(root, 'state');
  fs.writeFileSync(path.join(app, '.env'), 'HERC_NOTIFY=ops@example.org\n', { mode: 0o600 });
  fs.writeFileSync(path.join(conf, 'target'), 'REMOTE=store:herc-backups\n');
  stub(bin, 'flock', 'exit 0');
  stub(bin, 'date', `for a; do f=$a; done; /bin/date -u -r ${STARTED} "$f" 2>/dev/null || /bin/date -u -d "@${STARTED}" "$f"`);
  stub(bin, 'docker', 'exit 0');
  stub(bin, 'df', `printf 'Use%%\\n 44%%\\n'`);
  stub(bin, 'tar', 'exit 0');
  stub(bin, 'age', 'for a; do [ "$prev" = -o ] && : > "$a"; prev=$a; done');
  stub(bin, 'rclone', `exit ${rcloneExit}`);
  stub(bin, 'python3', 'exit 0');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'last-success'), '1000');
  const r = spawnSync('/bin/sh', [path.join(DEPLOY, 'herc-backup.sh')], {
    env: { PATH: `${bin}:${process.env.PATH}`, HERC_APP: app, HERC_BACKUP_CONF: conf, HERC_STAGING: path.join(root, 'staging'), HERC_LOCK: path.join(root, 'lock'), HERC_BACKUP_STATE: state },
    encoding: 'utf8',
  });
  const last = fs.readFileSync(path.join(state, 'last-success'), 'utf8').trim();
  fs.rmSync(root, { recursive: true, force: true });
  return { r, last };
}

test('a successful backup records its time; a failed upload leaves the earlier time', () => {
  const ok = runBackup({ rcloneExit: 0 });
  assert.equal(ok.r.status, 0, ok.r.stderr);
  assert.equal(ok.last, String(STARTED));
  const bad = runBackup({ rcloneExit: 1 });
  assert.equal(bad.r.status, 1);
  assert.equal(bad.last, '1000');
});
