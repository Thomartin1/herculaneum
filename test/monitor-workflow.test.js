// Intent (goal part 1): the outside check runs every 15 minutes with a read-only token, no secret and actions pinned
// by full commit; the address comes from a repository variable, never a tracked file. Reads the real workflow file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const text = fs.readFileSync(path.join(ROOT, '.github/workflows/monitor.yml'), 'utf8');
const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

test('monitor.yml runs every 15 minutes, off the quarter hours, with read-only contents and no secret', () => {
  assert.match(code, /^\s*schedule:\s*\n\s*- cron: '7,22,37,52 \* \* \* \*'/m);
  assert.match(code, /^permissions:\n  contents: read\n/m);
  assert.doesNotMatch(code, /secrets\./);
  assert.doesNotMatch(code, /pull_request_target|pull_request:|push:/);
});

test('every action is pinned by a full commit and the address is read from a variable', () => {
  const uses = [...code.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length > 0);
  for (const u of uses) assert.match(u, /@[0-9a-f]{40}$/, u);
  assert.match(code, /HERC_MONITOR_URL: \$\{\{ vars\.HERC_MONITOR_URL \}\}/);
});

test('the workflow carries no https address for the monitor to read', () => {
  assert.doesNotMatch(code, /https?:\/\/(?!github\.com)/);
});
