// The captain's try of Varro: a proposed edit to a page's script called `$$` above the line that declares it, so the whole script threw when the
// page loaded and its tabs stopped working ("Varro made breaking changes when trying to make changes"). The parse check passed it; the load check must not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scriptProblem } from '../src/varro/validator.js';
import { loadErrors } from '../src/varro/loadcheck.js';
import { varroEnv, byStep, proposal, item, triage } from './helpers-varro.js';

// A dispatch page like the one tried: a script with helpers declared after a strict-mode line, and tab buttons the script is meant to wire.
const SCRIPT = `
  'use strict';
  const store = { set(v) { Object.assign(this, v); } };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  function paint() { $('#clock').textContent = new Date(0).toISOString(); }
  document.addEventListener('DOMContentLoaded', paint);
`;
const page = (script) => `<h1>Dispatch control room</h1><nav class="tabs"><button data-view="live">Live</button><button data-view="couriers">Couriers</button></nav><main><section id="clock">--</section></main><script data-b="b9">${script}</script>`;
const WIRE = `
  const VIEW_ORDER = ['live', 'couriers'];
  const tabBtns = $$('nav.tabs [data-view]');
  tabBtns.forEach((b) => b.addEventListener('click', () => store.set({ view: b.dataset.view })));
`;
// What the editor proposed: the new code sits right after 'use strict', so above the helpers it uses.
const TOO_EARLY = SCRIPT.replace("'use strict';", () => `'use strict';\n${WIRE}`);
const IN_PLACE = SCRIPT.replace('function paint', () => `${WIRE}\n  function paint`);

test('an edit that uses a name above its declaration is refused, naming the error', async () => {
  const problem = await scriptProblem(page(SCRIPT), page(TOO_EARLY));
  assert.match(problem, /ReferenceError: \$\$ is not initialized/);
});

test('the same code placed after the declaration is accepted: the page\'s own DOM calls are not errors', async () => {
  assert.equal(await scriptProblem(page(SCRIPT), page(IN_PLACE)), null);
});

test('a name that is declared nowhere, or a callback that throws when loading ends, is refused too', async () => {
  assert.match(await scriptProblem(page(SCRIPT), page(`${SCRIPT}\n  tabCount.push(1);`)), /ReferenceError: 'tabCount' is not defined/);
  const late = `${SCRIPT}\n  document.addEventListener('DOMContentLoaded', () => { missing.start(); });`;
  assert.match(await scriptProblem(page(SCRIPT), page(late)), /ReferenceError: 'missing' is not defined/);
});

test('an error the page already had before the edit is not charged to the edit', async () => {
  const already = `${SCRIPT}\n  legacy.init();`;
  assert.equal(await scriptProblem(page(already), page(already.replace('Date(0)', 'Date(1)'))), null);
});

test('a script that never ends is stopped and refused', async () => {
  const start = Date.now();
  assert.match(await scriptProblem(page(SCRIPT), page(`${SCRIPT}\n  for (;;) {}`)), /fail when the page loads|more than a second/);
  assert.ok(Date.now() - start < 5000);
});

test('the page\'s own names are not clashed with, and nothing of this process is reachable from a script', async () => {
  const r = await loadErrors(["const forgiving = 1, loads = [], listener = 2;", "const reach = typeof process + typeof require + typeof globalThis.fetch; if (reach !== 'undefinedundefinedfunction') throw new Error(reach);"]);
  assert.deepEqual(r.errors, []);
});

test('Varro is told the edit breaks the page, repairs it once, and the proposal that results loads without error', async () => {
  let v;
  const thread = () => v.engine.listComments(v.doc.id)[0].id;
  const patch = (find, replace) => ({ json: proposal([item(thread(), [{ op: 'patch', block: /<script[^>]*data-b="(b\d+)"/.exec(v.engine.doc(v.doc.id).html)[1], find, replace }])]) });
  v = varroEnv({ html: page(SCRIPT), script: byStep({ edit: [() => patch("'use strict';", `'use strict';\n${WIRE}`), () => patch('function paint', `${WIRE}\n  function paint`)] }) });
  await v.ask('bob', '@varro make the tabs switch the view');
  const edits = v.provider.calls.filter((c) => c.schema?.name !== 'triage');
  assert.equal(edits.length, 2);
  assert.match(edits[1].messages.at(-1).content, /\$\$ is not initialized/);
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.equal(p.ops[0].find, 'function paint');
});

test('an editor that keeps breaking the page gets no proposal: Varro declines in plain words', async () => {
  let v;
  const thread = () => v.engine.listComments(v.doc.id)[0].id;
  const bad = () => ({ json: proposal([item(thread(), [{ op: 'patch', block: /<script[^>]*data-b="(b\d+)"/.exec(v.engine.doc(v.doc.id).html)[1], find: "'use strict';", replace: `'use strict';\n${WIRE}` }])]) });
  v = varroEnv({ html: page(SCRIPT), script: byStep({ edit: [bad, bad, bad] }) });
  const r = await v.ask('bob', '@varro make the tabs switch the view');
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.match(v.said(r.comment.id)[0], /couldn't turn that into a valid edit/);
});

test('a refresh that would break the page is sent back like a fresh edit, and the repaired refresh is kept', async () => {
  let v, n = 0;
  const h1 = () => v.block('Dispatch');
  const scriptId = () => /<script[^>]*data-b="(b\d+)"/.exec(v.engine.doc(v.doc.id).html)[1];
  const refreshed = [
    () => [{ op: 'patch', block: scriptId(), find: "'use strict';", replace: `'use strict';\n${WIRE}` }],
    () => [{ op: 'patch', block: h1(), find: 'Dispatch operations room', replace: 'Dispatch centre' }],
  ];
  v = varroEnv({ html: page(SCRIPT), script: (req) => {
    if (req.schema?.name === 'triage') return { json: triage() };
    if (req.schema?.name === 'refresh') return { json: { obsolete: null, items: [{ item: 0, ops: refreshed[n++]() }] } };
    return { json: proposal([item(v.engine.listComments(v.doc.id)[0].id, [{ op: 'patch', block: h1(), find: 'Dispatch control room', replace: 'Dispatch centre' }])]) };
  } });
  v.engine.autoRefresh = false;
  await v.ask('bob', '@varro rename the page');
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: h1(), find: 'Dispatch control room', replace: 'Dispatch operations room' }] }).ok);
  const r = await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = v.provider.calls.filter((c) => c.schema?.name === 'refresh');
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages.at(-1).content, /\$\$ is not initialized/);
  assert.equal(v.engine.listProposals(v.doc.id)[0].ops[0].replace, 'Dispatch centre');
});

test('many slow scripts share one second: the run is stopped and refused, not stretched to a second each', async () => {
  const slow = '{ const t = Date.now(); while (Date.now() - t < 400) {} }';
  const start = Date.now();
  const many = [SCRIPT, slow, slow, slow, slow, slow].map((s, i) => `<script data-b="b${20 + i}">${s}</script>`).join('');
  const problem = await scriptProblem(page(SCRIPT), `<h1>Dispatch</h1>${many}`);
  assert.match(problem, /more than a second|fail when the page loads/);
  assert.ok(Date.now() - start < 2500, `took ${Date.now() - start} ms`);
});

test('a script that allocates past the 64 MB cap fails inside the engine, and the next check still runs', async () => {
  const r = await loadErrors(['const big = new Array(1e7).fill(0);']);
  assert.match(r.errors.join(), /out of memory|InternalError/i);
  assert.deepEqual((await loadErrors([SCRIPT])).errors, []);
});

test('removing the script that declares a name, or moving a script above it, is refused', async () => {
  const two = (a, b) => `${page(a)}<script data-b="b10">${b}</script>`;
  const user = "const tabs = $$('nav.tabs [data-view]');";
  assert.match(await scriptProblem(two(SCRIPT, user), page(user)), /ReferenceError/);
  const moved = `<h1>Dispatch</h1><script data-b="b10">${user}</script><script data-b="b9">${SCRIPT}</script>`;
  assert.match(await scriptProblem(two(SCRIPT, user), moved), /ReferenceError/);
});

test('a refresh that drops one item and breaks the page\'s scripts in another is sent back', async () => {
  let v, n = 0;
  const scriptId = () => /<script[^>]*data-b="(b\d+)"/.exec(v.engine.doc(v.doc.id).html)[1];
  const status = () => /data-b="(b\d+)"[^>]*>--/.exec(v.engine.doc(v.doc.id).html)[1];
  const refreshed = [
    () => [{ item: 0, ops: null }, { item: 1, ops: [{ op: 'patch', block: scriptId(), find: "'use strict';", replace: `'use strict';\n${WIRE}` }] }],
    () => [{ item: 0, ops: null }, { item: 1, ops: [{ op: 'patch', block: status(), find: '--', replace: 'Idle' }] }],
  ];
  const edits = [
    () => [{ op: 'patch', block: v.block('Dispatch'), find: 'Dispatch control room', replace: 'Dispatch centre' }],
    () => [{ op: 'patch', block: status(), find: '--', replace: 'Quiet' }],
  ];
  v = varroEnv({ html: page(SCRIPT), script: (req) => (req.schema?.name === 'refresh' ? { json: { obsolete: null, items: refreshed[n++]() } } : { json: triage() }) });
  v.engine.autoRefresh = false;
  const threads = ['Rename the page', 'Say Quiet in the status'].map((body, i) => v.engine.addComment({ docId: v.doc.id, user: 'bob', body, blockId: (i ? status() : v.block('Dispatch')) }).comment.id);
  const made = v.engine.propose({ docId: v.doc.id, author: 'varro', requester: 'bob', unit: 'the page', intent: 'rename and status', autoAccept: false,
    items: threads.map((threadId, i) => ({ threadId, title: `Item ${i}`, summary: 'An edit.', ops: edits[i]() })) });
  assert.ok(made.ok !== false, JSON.stringify(made));
  const [p] = v.engine.listProposals(v.doc.id);
  assert.equal(p.items.length, 2);
  assert.ok(v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: v.block('Dispatch'), find: 'Dispatch control room', replace: 'Dispatch operations room' }] }).ok);
  const r = await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const calls = v.provider.calls.filter((c) => c.schema?.name === 'refresh');
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages.at(-1).content, /\$\$ is not initialized/);
});

test('the server serves other work between runs: a timer set before a check fires before the check ends', async () => {
  await loadErrors([SCRIPT]);
  let fired = false;
  setImmediate(() => { fired = true; });
  await loadErrors([SCRIPT]);
  assert.equal(fired, true);
});
