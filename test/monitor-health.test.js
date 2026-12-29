// The outside check (scripts/monitor-health.sh, run by .github/workflows/monitor.yml) against a stand-in curl.
// Intent: the captain's goal that /health is read from outside and the run fails after two misses a minute apart,
// with the address coming only from a repository variable.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'monitor-health.sh');

// answers: exit codes curl gives on its first, second... call (0 = healthy).
function run(url, answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-monitor-'));
  try {
    const count = path.join(root, 'count'); const calls = path.join(root, 'calls');
    fs.writeFileSync(path.join(root, 'curl'), `#!/bin/sh
n=$(cat '${count}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${count}'; echo "$*" >> '${calls}'
set -- ${answers.join(' ')}; eval "exit \\$$n"
`, { mode: 0o755 });
    const env = { PATH: `${root}:${process.env.PATH}`, HERC_MONITOR_WAIT: '0' };
    if (url !== undefined) env.HERC_MONITOR_URL = url;
    const r = spawnSync('/bin/sh', [SCRIPT], { env, encoding: 'utf8' });
    const n = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [];
    return { r, calls: n };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('passes when /health answers, reading <address>/health over https only', () => {
  const { r, calls } = run('https://alpha.example.org/', [0]);
  assert.equal(r.status, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /--proto =https .* https:\/\/alpha\.example\.org\/health$/);
});

test('one miss followed by an answer a minute later does not fail', () => {
  const { r, calls } = run('https://alpha.example.org', [22, 0]);
  assert.equal(r.status, 0);
  assert.equal(calls.length, 2);
});

test('two misses fail the run, and the log names no address', () => {
  const { r, calls } = run('https://alpha.example.org', [22, 28]);
  assert.equal(r.status, 1);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(r.stdout + r.stderr, /alpha\.example\.org/);
});

test('an unset or non-https address fails instead of checking nothing', () => {
  for (const url of [undefined, '', 'http://alpha.example.org']) {
    const { r, calls } = run(url, [0]);
    assert.equal(r.status, 1, String(url));
    assert.equal(calls.length, 0);
  }
});
