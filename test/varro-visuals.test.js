// Tier 1 visuals through the whole pipeline: the captain's ask "can you represent the change flow with a graph?", the hostile editor, and the triage
// findings of HERC-309 (drawing requests declined on the model's word; raw Mermaid written as page text; questions dropped when clarity was clear).
import test from 'node:test';
import assert from 'node:assert/strict';
import { varroEnv, byStep, triage, item } from './helpers-varro.js';
import { visualOpProblem } from '../src/varro/validator.js';
import { rawSyntaxProblem } from '../src/varro/visuals/index.js';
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
const figBlock = (v, ref) => { const m = new RegExp(`<figure[^>]*data-herc-visual="${ref}"[^>]*>`).exec(v.engine.doc(v.doc.id).html)[0]; return /data-b="(b\d+)"/.exec(m)[1]; };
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

// HERC-340: on HERC-305's visual bench the restyle route (Small 4 high first) drew 1 of 20 figures, Large 4 low 7 of 18.
test('a drawing request is edited by Large 4 low, repaired on it, then escalated to Large 4 medium; a page-wide wording change still starts on Small 4 high', async () => {
  // The wrong shape Small 4 high wrote most often on the bench: a bar chart whose points carry x.
  const scatterBar = chartWire('bar', [{ name: 'Revenue', points: pts([['Q1', 10, 1], ['Q2', 14, 2], ['Q3', 20, 3]]) }], { title: 'Revenue by quarter' });
  const wrong = () => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: scatterBar }], [drawOp(v)]) });
  const v = drawer(scatterBar, { more: [wrong, wrong] });
  const r = await run(v);
  const edits = (w) => w.provider.calls.filter((c) => c.schema?.name !== 'triage').map((c) => `${c.model}/${c.reasoning}`);
  assert.deepEqual(edits(v), ['mistral-large-4-0/low', 'mistral-large-4-0/low', 'mistral-large-4-0/medium']);
  assert.match(v.said(r.comment.id)[0], /only a scatter chart takes x/);

  const s = varroEnv({ script: byStep({ triage: [triage({ scope: 'global' })], edit: [() => ({ json: answer(s, idOf(s), [], [{ op: 'patch', block: s.block('Revenue'), find: 'twelve percent', replace: '12%' }]) })] }) });
  await run(s, '@varro write every percentage on the page as a number');
  assert.deepEqual(edits(s), ['mistral-small-2603/high']);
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

// On the visuals bench, Mistral Large 4 at the escalation step labelled its figure insert "restyle" in 2 of 24 requests; the engine's kind
// rule refused that last attempt, so the reader got no figure.
test('a figure insert the editor labelled restyle is proposed on the first call, without the label', async () => {
  const labelled = (v) => { const a = answer(v, idOf(v), [{ ref: 'flow', spec: CHANGE_FLOW }], [drawOp(v, 'flow')]); a.revisions[0].kind = 'restyle'; return a; };
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'diagram' })], edit: [() => ({ json: labelled(v) })] }) });
  const r = await run(v, '@varro can you represent the change flow with a graph ?');
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(p, v.said(r.comment.id).join('|') + JSON.stringify(refusals(v)));
  assert.match(p.ops[0].html, /<figure class="hv"[^>]*data-herc-visual="flow"[\s\S]*<svg/);
  assert.equal(p.kind, null);
  assert.equal(v.provider.calls.filter((c) => c.schema?.name === 'edit').length, 1);
  assert.deepEqual(refusals(v), []);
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
  'thirty nodes': diagramWire('flow', { nodes: Array.from({ length: 30 }, (_, i) => node(`n${i}`, `N${i}`)), edges: Array.from({ length: 29 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}`, label: null })) }),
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

// HERC-311. A proposal anyone who can comment may post reaches itemViews, which reads each figure's attributes.
const posted = (v, html) => v.engine.propose({ docId: v.doc.id, author: 'bob', requester: 'bob', intent: 'Draw', unit: 'the page', ops: [{ op: 'insert', after: v.block('Costs stayed'), html }] });
test('proposals with a hostile figure name or kind are shown without a throw or a hang', () => {
  const v = varroEnv({});
  const t = Date.now();
  for (const [ref, kind] of [['(', 'bar'], ['(a|a)+b', 'bar'], ['v1', 'constructor'], ['v1', '__proto__'], ['v1', 'toString']]) {
    const r = posted(v, `<figure data-herc-visual="${ref}" data-herc-kind="${kind}"><style>figure[data-herc-visual="${ref}"]{margin:0}@keyframes hv-${ref}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa{}</style><p>x</p></figure>`);
    assert.ok(r.ok, r.message);
    const [view] = v.engine.itemViews(r.proposal.id);
    assert.equal(view.clean, true);
  }
  assert.ok(Date.now() - t < 2000);
});

for (const [name, rule] of [['sibling', 'figure[data-herc-visual="v1"] ~ *{display:none}'], ['attribute then sibling', 'figure[data-herc-visual="v1"][data-herc-kind] ~ *{display:none}'], ['not() then adjacent', 'figure[data-herc-visual="v1"]:not(p) + *{display:none}']]) {
  test(`a ${name} rule in a figure is shown as a restyle of the page, not as a bar chart`, async () => {
    const v = varroEnv({});
    const drawn = (await figureOf(REVENUE)).replace(/(<style>)/, `$1${rule}\n`);
    const r = posted(v, drawn);
    assert.ok(r.ok, r.message);
    assert.match(v.engine.itemViews(r.proposal.id)[0].changes, /page styles/);
  });
}

test('an attr op cannot take the markers off a drawn figure to change its values unseen', () => {
  for (const op of [{ op: 'attr', block: 'b1', remove: ['data-herc-visual'] }, { op: 'attr', block: 'b1', set: { 'DATA-HERC-kind': 'x' } }]) assert.match(visualOpProblem(op, { rendered: new Set(), request: REQ }), /data-herc-/);
  assert.equal(visualOpProblem({ op: 'attr', block: 'b1', set: { class: 'x' } }, { rendered: new Set(), request: REQ }), 0);
});

test('an existing drawn figure cannot be changed by a page-wide transform or an edit of its inner blocks', async () => {
  const fig = await figureOf(REVENUE, { ref: 'old' });
  const v = varroEnv({ html: `${PAGE}\n${fig}`, script: byStep({ triage: [triage()], edit: Array.from({ length: 4 }, () => () => ({ json: answer(v, idOf(v), [], [{ op: 'transform', find: '20 M€', replace: '99 M€', scope: { within: figBlock(v, 'old'), blocks: null } }]) })) }) });
  await run(v, '@varro change 20 M€ to 99 M€ everywhere');
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.ok(refusals(v).some((x) => /drawn figure would change/.test(x)), JSON.stringify([refusals(v), v.said(v.engine.listComments(v.doc.id)[0].id), v.store.db.prepare('select step,outcome,verdict from varro_trace').all()]));
});

test('a changed existing chart is an insert of a new shell and a delete of the old figure, and the old ref is not reused', async () => {
  const fig = await figureOf(REVENUE, { ref: 'v1' });
  const v = varroEnv({ html: `${PAGE}\n${fig}`, script: byStep({ triage: [triage({ visual: 'chart' })], edit: [() => {
    const old = figBlock(v, 'v1');
    return { json: answer(v, idOf(v), [{ ref: 'v1', spec: { ...REVENUE, title: 'Revenue, renamed' } }], [drawOp(v), { op: 'delete', block: old }]) };
  }] }) });
  await run(v, REQ);
  const p = v.engine.listProposals(v.doc.id)[0];
  assert.ok(p, JSON.stringify(refusals(v)));
  assert.match(p.ops[0].html, /data-herc-visual="v1-2"/);
  assert.match(p.ops[0].html, /Revenue, renamed/);
});

test('two open proposals never draw with the same figure name', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' }), triage({ visual: 'chart' })], edit: [() => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }], [drawOp(v)]) }), () => ({ json: answer(v, v.engine.listComments(v.doc.id)[1].id, [{ ref: 'v1', spec: REVENUE }], [drawOp(v)]) })] }) });
  await run(v);
  await run(v, '@varro draw a second bar chart of revenue: Q1 = 10, Q2 = 14, Q3 = 20');
  const refs = v.engine.listProposals(v.doc.id).flatMap((p) => p.ops.map((o) => /data-herc-visual="([^"]+)"/.exec(o.html)[1]));
  assert.equal(refs.length, 2);
  assert.notEqual(refs[0], refs[1]);
});

test('a chart that lacks numbers asks only its own request; another request in the same job is edited', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' }), triage()], edit: [
    () => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: chartWire('bar', [{ name: 'R', points: pts([['Q1', 10], ['Q2', 999]]) }]) }], [drawOp(v)]) }),
    () => ({ json: answer(v, v.engine.listComments(v.doc.id)[1].id, [], [{ op: 'patch', block: v.block('Revenue'), find: 'twelve percent', replace: '12%' }]) }),
  ] }) });
  const a = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: '@varro draw a bar chart of revenue: Q1 = 10', blockId: v.block('Revenue') });
  const b = v.engine.addComment({ docId: v.doc.id, user: 'cleo', body: '@varro shorten this', blockId: v.block('Revenue') });
  assert.equal((await v.press('bob')).started, 2, 'both requests ran in one job');
  assert.match(v.said(a.comment.id).join('|'), /won't invent/);
  assert.doesNotMatch(v.said(b.comment.id).join('|'), /won't invent/);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.equal(p?.requester, 'cleo', 'the other request got its edit');
});

// HERC-311: the questions from a job's first edit and from its re-edit are both asked; an answer for nobody's request is repaired, never asked about.
const rev = (id, visuals, ops) => ({ unit: 'the summary', intent: 'add a visual', kind: null, items: [item(id, ops, { title: 'Add a visual', summary: 'Adds a figure after the summary.' })] });
const invented = (ref = 'v1') => ({ ref, spec: chartWire('bar', [{ name: 'R', points: pts([['Q1', 10], ['Q2', 999]]) }]) });

test('two requests that each lack numbers are both asked, even when the second is found only on the re-edit', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' }), triage({ visual: 'chart' }), triage()], edit: [
    () => { const [a, b] = v.engine.listComments(v.doc.id); return { json: { type: 'propose', reply: 'x', options: [], visuals: [invented('v1'), { ref: 'v2', spec: REVENUE }], revisions: [rev(a.id, 0, [drawOp(v, 'v1')]), rev(b.id, 0, [drawOp(v, 'v2')])] } }; },
    () => { const b = v.engine.listComments(v.doc.id)[1]; return { json: answer(v, b.id, [invented('v3')], [drawOp(v, 'v3')]) }; },
    () => { const c = v.engine.listComments(v.doc.id)[2]; return { json: answer(v, c.id, [], [{ op: 'patch', block: v.block('Revenue'), find: 'twelve percent', replace: '12%' }]) }; },
  ] }) });
  const a = v.engine.addComment({ docId: v.doc.id, user: 'bob', body: '@varro draw a bar chart of revenue: Q1 = 10', blockId: v.block('Revenue') });
  const b = v.engine.addComment({ docId: v.doc.id, user: 'cleo', body: '@varro draw a bar chart of revenue: Q1 = 10, Q2 = 14, Q3 = 20', blockId: v.block('Revenue') });
  const c = v.engine.addComment({ docId: v.doc.id, user: 'ana', body: '@varro shorten this', blockId: v.block('Revenue') });
  assert.equal((await v.press('bob')).started, 3, 'all three requests ran in one job');
  assert.match(v.said(a.comment.id).join('|'), /won't invent/);
  assert.match(v.said(b.comment.id).join('|'), /won't invent/);
  assert.equal(v.engine.listProposals(v.doc.id).filter((p) => p.requester === 'ana').length, 1, JSON.stringify([refusals(v), v.said(c.comment.id), v.store.db.prepare('select step,outcome,verdict from varro_trace').all()]));
});

test('a drawing item for nobody\'s request is sent back to the editor and nobody is asked about it', async () => {
  const v = varroEnv({ script: byStep({ triage: [triage({ visual: 'chart' })], edit: Array.from({ length: 4 }, () => () => ({ json: answer(v, 'c_nobody', [invented()], [drawOp(v)]) })) }) });
  const r = await run(v, '@varro draw a bar chart of revenue: Q1 = 10');
  assert.equal(v.engine.listProposals(v.doc.id).length, 0);
  assert.doesNotMatch(v.said(r.comment.id).join('|'), /won't invent/);
  assert.ok(refusals(v).some((x) => /no such request/.test(x)), JSON.stringify(refusals(v)));
});

// HERC-311: a stale proposal holding a drawn figure is refreshed with the figure as a placeholder, and the server's own figure goes back in.
const staleWithFigure = async (refreshOps) => {
  const PATCH = { find: 'Revenue grew by twelve percent in the third quarter', replace: 'Revenue grew twelve percent in the third quarter' };
  const inner = byStep({ triage: [triage({ visual: 'chart' })], edit: [() => ({ json: answer(v, idOf(v), [{ ref: 'v1', spec: REVENUE }], [{ op: 'patch', block: v.block('Revenue'), ...PATCH }, drawOp(v)]) })] });
  const v = varroEnv({ script: (req) => (req.schema?.name === 'refresh' ? refreshOps(req) : inner(req)) });
  v.engine.autoRefresh = false;
  await run(v);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(p, JSON.stringify(refusals(v)));
  const ed = v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: v.block('Revenue'), find: PATCH.find, replace: 'Revenue grew by twelve percent over the third quarter' }] });
  assert.ok(ed.ok, JSON.stringify(ed));
  return { v, p, PATCH };
};
const heldFigure = (p) => p.ops.find((o) => o.op === 'insert').html;
const refreshOf = (v) => v.provider.calls.filter((c) => c.schema?.name === 'refresh');

test('a refreshed proposal shows its figure to the model as a placeholder and keeps the figure the server drew', async () => {
  let ctx, held;
  const { v, p } = await staleWithFigure((req) => {
    ctx = JSON.stringify(req.messages);
    const ph = /<figure>\[visual bar \d+ KB, ref v1\][^<]*<\/figure>/.exec(JSON.parse(ctx)[0].content.replace(/\\"/g, '"'))?.[0];
    return { json: { obsolete: null, items: [{ item: 0, ops: [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent over the third quarter', replace: 'Revenue grew twelve percent' }, { op: 'insert', after: v.block('Costs stayed'), html: ph ?? '<p>no placeholder</p>' }] }] } };
  });
  held = heldFigure(p);
  const r = await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.ok(r.ok !== false, JSON.stringify(r));
  assert.doesNotMatch(ctx, /<svg|<style/);
  assert.match(ctx, /ref v1/);
  const [q] = v.engine.listProposals(v.doc.id);
  assert.equal(heldFigure(q), held);
});

test('a refresh of a revision that replaces a figure sends the old figure to the model as a placeholder, in the blocks too', async () => {
  const fig = await figureOf(REVENUE, { ref: 'old' });
  let ctx = '';
  const inner = byStep({ triage: [triage({ visual: 'chart' })], edit: [() => {
    const old = figBlock(v, 'old');
    return { json: answer(v, idOf(v), [{ ref: 'v1', spec: { ...REVENUE, title: 'Revenue, renamed' } }], [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent in the third quarter', replace: 'Revenue grew twelve percent in the third quarter' }, drawOp(v), { op: 'delete', block: old }]) };
  }] });
  const v = varroEnv({ html: `${PAGE}\n${fig}`, script: (req) => { if (req.schema?.name === 'refresh') { ctx = JSON.stringify(req.messages); return { json: { obsolete: 'done', items: [] } }; } return inner(req); } });
  v.engine.autoRefresh = false;
  await run(v);
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(p, JSON.stringify(refusals(v)));
  v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: v.block('Revenue'), find: 'Revenue grew by twelve percent in the third quarter', replace: 'Revenue grew by twelve percent over the third quarter' }] });
  await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.ok(ctx, 'the model was asked');
  assert.match(ctx, /ref old/);
  assert.doesNotMatch(ctx, /<svg|<style|<table/);
});

test('a refresh that writes the placeholder of an inline image back is refused', async () => {
  const IMG = `<p>Logo <img src="data:image/png;base64,${'A'.repeat(400)}"> here</p>`;
  const PATCH = { find: 'Revenue grew by twelve percent in the third quarter', replace: 'Revenue grew twelve percent in the third quarter' };
  const v = varroEnv({ html: `${PAGE}\n${IMG}`, script: (req) => {
    if (req.schema?.name === 'triage') return { json: triage() };
    if (req.schema?.name === 'refresh') return { json: { obsolete: null, items: [{ item: 0, ops: [{ op: 'insert', after: v.block('Costs stayed'), html: '<p>Logo [image 1 KB] here</p>' }] }] } };
    return { json: answer(v, idOf(v), [], [{ op: 'patch', block: v.block('Revenue'), ...PATCH }]) };
  } });
  v.engine.autoRefresh = false;
  await run(v, '@varro shorten the revenue sentence');
  const [p] = v.engine.listProposals(v.doc.id);
  assert.ok(p, JSON.stringify(refusals(v)));
  v.engine.directEdit({ docId: v.doc.id, user: 'cleo', ops: [{ op: 'patch', block: v.block('Revenue'), find: PATCH.find, replace: 'Revenue grew by twelve percent over the third quarter' }] });
  const r = await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.equal(r.reason, 'regenerator-failed');
  assert.equal(refreshOf(v).length, 2);
});

test('a refresh that writes a placeholder for a figure the revision does not hold is refused', async () => {
  const { v, p } = await staleWithFigure(() => ({ json: { obsolete: null, items: [{ item: 0, ops: [{ op: 'insert', after: v.block('Costs stayed'), html: '<figure>[visual bar 3 KB, ref nope] spec: {}</figure>' }] }] } }));
  const r = await v.engine.refresh(p.id, { maxAttempts: 1 });
  assert.equal(r.reason, 'regenerator-failed');
  assert.equal(refreshOf(v).length, 2);
});

test('words that only look like drawing requests are not drawing requests', () => {
  for (const q of ['What are the drawbacks of this plan?', 'Move the drawer text to the end', 'Rename the workflow section', 'Explain the drawdown clause', 'Add an example to illustrate the point', 'What is the timeline for launch?', 'The plot of the novel is thin: shorten it', 'Quelle est la chronologie du projet ?']) {
    assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.' }), { request: q }).act, 'decline', q);
  }
  assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.' }), { request: 'Draw a diagram of the workflow' }).visual, 'diagram');
  assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.' }), { request: 'Sketch the flow' }).visual, 'diagram');
  for (const q of ['Add a timeline of the releases', 'make a quick timeline', 'Ajoute une chronologie des versions', 'Create a plot of revenue', 'Plot revenue by quarter', '@varro please plot the costs', "Trace la courbe du chiffre d'affaires", 'Montre une chronologie des versions', 'Insère une chronologie']) assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.' }), { request: q }).act, 'edit', q);
  assert.equal(decideFromTriage(triage({ next: 'decline', reply: 'No.', visual: 'diagram' }), { request: 'What is the timeline for launch?' }).act, 'edit', 'the triage model may still say drawing');
});

test('a heading that reads Timeline, Journey or Pie is a heading, not Mermaid syntax', () => {
  for (const h of ['Timeline', 'Journey', 'Pie', 'Gantt', 'Mindmap']) assert.equal(rawSyntaxProblem(`<h2>${h}</h2>`), null, h);
  assert.ok(rawSyntaxProblem('graph TD\n A --> B'));
  assert.ok(rawSyntaxProblem('sequenceDiagram\n A->>B: hi'));
  assert.ok(rawSyntaxProblem('timeline\n 2020 : a'));
});

test('a render that times out ends its own worker and its neighbours on it, and leaves the next worker alone', async () => {
  const job = { job: 'chart', spec: chartSpec(parseSpec(REVENUE).spec, themeOf('<p>x</p>')) };
  await render(job); // a worker is up
  // The neighbour's own limit is far off, so only the ending of its worker can fail it quickly.
  const t0 = Date.now(), neighbour = render(job, { ms: 20_000 }), slow = render(job, { ms: 1 });
  await assert.rejects(slow, /too long/);
  const next = render(job); // starts on a fresh worker while the old one is still going down
  await assert.rejects(neighbour, /too long|stopped/);
  assert.ok(Date.now() - t0 < 5000, 'the neighbour ended with its worker, not at its own limit');
  assert.match((await next).svg, /<svg/);
});

test('a mark that two steps light is lit from the first of them', async () => {
  const wire = { ...CHANGE_FLOW, steps: [{ caption: 'Draft.', targets: ['draft'] }, { caption: 'Review.', targets: ['review'] }, { caption: 'Back to draft.', targets: ['draft', 'merge'] }] };
  const html = await figureOf(wire);
  assert.ok(!/hv-s0[^"]*hv-s2|hv-s2[^"]*hv-s0/.test(html), 'no mark carries two step classes');
  // Draft is lit at steps 0 and 2 and takes the class of step 0; among the nodes only merge, lit by step 2 alone, carries hv-s2.
  assert.equal(html.match(/class="node default hv-s0"/g)?.length, 1);
  assert.equal(html.match(/class="node default hv-s2"/g)?.length, 1);
});

test('difference and mean are computed by the renderer and shown in the table and the description', async () => {
  const html = await figureOf({ ...REVENUE, show: 'difference' });
  assert.match(html, /<th>Change<\/th>/);
  assert.match(html, /<th>Q2<\/th><td>14 M€<\/td><td>\+4 M€<\/td>/);
  assert.match(html, /<th>Q3<\/th><td>20 M€<\/td><td>\+6 M€<\/td>/);
  assert.match(html, /Change from Q1 to Q3: \+10 M€/);
  const mean = await figureOf({ ...REVENUE, show: 'mean' });
  assert.match(mean, /<th>Mean<\/th><th>14.67 M€<\/th>/);
  assert.equal(parseSpec({ ...chartWire('donut', [{ name: 'a', points: pts([['a', 1], ['b', 2]]) }]), show: 'mean' }).ok, false);
});

// Mermaid reads a colon in a timeline as the separator between a period and its events; the onboarding page's "Monday 09:00" was drawn as "Monday 09 –00".
test('a time in a timeline is drawn as written, colon included', async () => {
  const html = await figureOf(diagramWire('timeline', { title: 'Your first week', events: [{ when: 'Monday 09:00', label: 'Laptop at the front desk' }, { when: 'Day 3', label: 'Team lunch at 12:30' }] }));
  assert.match(html, />Monday 09:00<\/text>/);
  assert.match(html, />Team lunch at 12:30<\/text>/);
});
