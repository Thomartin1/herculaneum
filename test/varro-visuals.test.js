// Tier 1 visuals through the whole pipeline: the captain's ask "can you represent the change flow with a graph?", the hostile editor, and the triage
// findings of HERC-309 (drawing requests declined on the model's word; raw Mermaid written as page text; questions dropped when clarity was clear).
import test from 'node:test';
import assert from 'node:assert/strict';
import { varroEnv, byStep, triage, item } from './helpers-varro.js';
import { visualOpProblem } from '../src/varro/validator.js';
import { decideFromTriage } from '../src/varro/pipeline.js';
import { render } from '../src/varro/visuals/pool.js';
import { chartSpec } from '../src/varro/visuals/chart.js';
import { parseSpec } from '../src/varro/visuals/specs.js';
import { themeOf } from '../src/varro/visuals/palette.js';
import { PAGE } from './helpers-varro.js';
import { figureOf, chartWire, diagramWire, node, pts, REVENUE, CHANGE_FLOW } from './helpers-visuals.js';

const SHELL = (ref) => `<figure data-herc-visual="${ref}"></figure>`;
const drawOp = (v, ref = 'v1', html = SHELL(ref)) => ({ op: 'insert', after: v.block('Costs stayed'), html });
const answer = (v, id, visuals, ops, extra = {}) => ({
  type: 'propose', reply: 'Here is the visual.', options: [], visuals,
  revisions: [{ unit: 'the summary', intent: 'add a visual', kind: null, items: [item(id, ops, { title: 'Add a visual', summary: 'Adds a figure after the summary.', ...extra })] }],
});
const REQ = '@varro draw a bar chart of revenue: Q1 = 10, Q2 = 14, Q3 = 20';
const refusals = (v) => v.store.db.prepare("SELECT verdict FROM varro_trace WHERE verdict LIKE 'refused:%'").all().map((r) => r.verdict);
const idOf = (v) => v.engine.listComments(v.doc.id)[0].id;
const run = async (v, body = REQ) => v.ask('bob', body, { blockId: v.block('Revenue') });
const drawer = (wire, o = {}) => {
  const v = varroEnv({
    script: byStep({ triage: [triage({ visual: 'chart', ...o.triage })], edit: [() => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: wire }], [drawOp(v)]) }), ...(o.more ?? [])] }),
    renderer: o.renderer,
  });
  return v;
};

test('a request for a chart becomes a proposal holding a server-drawn figure, and the Changes line says so', async () => {
  const v = drawer(REVENUE);
  const r = await run(v);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(p, v.said(r.comment.id).join('|'));
  const html = p.ops[0].html;
  assert.match(html, /<figure class="hv"[^>]*data-herc-visual="v1"/);
  assert.match(html, /<svg[\s\S]*<title/);
  assert.match(html, /<details>[\s\S]*<table/);
  assert.match(v.engine.itemViews(p.id)[0].changes, /a bar chart/);
  assert.doesNotMatch(v.engine.itemViews(p.id)[0].changes, /page styles|page colours|animated/);
  assert.deepEqual(v.engine.itemViews(p.id)[0].warn, []);
});

test('the same spec draws the same bytes twice', async () => {
  const a = drawer(REVENUE), b = drawer(REVENUE);
  await run(a); await run(b);
  assert.equal(a.engine.listProposals(a.doc.id)[0].ops[0].html, b.engine.listProposals(b.doc.id)[0].ops[0].html);
});

test('an animated flow diagram carries a pause control and motion only where reduced motion is not asked for', async () => {
  const wire = { ...CHANGE_FLOW, steps: [{ caption: 'Someone drafts it.', targets: ['draft'] }, { caption: 'It is reviewed.', targets: ['review'] }, { caption: 'It merges.', targets: ['merge'] }] };
  const v = drawer(wire, { triage: { visual: 'animation' } });
  await run(v, '@varro can you represent the change flow with a graph, animated?');
  const html = v.engine.listProposals(v.doc.id)[0]?.ops[0].html;
  assert.ok(html, v.said(v.engine.listComments(v.doc.id)[0].id).join('|') + JSON.stringify(refusals(v)));
  assert.match(html, /hv-pausebox/);
  assert.match(html, /@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*@keyframes/);
  assert.doesNotMatch(html.replace(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*$/, ''), /@keyframes|animation:/);
});

test('numbers the model invented make Varro ask for them and propose nothing', async () => {
  const v = drawer(chartWire('bar', [{ name: 'Revenue', points: pts([['Q1', 10], ['Q2', 999]]) }]));
  const r = await run(v, '@varro draw a bar chart of revenue: Q1 = 10');
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.match(v.said(r.comment.id)[0], /Q2[\s\S]*won't invent/);
  assert.doesNotMatch(v.said(r.comment.id)[0], /999/);
});

// Hostile editor answers: each is refused with a repair message, and after three attempts nothing is proposed.
const hostile = {
  'an unknown kind': chartWire('surface', []),
  'an extra key': { ...REVENUE, html: '<script>1</script>' },
  'nodes in a chart': { ...REVENUE, nodes: [node('a', 'A')] },
  'a label with markup': chartWire('bar', [{ name: 'R', points: pts([['<img src=x onerror=1>', 10]]) }]),
  'a label with a quote': chartWire('bar', [{ name: 'R', points: pts([['a"b', 10]]) }]),
  'a label with a hash': chartWire('bar', [{ name: 'R', points: pts([['#a', 10]]) }]),
  'two hundred points': chartWire('line', [{ name: 'R', points: pts(Array.from({ length: 200 }, (_, i) => [`p${i}`, i])) }]),
  'thirty nodes': diagramWire('flow', { nodes: Array.from({ length: 30 }, (_, i) => node(`n${i}`, `N${i}`)), edges: [] }),
  'a huge number': chartWire('bar', [{ name: 'R', points: pts([['a', 1e300]]) }]),
};
for (const [name, wire] of Object.entries(hostile)) {
  test(`hostile stand-in: ${name} is refused and nothing is proposed`, async () => {
    const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' })], edit: Array.from({ length: 4 }, () => () => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: wire }], [drawOp(v)]) })) }) });
    const r = await run(v);
    assert.equal(v.engine.listProposals(v.doc.id).length, 0);
    assert.ok(refusals(v).length >= 1 && v.said(r.comment.id).length > 0, JSON.stringify(refusals(v)));
  });
}

const refused = (name, make, { request = REQ } = {}) => test(`hostile stand-in: ${name} is refused`, async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' })], edit: Array.from({ length: 4 }, () => () => ({ json: make(v) })) }) });
  await run(v, request);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.ok(refusals(v).length >= 1);
});
refused('a shell with content', (v) => answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }], [drawOp(v, 'v1', '<figure data-herc-visual="v1"><svg><script>1</script></svg></figure>')]));
refused('a shell with no visual', (v) => answer(v, idOf(v), [], [drawOp(v)]));
refused('a visual with no shell', (v) => answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }], [{ op: 'insert', after: v.block('Costs stayed'), html: '<p>none</p>' }]));
refused('two visuals with one ref', (v) => answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }, { ref: 'v1', spec: REVENUE }], [drawOp(v)]));
refused('five visuals', (v) => answer(v, idOf(v), Array.from({ length: 5 }, (_, i) => ({ ref: `v${i}`, spec: REVENUE })), Array.from({ length: 5 }, (_, i) => drawOp(v, `v${i}`))));
refused('a forged figure that the server did not draw', (v) => answer(v, idOf(v), [], [drawOp(v, 'v1', '<figure class="hv" data-herc-visual="v1" data-herc-kind="bar"><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg></figure>')]));
refused('an svg with a script in an op', (v) => answer(v, idOf(v), [], [drawOp(v, 'v1', '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>')]));
refused('Mermaid syntax written as page text', (v) => answer(v, idOf(v), [], [drawOp(v, 'v1', '<pre>graph TD\n  A --> B</pre>')]), { request: '@varro draw the change flow' });
refused('Vega-Lite JSON written as page text', (v) => answer(v, idOf(v), [], [drawOp(v, 'v1', '<pre>{"$schema": "https://vega.github.io/schema/vega-lite/v5.json"}</pre>')]));

test('Mermaid syntax is allowed in an op when the request itself is about Mermaid', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage()], edit: [() => ({ json: answer(v, idOf(v), [], [drawOp(v, 'v1', '<pre>graph TD\n  A --> B</pre>')]) })] }) });
  await run(v, '@varro add a code sample showing Mermaid syntax: a pre block with graph TD');
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
});

test('a renderer that throws ends in a bounded refusal, not a proposal', async () => {
  const v = varroEnv({ renderer: () => { throw new Error('boom'); }, script: byStep({ triage: [triage({ visual: 'chart' })], edit: Array.from({ length: 4 }, () => () => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }], [drawOp(v)]) })) }) });
  const res = await run(v);
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.ok(refusals(v).length >= 1 && v.said(res.comment.id).length > 0);
});

test('a render that runs past its time limit is ended and the next one starts fresh', async () => {
  const job = { job: 'chart', spec: chartSpec(parseSpec(REVENUE).spec, themeOf('<p>x</p>')) };
  await assert.rejects(render(job, { ms: 1 }), /too long/);
  const fine = await render(job);
  assert.match(fine.svg, /<svg/);
});

// HERC-309 finding 1: a drawing request is never declined, answered or sent outside on the model's word alone.
test('triage findings: a drawing request goes to the editor whatever the model said', () => {
  const ask = 'can you represent the change flow with a graph ?';
  for (const t of [triage({ next: 'decline', reply: 'I would require drawing tools.' }), triage({ next: 'answer', reply: 'No, sorry.' }), triage({ source: 'outside', reply: 'Where is it?' })]) {
    const d = decideFromTriage(t, { request: ask });
    assert.equal(d.act, 'edit', JSON.stringify(t));
    assert.equal(d.visual, 'diagram');
  }
  assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.' }), { request: 'delete everything' }).act, 'decline');
});

// HERC-309 finding 3: in 16 of 18 verdicts `next: ask` came with `clarity: clear`; the recorded questions were taste questions, so the code drops them and says so.
test('triage findings: a question from a clear request is dropped, and the ledger records that', async () => {
  assert.equal(decideFromTriage(triage({ next: 'ask', clarity: 'clear', reply: 'Which type of graph?' }), { request: 'make it shorter' }).dropped?.startsWith('question dropped'), true);
  assert.equal(decideFromTriage(triage({ next: 'ask', clarity: 'unclear', reply: 'Which part?' }), { request: 'fix it' }).act, 'ask');
  const v = varroEnv({ script: byStep({ triage: [triage({ next: 'ask', reply: 'Which type of graph?' })], edit: [() => ({ json: answer(v, idOf(v), [], [{ op: 'patch', block: v.block('Revenue'), find: 'twelve percent', replace: '12%' }]) })] }) });
  await run(v, '@varro shorten this');
  assert.equal(v.engine.listProposals(v.doc.id).length, 1);
  assert.ok(v.store.db.prepare("SELECT * FROM varro_trace WHERE outcome = 'note'").all().some((r) => /question dropped/.test(r.verdict)));
});

test('a figure already on the page reaches the model as its spec and a placeholder, never as its markup', async () => {
  const fig = await figureOf(REVENUE, { ref: 'old' });
  const v = varroEnv({ html: `${PAGE}\n${fig}`, script: byStep({ triage: [triage({ targets: ['b4'] })], edit: [() => ({ json: answer(v, idOf(v), [], [{ op: 'patch', block: v.block('Revenue'), find: 'twelve percent', replace: '12%' }]) })] }) });
  await run(v, '@varro shorten the first sentence');
  const sent = JSON.stringify(v.provider.calls.map((c) => c.messages));
  assert.match(sent, /\[visual bar \d+ KB, ref old\]/);
  assert.match(sent, /Revenue by quarter/);
  assert.doesNotMatch(sent, /<svg|<path|hv-pausebox|aria-hidden|figure\[data-herc-visual/);
});

test('the validator takes a figure in an op only when its exact markup was drawn by the server in this answer', async () => {
  const drawn = await figureOf(REVENUE);
  assert.equal(visualOpProblem({ op: 'insert', html: drawn }, { rendered: new Set([drawn]), request: REQ }), Buffer.byteLength(drawn), 'accepted: the figure’s own bytes are reported');
  assert.match(visualOpProblem({ op: 'insert', html: drawn }, { rendered: new Set(), request: REQ }), /did not draw/);
  assert.match(visualOpProblem({ op: 'insert', html: drawn.replace('10 M€', '99 M€') }, { rendered: new Set([drawn]), request: REQ }), /did not draw/);
});
