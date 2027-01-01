// The script runner (decision 0036) is one public asset that every reader outside Chrome 152 downloads before a document's scripts can run.
// Source: the brief's size check and its pinned versions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const gzip = (b) => zlib.gzipSync(b, { level: 9 }).length;

// The lab measured 453 KB gzip (HERC-249); the ceiling leaves room for a point release of the engine, not for a new library.
test('the runner downloads in under 480 KB gzip, and the guard alone in under 7 KB', () => {
  const runner = fs.readFileSync(path.join(ROOT, 'dist', 'runner.js'));
  assert.ok(gzip(runner) < 480 * 1024, `the runner is ${gzip(runner)} bytes gzip`);
  const guard = fs.readFileSync(path.join(ROOT, 'runner', 'guard.js'));
  assert.ok(gzip(guard) < 7 * 1024, `the guard source is ${gzip(guard)} bytes gzip`);
});

test('the runner\'s libraries are pinned to one exact version, so a build never takes another', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const dev = { ...pkg.devDependencies, ...pkg.dependencies }; // the engine is a runtime dependency since Varro's load check runs it on the server
  assert.deepEqual(
    { linkedom: dev.linkedom, 'quickjs-emscripten-core': dev['quickjs-emscripten-core'], '@jitl/quickjs-singlefile-browser-release-sync': dev['@jitl/quickjs-singlefile-browser-release-sync'] },
    { linkedom: '0.18.15', 'quickjs-emscripten-core': '0.32.0', '@jitl/quickjs-singlefile-browser-release-sync': '0.32.0' },
  );
});
