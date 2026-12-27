// Runs the test suite with a private temp folder, removed afterwards, so no herc-* or pherc-* folder stays in the system temp folder.
// Tests create their folders with os.tmpdir(), which follows TMPDIR.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildApp } from './build.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Runs node with the given arguments under a private temp folder that is removed afterwards. Resolves { code, out };
// `capture` keeps the output instead of showing it; `env` adds variables.
export function runNode(args, { capture = false, env = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herc-run-'));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env, TMPDIR: tmp }, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let out = '';
    if (capture) { child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); }
    const done = (code) => { fs.rmSync(tmp, { recursive: true, force: true }); resolve({ code, out }); };
    child.on('error', () => done(1));
    child.on('close', (code) => done(code ?? 1));
  });
}

export async function runTests({ capture = false, extra = [] } = {}) {
  await buildApp(); // the tests load dist/ssr.mjs and dist/app.js
  const files = extra.length ? [] : fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join('test', f));
  return runNode(['--test', ...(capture ? ['--test-reporter=tap'] : []), ...extra, ...files], { capture });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { guard } = await import('./guard.js');
  if (guard()) process.exit(1);
  process.exit((await runTests({ extra: process.argv.slice(2) })).code);
}
