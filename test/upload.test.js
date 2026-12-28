// Upload a page (backlog F46): a signed-in person adds HTML files from the website. Pages are the benchmark corpus, as people write them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
import { inspect } from '../src/upload.js';

const CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bench', 'corpus');
const page = (dir) => fs.readFileSync(path.join(CORPUS, dir, 'doc.html'), 'utf8');
const upload = (who, filename, html, extra = {}) => who.post('/api/docs/upload', { filename, html, ...extra });

test('a page becomes a private document titled from its title element', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com'); const b = await s.signIn('b@acme.com');
    const out = await upload(a, 'earnings.html', page('23-chartjs-report'));
    assert.equal(out.status, 201);
    assert.equal(out.body.title, 'Courier earnings review, 2026');
    assert.equal(out.body.role, 'owner');
    assert.equal((await a.get(`/api/docs/${out.body.id}`)).status, 200);
    assert.equal((await b.get(`/api/docs/${out.body.id}`)).status, 404, 'private: nobody else can open it');
    assert.deepEqual((await b.get('/api/docs')).body, []);
    const hostile = await upload(a, 'stress.htm', page('20-hostile-input'));
    assert.equal(hostile.body.title, 'Stress page');
    assert.equal((await a.get(`/api/docs/${hostile.body.id}/verify`)).body.ok, true);
  } finally { s.close(); }
});

test('without a title element the first heading, then the file name, titles the page', () => {
  assert.equal(inspect(page('01-plain-note'), 'notes.html').title, 'Notes from the dispatch sync, 14 January');
  assert.equal(inspect('<p>just text</p>', 'My trip.HTML').title, 'My trip');
  assert.equal(inspect('<title>  A &amp; B\n  C </title><h1>other</h1>', 'x.html').title, 'A & B C');
});

test('the person is told which outside scripts, styles and images will not run', () => {
  const chart = inspect(page('23-chartjs-report'), 'r.html');
  assert.deepEqual(chart.external.script, ['https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js']);
  assert.ok(chart.external.style.includes('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600&family=Inter:wght@400;500;600&display=swap'));
  assert.deepEqual(inspect(page('01-plain-note'), 'n.html').external, { script: [], style: [], image: [], other: [] });
  const mixed = inspect('<img src="data:image/png;base64,AAAA"><img src="//cdn.test/a.png"><img src="pics/b.png"><style>@import "https://x.test/a.css";p{background:url(https://x.test/bg.png)}a{background:url(data:image/gif;base64,R0lG)}</style><script>var inline=1</script><iframe src="https://x.test/f"></iframe>', 'm.html');
  assert.deepEqual(inspect('<a href="javascript:alert(1)">x</a><iframe src="javascript:alert(1)"></iframe>', 'j.html').external.other, []);
  assert.deepEqual(mixed.external, { script: [], style: ['https://x.test/a.css'], image: ['//cdn.test/a.png', 'pics/b.png', 'https://x.test/bg.png'], other: ['https://x.test/f'] });
});

test('a page of unclosed url( or import followed by long runs of spaces cannot stall the server', () => {
  // Sized so the quadratic patterns this replaced take tens of seconds here, not milliseconds.
  const bombs = {
    'many unclosed url(': `<style>${'url('.repeat(50_000)}</style><p style="${'url('.repeat(5_000)}">x</p>`,
    'url( and spaces': `<style>a{background:url(${' '.repeat(100_000)}</style>`,
    'import and spaces': `<script type="module">import${' '.repeat(100_000)}</script>`,
    'from and spaces': `<script type="module">from${' '.repeat(100_000)}</script>`,
    '@import and spaces': `<style>@import${' '.repeat(100_000)}url(${' '.repeat(100_000)}</style>`,
    'unclosed @import quotes': `<style>${'@import "'.repeat(50_000)}</style>`,
  };
  for (const [what, html] of Object.entries(bombs)) {
    const started = Date.now();
    inspect(html, 'bomb.html');
    assert.ok(Date.now() - started < 3000, `${what} took ${Date.now() - started} ms`);
  }
});

test('data and blob addresses are inside only where the seal lets them load', () => {
  const page = '<img src="data:image/png;base64,AAAA"><video src="blob:x"></video><script src="data:text/javascript,alert(1)"></script><link rel="stylesheet" href="data:text/css,p{}"><iframe src="data:text/html,hi"></iframe><style>a{background:url(data:image/gif;base64,R0lG)}</style>';
  assert.deepEqual(inspect(page, 'd.html').external, { script: ['data:text/javascript,alert(1)'], style: ['data:text/css,p{}'], image: [], other: ['data:text/html,hi'] });
});

test('libraries loaded by an import map or an inline module script are listed', () => {
  const page = `<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.160/build/three.module.js","local":"./x.js"},"scopes":{"/a/":{"d3":"//esm.sh/d3"}}}</script>
<script type="module">import * as THREE from "three"; import { scaleLinear } from 'https://cdn.skypack.dev/d3-scale'; const m = await import("https://esm.sh/marked");</script><script type="importmap">{not json</script>`;
  assert.deepEqual(inspect(page, 'm.html').external.script, ['https://unpkg.com/three@0.160/build/three.module.js', '//esm.sh/d3', 'https://cdn.skypack.dev/d3-scale', 'https://esm.sh/marked']);
});

test('the response lists what will not run', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com');
    const out = await upload(a, 'r.html', page('23-chartjs-report'));
    assert.equal(out.body.external.script.length, 1);
    assert.equal((await upload(a, 'n.html', page('01-plain-note'))).body.external.script.length, 0);
  } finally { s.close(); }
});

test('other file types, binary files, empty files and strangers are refused, and nothing is created', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com'); const b = await s.signIn('b@acme.com');
    const pdf = await upload(a, 'plan.pdf', '%PDF-1.4 text');
    assert.equal(pdf.status, 415); assert.match(pdf.body.error, /plan\.pdf is not an HTML page/);
    assert.equal((await upload(a, 'noextension', '<p>x</p>')).status, 415);
    assert.equal((await upload(a, 'page.html.exe', '<p>x</p>')).status, 415);
    const bin = await upload(a, 'photo.html', 'PNG\u0000\u0001data');
    assert.equal(bin.status, 415); assert.match(bin.body.error, /not text/);
    assert.equal((await upload(a, 'blank.html', '  \n')).status, 400);
    assert.equal((await upload(a, 'x.html', '<p>x</p>', { workspace: 'w999' })).status, 404);
    assert.deepEqual((await a.get('/api/docs')).body, []);
    const body = JSON.stringify({ filename: 'x.html', html: '<p>x</p>' });
    const login = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'a@acme.com' }) });
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const post = (origin) => fetch(`${s.base}/api/docs/upload`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...(origin ? { origin } : {}) }, body });
    assert.equal((await post('https://evil.test')).status, 403, 'a signed-in browser on another site cannot add pages');
    assert.equal((await fetch(`${s.base}/api/docs/upload`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 401, 'signed out');
    assert.equal((await b.get('/api/docs')).body.length, 0);
  } finally { s.close(); }
});

// Alpha review F75: a 6 MB upload ended in a 502 from the proxy because the app cut the connection before answering.
test('F75: a page over 5 MB gets the app\'s own 413 with its message, on upload and on POST /api/docs, and nothing is created', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com');
    const html = `<p>${'x'.repeat(6 * 1024 * 1024)}</p>`;
    for (const r of [await upload(a, 'big.html', html), await a.post('/api/docs', { title: 'big', html })]) {
      assert.equal(r.status, 413);
      assert.match(r.body.error, /body too large.*5 MB/);
    }
    assert.deepEqual((await a.get('/api/docs')).body, []);
    assert.equal((await upload(a, 'ok.html', `<p>${'x'.repeat(1024 * 1024)}</p>`)).status, 201, 'a 1 MB page is fine, and the connection still works after a refusal');
  } finally { s.close(); }
});

// F75 again, for a body that announces no length (chunked). The proxy's 502 came from the server cutting the connection around its answer,
// so this sender keeps the request open until the answer arrives, then goes on sending: it must see the 413 before it has finished,
// meet no write error, and find its connection still usable.
test('F75: a chunked body over 5 MB is answered 413 while it is still being sent, and the connection stays usable', async () => {
  const s = await boot();
  try {
    const r0 = await fetch(`${s.base}/api/auth/sign-in/local`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: 'a@acme.com' }) });
    const cookie = r0.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const url = new URL(s.base);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const ask = (path, method, headers) => http.request({ host: url.hostname, port: url.port, method, path, headers, agent });
    const MB = Buffer.alloc(1024 * 1024, 'x');
    const answered = await new Promise((resolve, reject) => {
      const req = ask('/api/docs/upload', 'POST', { 'content-type': 'application/json', origin: s.base, cookie });
      let end = false; let text = ''; let status; let sent = false; let closed = false;
      const done = () => { if (sent && closed) resolve({ status, text, end }); };
      req.on('finish', () => { sent = true; done(); });
      req.on('error', reject);
      req.on('response', (res) => {
        status = res.statusCode; res.on('data', (c) => { text += c; });
        res.on('end', () => { end = true; });
        const onTime = setTimeout(() => reject(new Error('no answer yet')), 10_000); onTime.unref();
        // The answer is here with the body unfinished: now send two more megabytes and close the request.
        req.write(MB, () => req.write(MB, () => req.end('"}')));
        res.on('close', () => { clearTimeout(onTime); closed = true; done(); });
      });
      req.write('{"filename":"a.html","html":"');
      for (let i = 0; i < 6; i++) req.write(MB);
    });
    assert.equal(answered.status, 413);
    assert.match(JSON.parse(answered.text).error, /body too large/);
    assert.equal(answered.end, true, 'the answer arrived whole');
    const again = await new Promise((resolve, reject) => {
      const req = ask('/health', 'GET', {});
      req.on('error', reject);
      req.on('response', (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, reused: req.reusedSocket })); });
      req.end();
    });
    assert.equal(again.status, 200);
    assert.equal(again.reused, true, 'the connection was not cut: the next request used it');
    agent.destroy();
  } finally { s.close(); }
});

test('uploads count against the workspace limits', async () => {
  const s = await boot({ HERC_WORKSPACES: 'multi', HERC_MAX_DOCS: '2', HERC_MAX_STORAGE_MB: '0.01' });
  try {
    const a = await s.signIn('a@acme.com');
    const big = await upload(a, 'big.html', `<p>${'x'.repeat(20_000)}</p>`);
    assert.equal(big.status, 413); assert.equal(big.body.code, 'quota');
    for (const n of ['1', '2']) assert.equal((await upload(a, `${n}.html`, '<p>numbers</p>')).status, 201);
    const no = await upload(a, '3.html', '<p>numbers</p>');
    assert.equal(no.status, 413); assert.equal(no.body.code, 'quota');
    assert.equal((await a.get('/api/docs')).body.length, 2);
  } finally { s.close(); }
});

test('the home page offers the upload', async () => {
  const s = await boot();
  try {
    const a = await s.signIn('a@acme.com');
    const home = await a.get('/');
    assert.match(home.body, /<h2>Upload a page<\/h2>/);
    assert.match(home.body, /<input id="files" type="file" multiple(?:="")? accept="\.html,\.htm,text\/html"/);
    assert.doesNotMatch((await a.get('/?q=x')).body, /Upload a page/);
  } finally { s.close(); }
});
