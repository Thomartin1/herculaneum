// Intent (backlog F28): alpha users run `npx pherc`. The npm package holds the client only; installed from a packed tarball it
// signs in through the device flow, pushes a page and pulls it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startServer } from '../src/server.js';

// Resolves { code, out, err }; `.text()` on the returned promise reads the output so far.
const run = (cmd, args, opts) => {
  const c = spawn(cmd, args, opts); let out = ''; let err = '';
  c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { err += x; });
  const p = new Promise((done) => c.on('close', (code) => done({ code, out, err })));
  p.text = () => out;
  return p;
};

test('the packed client installs in a scratch folder, signs in, pushes and pulls a page', async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-pkg-'));
  const { server, port } = await startServer({ port: 0, dataDir: path.join(scratch, 'server') });
  t.after(() => { server.close(); fs.rmSync(scratch, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;

  // The tarball: only the client, no dependencies.
  const pack = JSON.parse(execFileSync('npm', ['pack', './cli', '--json', '--pack-destination', scratch], { encoding: 'utf8' }))[0];
  assert.deepEqual(pack.files.map((f) => f.path).sort(), ['LICENSE', 'NOTICE', 'README.md', 'bin/pherc.js', 'package.json']);
  const manifest = JSON.parse(fs.readFileSync('cli/package.json', 'utf8'));
  assert.equal(manifest.name, 'pherc'); assert.equal(manifest.license, 'Apache-2.0'); assert.equal(manifest.dependencies, undefined); assert.deepEqual(manifest.bin, { pherc: 'bin/pherc.js' });
  assert.doesNotMatch(fs.readFileSync('cli/bin/pherc.js', 'utf8'), /src\/server|\.\.\/src|admin\.js/);

  const home = path.join(scratch, 'home'); fs.mkdirSync(path.join(home, 'work'), { recursive: true });
  execFileSync('npm', ['install', '--prefix', home, path.join(scratch, pack.filename), '--no-audit', '--no-fund'], { encoding: 'utf8' });
  const bin = path.join(home, 'node_modules', '.bin', 'pherc');
  const env = { ...process.env, HERC_CONFIG: path.join(scratch, 'cfg'), HERC_URL: '', HERC_TOKEN: '', PORT: '1' };
  const pherc = (args) => run(bin, args, { cwd: path.join(home, 'work'), env });

  // Server commands are not in the package, and a user who has not signed in is told to, not that a local server is down.
  for (const cmd of ['up', 'down', 'status', 'logs']) { const r = await pherc([cmd]); assert.notEqual(r.code, 0, cmd); assert.match(r.err, /only talks to a server/, cmd); }
  const unsigned = await pherc(['whoami']); assert.notEqual(unsigned.code, 0); assert.match(unsigned.err, /pherc login <server address>/);
  const unsignedPull = await pherc(['pull', 'report.html']); assert.notEqual(unsignedPull.code, 0); assert.match(unsignedPull.err, /pherc login <server address>/);
  assert.doesNotMatch((await pherc(['help'])).out, /\.env\.example|pherc up/);

  // Device flow: nobody has approved yet, so login waits; after a signed-in browser approves, it finishes.
  const jar = (await fetch(`${base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: 'ada@example.com', name: 'Ada' }) })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const login = pherc(['login', base]); const l = login;
  for (let i = 0; i < 300 && !/code (\w+)/.test(l.text()); i++) await new Promise((r) => setTimeout(r, 30));
  const code = /code (\w+)/.exec(l.text())[1];
  assert.equal((await fetch(`${base}/device?user_code=${code}`, { headers: { cookie: jar } })).status, 200);
  assert.equal((await fetch(`${base}/api/auth/device?user_code=${code}`, { headers: { cookie: jar } })).status, 200);
  const ok = await fetch(`${base}/api/auth/device/approve`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie: jar }, body: JSON.stringify({ userCode: code }) });
  assert.equal(ok.status, 200, await ok.text());
  const done = await login; assert.equal(done.code, 0, done.err);
  assert.equal(fs.statSync(path.join(scratch, 'cfg', 'credentials.json')).mode & 0o777, 0o600);

  const page = '<h1>Alpha</h1><p>pushed from the installed package</p>\n';
  const file = path.join(home, 'work', 'alpha.html'); fs.writeFileSync(file, page);
  const pushed = await pherc(['push', 'alpha.html']); assert.equal(pushed.code, 0, pushed.err);
  assert.equal(JSON.parse(pushed.out).status, 'created');
  fs.rmSync(file);
  const pulled = await pherc(['pull', 'alpha.html']); assert.equal(pulled.code, 0, pulled.err);
  // The server tags blocks with ids, so the pulled text is the page plus those attributes; pushing it back changes nothing.
  assert.match(fs.readFileSync(file, 'utf8'), /<h1 data-b="b1">Alpha<\/h1><p data-b="b2">pushed from the installed package<\/p>/);
  assert.equal(JSON.parse((await pherc(['push', 'alpha.html'])).out).status, 'already up to date');
});

test('status in a checkout says where client commands go', async () => {
  const r = await run(process.execPath, [path.resolve('bin/pherc.js'), 'status'], { env: { ...process.env, HERC_URL: 'https://alpha.example/', PORT: '1', HERC_DATA: os.tmpdir() } });
  assert.equal(JSON.parse(r.out).commandsGoTo, 'https://alpha.example');
});

test('login to an unreachable server fails and stores no token', async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pherc-pkg-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const r = await run(process.execPath, [path.resolve('cli/bin/pherc.js'), 'login', 'http://127.0.0.1:1'], { env: { ...process.env, HERC_CONFIG: scratch, HERC_URL: '', HERC_TOKEN: '' } });
  assert.notEqual(r.code, 0); assert.match(r.err, /cannot reach/);
  assert.equal(fs.existsSync(path.join(scratch, 'credentials.json')), false);
});
