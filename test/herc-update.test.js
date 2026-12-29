// The server's update script (deploy/herc-update.sh), run against stand-ins for docker, cosign, curl and flock:
// the order of its steps, what it refuses, and the rollback. Intent: the approved deploy part of the GitHub plan
// (pull route: verify the attestation, back up first, pull by digest, restart, check /health, roll back on failure).
// The stand-ins reply like the registry, cosign and docker do; real ones are only reached by the live update check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEPLOY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy');
const IMAGE = 'ghcr.io/thomartin1/herculaneum';
const D = (c) => `sha256:${c.repeat(64)}`;
const OLD = `${IMAGE}@${D('1')}`;
const NEW = `${IMAGE}@${D('2')}`;
// What the registry lists for the repository: release tags, a prerelease, and the tags cosign leaves for attestations.
const TAGS = ['sha256-' + '3'.repeat(64) + '.att', 'v0.2.0', 'v0.3.0', 'v0.3.0-rc.1', 'v0.10.0', 'latest'];

function stub(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

/** A scratch server: the app folder with its .env, the script folder, and stand-in programs that log every call. */
function world({ env = `SMTP_URL=smtps://u:p@mail.example.org\nHERC_NOTIFY=ops@example.org\nHERC_IMAGE=${OLD}\n`, current = '0.2.0' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-update-'));
  const mk = (p) => { fs.mkdirSync(path.join(root, p), { recursive: true }); return path.join(root, p); };
  const app = mk('app'); const conf = mk('conf'); const bin = mk('bin'); const scripts = mk('scripts');
  fs.writeFileSync(path.join(app, '.env'), env, { mode: 0o600 });
  fs.writeFileSync(path.join(app, 'compose.cloud.yaml'), '');
  fs.writeFileSync(path.join(conf, 'conf'), `APP=${app}\nHEALTH_SECONDS=0\n`);
  fs.copyFileSync(path.join(DEPLOY, 'herc-update.sh'), path.join(scripts, 'herc-update.sh'));
  fs.chmodSync(path.join(scripts, 'herc-update.sh'), 0o755);
  const log = path.join(root, 'calls.log');
  stub(scripts, 'herc-backup.sh', `echo "backup lock-held=$HERC_LOCK_HELD no-mail=$HERC_NO_MAIL" >> '${log}'; [ -z "$FAKE_BACKUP_FAILS" ] || exit 1`);
  fs.writeFileSync(path.join(scripts, 'herc-mail.py'), `import sys\nopen(${JSON.stringify(log)}, 'a').write('mail ' + sys.argv[2] + ': ' + sys.argv[3] + '\\n')\n`);
  stub(bin, 'flock', 'exit 0');
  stub(bin, 'sleep', 'exit 0');
  stub(bin, 'cosign', `echo "cosign $*" >> '${log}'; exit "\${FAKE_COSIGN_EXIT:-0}"`);
  stub(bin, 'curl', `case "$*" in
  *ghcr.io/token*) echo '{"token":"t"}' ;;
  *tags/list*) echo '{"name":"thomartin1/herculaneum","tags":${JSON.stringify(TAGS)}}' ;;
  *manifests/*) case "$*" in *-fsSI*) ;; *) echo '{"schemaVersion":2}'; exit 0 ;; esac; printf 'HTTP/2 200\\r\\nContent-Type: application/vnd.oci.image.index.v1+json\\r\\nDocker-Content-Digest: ${D('2')}\\r\\n\\r\\n' ;;
  *) echo "unexpected curl $*" >&2; exit 22 ;;
esac`);
  // exec is the health check: it fails while the pinned image is the new one when FAKE_NEW_UNHEALTHY is set, and always when FAKE_ALL_UNHEALTHY is set.
  stub(bin, 'docker', `echo "docker $*" >> '${log}'
case "$*" in
  *"compose "*" ps -q app"*) echo cid ;;
  *"compose "*" up "*) [ -z "$FAKE_UP_FAILS" ] || ! grep -q '${D('2')}' '${app}/.env'; exit $? ;;
  *"compose "*" exec "*) [ -z "$FAKE_ALL_UNHEALTHY" ] || exit 1; [ -z "$FAKE_NEW_UNHEALTHY" ] || ! grep -q '${D('2')}' '${app}/.env'; exit $? ;;
  "inspect --format {{.Image}} "*) if [ -z "$FAKE_STALE_COMPOSE" ] && grep -q '${D('2')}' '${app}/.env'; then echo 'sha256:${'b'.repeat(64)}'; else echo 'sha256:${'a'.repeat(64)}'; fi ;;
  "image inspect --format {{.Id}} "*) case "$*" in *${D('2')}) echo 'sha256:${'b'.repeat(64)}' ;; *) echo 'sha256:${'a'.repeat(64)}' ;; esac ;;
  "image inspect "*) echo '${current}' ;;
  "image ls "*) printf '${OLD}\\n${NEW}\\n${IMAGE}@${D('0')}\\n' ;;
esac
exit 0`);
  const run = (extra = {}) => {
    const r = spawnSync('/bin/sh', [path.join(scripts, 'herc-update.sh')], {
      env: { PATH: `${bin}:${process.env.PATH}`, HERC_UPDATE_CONF: conf, STATE_DIRECTORY: mk('state'), HERC_LOCK: path.join(root, 'lock'), ...extra }, encoding: 'utf8',
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [] };
  };
  // Moves the last failure back in time, as the passing of an hour would.
  const ageRetry = (seconds) => { const f = path.join(root, 'state', 'retry'); const [d, t] = fs.readFileSync(f, 'utf8').trim().split(' '); fs.writeFileSync(f, `${d} ${Number(t) - seconds}\n`); };
  const envFile = () => fs.readFileSync(path.join(app, '.env'), 'utf8');
  return { root, run, ageRetry, envFile, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const at = (calls, re) => calls.findIndex((c) => re.test(c));
const count = (calls, re) => calls.filter((c) => re.test(c)).length;

test('a newer verified release is backed up, pulled by digest, started and pruned, in that order', () => {
  const w = world();
  try {
    const r = w.run();
    assert.equal(r.status, 0, r.stderr);
    const verify = at(r.calls, /^cosign verify-attestation .*refs\/tags\/v0\\\.10\\\.0\$ ghcr\.io\/thomartin1\/herculaneum@sha256:2{64}$/);
    const backup = at(r.calls, /^backup lock-held=1 no-mail=1$/);
    const pull = at(r.calls, /^docker pull ghcr\.io\/thomartin1\/herculaneum@sha256:2{64}$/);
    const up = at(r.calls, /^docker compose .* up -d --no-build --pull never app$/);
    const prune = at(r.calls, /^docker rmi ghcr\.io\/thomartin1\/herculaneum@sha256:0{64}$/);
    assert.ok(verify >= 0 && verify < backup && backup < pull && pull < up && up < prune, JSON.stringify(r.calls, null, 1));
    assert.ok(r.calls[verify].includes('--certificate-oidc-issuer https://token.actions.githubusercontent.com'));
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${NEW}$`, 'm'));
    assert.equal(count(r.calls, /^docker rmi /), 1, 'only the image that is neither running nor the previous one is removed');
    assert.equal(count(r.calls, /^mail /), 0);
  } finally { w.done(); }
});

test('the highest release is chosen by number, and nothing happens when the server already runs it', () => {
  const w = world({ current: '0.10.0' });
  try {
    const r = w.run();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls.filter((c) => !/^docker (image inspect|compose .* ps)/.test(c)), []);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'));
  } finally { w.done(); }
});

test('a release whose attestation is refused is not installed, not backed up, and mailed once', () => {
  const w = world();
  try {
    const first = w.run({ FAKE_COSIGN_EXIT: '1' });
    assert.equal(first.status, 1);
    assert.equal(count(first.calls, /^backup /), 0);
    assert.equal(count(first.calls, /^docker (pull|rmi)|up -d/), 0);
    assert.equal(count(first.calls, /^mail Herculaneum update problem: Release v0\.10\.0 was not installed/), 1);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'));
    const second = w.run({ FAKE_COSIGN_EXIT: '1' });
    assert.equal(second.status, 0);
    assert.equal(count(second.calls, /^mail /), 1, 'the same digest does not mail again');
    assert.equal(count(second.calls, /^cosign /), 1);
  } finally { w.done(); }
});

test('an unhealthy release is rolled back to the previous digest, mailed, and not retried', () => {
  const w = world();
  try {
    const first = w.run({ FAKE_NEW_UNHEALTHY: '1' });
    assert.equal(first.status, 1);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'), 'the pin is the previous digest again');
    assert.equal(count(first.calls, /up -d --no-build --pull never app$/), 2, 'started on the new image, then on the previous one');
    assert.equal(count(first.calls, /^mail Herculaneum update problem: Release v0\.10\.0 did not start healthy and was rolled back/), 1);
    assert.equal(count(first.calls, /^docker rmi /), 0, 'a failed update prunes nothing');
    const second = w.run({ FAKE_NEW_UNHEALTHY: '1' });
    assert.equal(count(second.calls, /^backup /), 1, 'no second backup or update for the same digest');
  } finally { w.done(); }
});

test('when the previous image is not healthy either, the mail asks for a restore', () => {
  const w = world();
  try {
    const r = w.run({ FAKE_ALL_UNHEALTHY: '1' });
    assert.equal(r.status, 1);
    assert.equal(count(r.calls, /^mail .*the previous version is not healthy either/), 1);
  } finally { w.done(); }
});

test('without a pin, the running image is what a rollback returns to and the other lines of .env stay', () => {
  const w = world({ env: 'SMTP_URL=smtps://u:p@mail.example.org\nHERC_DOMAIN=docs.example.org\n' });
  try {
    const r = w.run({ FAKE_NEW_UNHEALTHY: '1' });
    assert.equal(r.status, 1);
    assert.deepEqual(w.envFile().split('\n').filter((l) => l.startsWith('HERC_IMAGE=')), [`HERC_IMAGE=sha256:${'a'.repeat(64)}`], 'one pin, the image that was running');
    assert.match(w.envFile(), /^HERC_DOMAIN=docs\.example\.org$/m);
  } finally { w.done(); }
});

test('a failing docker compose up on the new image is rolled back and mailed, like an unhealthy one', () => {
  const w = world();
  try {
    const r = w.run({ FAKE_UP_FAILS: '1' });
    assert.equal(r.status, 1);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'));
    assert.equal(count(r.calls, /up -d --no-build --pull never app$/), 2);
    assert.equal(count(r.calls, /^mail .*rolled back/), 1);
  } finally { w.done(); }
});

test('a container that still runs the old image after the restart is not reported as installed', () => {
  const w = world();
  try {
    const r = w.run({ FAKE_STALE_COMPOSE: '1' });
    assert.equal(r.status, 1);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'));
    assert.equal(count(r.calls, /^docker image prune/), 0);
    assert.equal(count(r.calls, /^mail /), 1);
  } finally { w.done(); }
});

test('a refused release is looked at again after an hour, installed once it verifies, and mailed only once', () => {
  const w = world();
  try {
    w.run({ FAKE_COSIGN_EXIT: '1' });
    w.ageRetry(1800);
    assert.equal(count(w.run({ FAKE_COSIGN_EXIT: '1' }).calls, /^cosign /), 1, 'half an hour later nothing is tried (the log keeps every run)');
    w.ageRetry(1900);
    const still = w.run({ FAKE_COSIGN_EXIT: '1' });
    assert.equal(count(still.calls, /^cosign /), 2, 'an hour later it is tried again');
    assert.equal(count(still.calls, /^mail /), 1, 'and fails without a second mail');
    w.ageRetry(3600);
    const ok = w.run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${NEW}$`, 'm'));
  } finally { w.done(); }
});

test('a failing backup stops the update before the pull, is retried hourly and is mailed once', () => {
  const w = world();
  try {
    const first = w.run({ FAKE_BACKUP_FAILS: '1' });
    assert.equal(first.status, 1);
    assert.equal(count(first.calls, /^docker pull|up -d/), 0);
    assert.equal(count(first.calls, /^backup lock-held=1 no-mail=1$/), 1, 'the backup is told not to mail its own failure');
    assert.equal(count(first.calls, /^mail .*the backup before the update failed/), 1);
    assert.equal(count(w.run({ FAKE_BACKUP_FAILS: '1' }).calls, /^backup /), 1, 'within the hour the backup is not run again');
    w.ageRetry(3700);
    const again = w.run({ FAKE_BACKUP_FAILS: '1' });
    assert.equal(count(again.calls, /^backup /), 2);
    assert.equal(count(again.calls, /^mail /), 1);
  } finally { w.done(); }
});

// Intent: the captain's rollback ask (hold file in the update's state folder, honoured by doing nothing, one log line, no mail).
test('while a hold file exists in the state folder the update does nothing and logs one line, without a mail', () => {
  const w = world();
  try {
    fs.mkdirSync(path.join(w.root, 'state'), { recursive: true });
    fs.writeFileSync(path.join(w.root, 'state', 'hold'), '');
    const held = w.run({ FAKE_COSIGN_EXIT: '1' });
    assert.equal(held.status, 0, held.stderr);
    assert.deepEqual(held.calls, [], 'no docker, cosign, backup or mail call');
    assert.match(held.stdout.trim(), /^herc-update: held, .*\/state\/hold exists; nothing done$/);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${OLD}$`, 'm'));
    fs.rmSync(path.join(w.root, 'state', 'hold'));
    const free = w.run();
    assert.equal(free.status, 0, free.stderr);
    assert.match(w.envFile(), new RegExp(`^HERC_IMAGE=${NEW}$`, 'm'), 'removing the hold lets the next run install');
  } finally { w.done(); }
});
