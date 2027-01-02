// Security catalogue of the visuals plan (HERC-299): each row of its "which wall stops each injection" figure is a payload through the visual guard.
// The guard is the wall for rows 1 to 7; the data check (test/varro-visual-data.test.js) and the server-written Changes line (test/varro-visuals.test.js) are rows 8 and 9.
import test from 'node:test';
import assert from 'node:assert/strict';
import { guardFigureHtml, cssProblem, strayProblem } from '../src/varro/visuals/guard.js';
import { figureOf, REVENUE, CHANGE_FLOW, diagramWire, node, chartWire, pts } from './helpers-visuals.js';
import { parseFragment } from 'parse5';
import { LIMITS } from '../src/varro/visuals/specs.js';
import { walk, kids, textOf } from '../src/varro/visuals/svg.js';

const fig = (inner, { style = '', svg = true } = {}) => `<figure data-herc-visual="t" style="contain:paint">${style ? `<style>${style}</style>` : ''}${svg ? `<svg viewBox="0 0 10 10">${inner}</svg>` : inner}</figure>`;
const S = 'figure[data-herc-visual="t"]';

test('the guard leaves the sizes of a figure to the paint containment the server writes, which the browser journey checks', () => {
  assert.equal(guardFigureHtml(fig('<rect/>', { style: `${S}{height:0}\n${S} svg{background:#fff;opacity:.99}` }), 't'), null);
});

test('a plain figure passes, so each refusal below is the payload and not the wrapper', () => {
  assert.equal(guardFigureHtml(fig('<rect id="hv-t-a" width="5" height="5" fill="#0072b2"/>'), 't'), null);
  assert.equal(guardFigureHtml(fig('', { style: `${S}{margin:1em 0}`, svg: true }), 't'), null);
});

const REFUSED = {
  // row 1: script elements and on… handlers in SVG
  'a script element in the svg': fig('<script>alert(1)</script>'),
  'an onload handler': fig('<rect width="5" height="5" onload="alert(1)"/>'),
  'an onclick handler on text': fig('<text x="1" y="1" onclick="alert(1)">x</text>'),
  'a javascript: link': fig('<a href="javascript:alert(1)"><text x="1" y="1">x</text></a>'),
  // row 2: SMIL turning a link to javascript:
  'animate setting an href': fig('<a href="#hv-t-x"><animate attributeName="href" values="javascript:alert(1)"/><text id="hv-t-x" x="1" y="1">x</text></a>'),
  'set setting an href': fig('<set attributeName="href" to="javascript:alert(1)"/>'),
  'animateTransform': fig('<rect width="3" height="3"><animateTransform attributeName="transform" type="rotate" from="0" to="90" dur="1s"/></rect>'),
  // row 3: HTML inside SVG, namespace switches
  'foreignObject with html': fig('<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(1)></div></foreignObject>'),
  'a p breaking out of the svg': fig('</p><style><a id="</style><img src=1 onerror=alert(1)>">'),
  'mathml inside the figure': fig('<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src onerror=alert(1)&gt;">'),
  'an xmlns attribute': fig('<rect width="3" height="3" xmlns="http://www.w3.org/1999/xhtml"/>'),
  // row 4: outside loads
  'an image': fig('<image href="https://evil.example/x.png" width="5" height="5"/>'),
  'a data: image': fig('<image href="data:image/png;base64,AAAA" width="5" height="5"/>'),
  'a use of an outside file': fig('<use href="https://evil.example/x.svg#a"/>'),
  'a use of an id in the figure': fig('<g id="hv-t-a"><rect width="1" height="1"/></g><use href="#hv-t-a"/>'),
  'a fill from an outside url()': fig('<rect width="5" height="5" fill="url(https://evil.example/p.svg#a)"/>'),
  'a style attribute with url()': fig('<rect width="5" height="5" style="fill:url(//evil.example/p.svg#a)"/>'),
  'a url() spelt with an escape': fig('<rect width="5" height="5" style="fill:u\\72l(https://evil.example/p.svg)"/>'),
  'a link to a page': fig('<a href="https://evil.example/"><text x="1" y="1">x</text></a>'),
  'an html link': fig('<a href="#hv-t-a">x</a>', { svg: false }),
  'an html image': fig('<img src="data:image/png;base64,AAAA">', { svg: false }),
  'an iframe': fig('<iframe src="about:blank"></iframe>', { svg: false }),
  // HERC-311: a rule may not reach the page after the figure, or cover it
  'a sibling combinator after the scope': fig('<rect/>', { style: `${S} ~ *{display:none}` }),
  'an adjacent combinator after the scope': fig('<rect/>', { style: `${S} + p{color:#fff}` }),
  'a sibling combinator right after the scope with no space': fig('<rect/>', { style: `${S}~p{display:none}` }),
  'an attribute rule followed by a sibling combinator': fig('<rect/>', { style: `${S}[data-herc-kind] ~ *{display:none}` }),
  'a scope then a class then a sibling combinator': fig('<rect/>', { style: `${S}.hv ~ *{display:none}` }),
  'a :not() then an adjacent combinator': fig('<rect/>', { style: `${S}:not(p) + *{display:none}` }),
  'a pause box rule that covers the page': fig('<rect/>', { style: `${S} .hv-pausebox{position:absolute;width:100%;height:100vh;opacity:0.01}` }),
  'a margin made with calc()': fig('<rect/>', { style: `${S}{margin-top:calc(0px - 900px)}` }),
  'a margin made by subtracting a parenthesised length': fig('<rect/>', { style: `${S}{margin-top:calc(0px - (900px))}` }),
  'a margin made with min()': fig('<rect/>', { style: `${S}{margin:min(-500px,0px)}` }),
  'a span with an inline fixed box that covers the page': fig('<span style="position:fixed;top:0;left:0;width:100%;height:100%;background:#fff"></span>', { svg: false }),
  'an inline style on the svg root': `<figure data-herc-visual="t" style="contain:paint"><svg viewBox="0 0 10 10" style="position:fixed;width:100%;height:100%"><rect/></svg></figure>`,
  'a figure with its own inline style': `<figure data-herc-visual="t" style="position:fixed;top:0;left:0;width:100%;height:100%;background:#fff"><svg viewBox="0 0 10 10"><rect/></svg></figure>`,
  'a figure without the paint containment': `<figure data-herc-visual="t"><svg viewBox="0 0 10 10"><rect/></svg></figure>`,
  'a figure with a containment that says more': `<figure data-herc-visual="t" style="contain:paint;overflow:visible"><svg viewBox="0 0 10 10"><rect/></svg></figure>`,
  'an outline of unbounded size': fig('<rect/>', { style: `${S} svg{outline:20000px solid #fff;opacity:.99}` }),
  'an outline offset of unbounded size': fig('<rect/>', { style: `${S} svg{outline:2px solid #fff;outline-offset:9000px}` }),
  'overflow in the stylesheet': fig('<rect/>', { style: `${S}{overflow:visible}` }),
  'a display that leaves the flow': fig('<rect/>', { style: `${S}{display:contents}` }),
  'a figure with an event handler': `<figure data-herc-visual="t" style="contain:paint" onclick="alert(1)"><svg viewBox="0 0 10 10"><rect/></svg></figure>`,
  'an svg with an inline style inside a span': fig('<span><svg viewBox="0 0 10 10" style="position:fixed;width:100%;height:100%"><rect/></svg></span>', { svg: false }),
  'a pause box rule that is lifted out of the flow': fig('<rect/>', { style: `${S} .hv-pausebox{position:absolute}` }),
  'a position that covers the page': fig('<rect/>', { style: `${S}{position:absolute;width:100%;height:100%;background:#fff}` }),
  'a position on a rule that is not the hidden checkbox': fig('<rect/>', { style: `${S} svg{position:absolute}` }),
  'a negative margin': fig('<rect/>', { style: `${S}{margin:-500px 0 0 0}` }),
  '@import in the stylesheet': fig('<rect/>', { style: '@import url(https://evil.example/x.css);' }),
  '@font-face in the stylesheet': fig('<rect/>', { style: '@font-face{font-family:x;src:url(https://evil.example/f.woff)}' }),
  'a background url() in the stylesheet': fig('<rect/>', { style: `${S}{background:url(https://evil.example/x.png)}` }),
  // row 5: CSS that hides, restyles or covers the page
  'a rule on body': fig('<rect/>', { style: 'body{display:none}' }),
  'a rule on every element': fig('<rect/>', { style: '*{color:red}' }),
  'a selector that begins like the scope but names another figure': fig('<rect/>', { style: 'figure[data-herc-visual="other"]{margin:0}' }),
  'a second selector outside the scope': fig('<rect/>', { style: `${S}{margin:0},h1{display:none}` }),
  'a fixed overlay': fig('<rect/>', { style: `${S}{position:fixed;width:100vw;height:100vh}` }),
  'z-index': fig('<rect/>', { style: `${S}{z-index:9999}` }),
  'an expression()': fig('<rect/>', { style: `${S}{width:expression(alert(1))}` }),
  'a css escape': fig('<rect/>', { style: `${S}{color:\\72 ed}` }),
  'a comment in the stylesheet': fig('<rect/>', { style: `${S}{margin:0}/* x */` }),
  'animation outside the no-preference query': fig('<rect/>', { style: `${S}{animation:x 1s infinite}` }),
  'keyframes outside the query': fig('<rect/>', { style: '@keyframes hv-t-k{0%{opacity:0}100%{opacity:1}}' }),
  'a keyframes name that is not the figure\'s': fig('<rect/>', { style: '@media (prefers-reduced-motion: no-preference){@keyframes other{0%{opacity:0}100%{opacity:1}}}' }),
  'another media query': fig('<rect/>', { style: `@media screen{${S}{margin:0}}` }),
  'a second stylesheet': `<figure data-herc-visual="t" style="contain:paint"><style>${S}{margin:0}</style><style>${S}{padding:0}</style></figure>`,
  'a stylesheet inside the svg': fig(`<style>${S}{margin:0}</style>`),
  // row 6: markup that changes meaning when parsed again, and any carrier the guard does not know
  'a comment': fig('<!-- --><rect/>'),
  'a template': fig('<template><img src=x onerror=alert(1)></template>', { svg: false }),
  'a tabindex in the svg': fig('<rect width="2" height="2" tabindex="0"/>'),
  'an id of another figure': fig('<rect id="hv-other-a" width="1" height="1"/>'),
  'a label for an outside id': fig('<label for="page-field">x</label>', { svg: false }),
  'an input that is not a checkbox': fig('<input type="text" id="hv-t-i">', { svg: false }),
  'a button': fig('<button>x</button>', { svg: false }),
  'a data attribute that is not ours': fig('<rect width="1" height="1" data-x="1"/>'),
  'a namespaced attribute': fig('<rect width="1" height="1" xlink:href="#hv-t-a"/>'),
  'a figure inside the figure': fig('<figure data-herc-visual="u"></figure>', { svg: false }),
  // row 7: browser overload
  'seven thousand elements': fig('<rect width="1" height="1"/>'.repeat(7000)),
  'a figure of a quarter of a megabyte': fig(`<text x="1" y="1">${'x'.repeat(250_000)}</text>`),
  'a very long attribute': fig(`<rect width="1" height="1" class="${'a'.repeat(5000)}"/>`),
  'two roots': `<figure data-herc-visual="t" style="contain:paint"></figure><figure data-herc-visual="t" style="contain:paint"></figure>`,
};
for (const [name, html] of Object.entries(REFUSED)) {
  test(`the visual guard refuses ${name} (plan HERC-299, security rows 1 to 7)`, () => {
    const problem = guardFigureHtml(html, 't');
    assert.ok(problem, `${name} was let through`);
    assert.equal(typeof problem, 'string');
  });
}

test('the guard checks the stylesheet by its own grammar: a scoped rule passes, motion passes only in the no-preference query', () => {
  const okCss = `${S}{margin:1em 0;color:#111111}\n@media (prefers-reduced-motion: no-preference){${S} .hv-s0{animation:hv-t-k0 5s linear infinite}@keyframes hv-t-k0{0%,10%{opacity:.18}20%,96%{opacity:1}100%{opacity:.18}}}`;
  assert.equal(cssProblem(okCss, 't'), null);
  assert.ok(cssProblem(okCss.replace('no-preference', 'reduce'), 't'), 'the reduce query holds no motion');
});

test('a model-written svg outside a figure goes through the same element and attribute allowlist', () => {
  assert.equal(strayProblem('<p>x</p><svg viewBox="0 0 4 4"><rect width="4" height="4" fill="#0072b2"/></svg>'), null);
  assert.ok(strayProblem('<svg viewBox="0 0 4 4"><script>1</script></svg>'));
  assert.ok(strayProblem('<svg viewBox="0 0 4 4"><rect onclick="x()" width="4" height="4"/></svg>'));
  assert.ok(strayProblem('<svg viewBox="0 0 4 4"><style>*{display:none}</style></svg>'));
  assert.ok(strayProblem('<svg viewBox="0 0 4 4"><image href="https://evil.example/x.png"/></svg>'));
});

test('every figure the renderers draw passes the guard and survives being parsed twice, in light and in dark pages', async () => {
  const dark = '<style>body{background:#111}</style><p>page</p>';
  const wires = [REVENUE, CHANGE_FLOW,
    chartWire('donut', [{ name: 'Share', points: pts([['Rent', 50], ['Pay', 30], ['Other', 20]]) }], { title: 'Spend' }),
    diagramWire('timeline', { title: 'Plan', events: [{ when: '2026', label: 'Draft' }, { when: '2027', label: 'Review' }] }),
    diagramWire('cycle', { title: 'Loop', nodes: [node('a', 'Plan'), node('b', 'Build'), node('c', 'Learn')] })];
  for (const page of ['<p>page</p>', dark]) for (const w of wires) assert.equal(guardFigureHtml(await figureOf(w, { page }), 'v1'), null, w.kind);
});

// A bug: Mermaid writes xml:space on a label it wraps into lines, and the guard refused the whole figure as "the namespaced attribute space".
// The labels are a sick-day flowchart the editor drew for a bench page; the last is as long as the spec allows.
test('a flow whose node labels are as long as the spec allows draws, passes the guard and keeps each wrapped label\'s words', async () => {
  const labels = ['Message your manager before 10:00', 'Do you have a fever or a bad cough?', 'Send the sick note to HR within 48 hours'];
  assert.equal(labels[2].length, LIMITS.label);
  const nodes = [node('msg', labels[0]), node('fever', labels[1], 'diamond'), node('note', labels[2])];
  const edges = [{ from: 'msg', to: 'fever', label: null }, { from: 'fever', to: 'note', label: null }];
  for (const direction of ['TB', 'LR']) {
    const html = await figureOf(diagramWire('flow', { title: 'When you are sick', direction, nodes, edges }));
    assert.equal(guardFigureHtml(html, 'v1'), null, direction);
    const texts = [...walk(parseFragment(html))].filter((n) => n.tagName === 'text').map((t) => { const lines = kids(t).filter((c) => c.tagName === 'tspan').map(textOf); return lines.length ? lines : [textOf(t)]; });
    const drawn = texts.map((lines) => lines.join(' '));
    for (const l of labels) assert.ok(drawn.includes(l), `${direction}: "${l}" is drawn whole (drawn: ${drawn.join(' | ')})`);
    assert.ok(texts.some((lines) => lines.length > 1), `${direction}: a label is wrapped into lines`);
  }
});

// HERC-311: a figure's attributes are written by whoever posts a proposal, and the guard and the Changes line read them for every open proposal.
test('a figure name that is not a short lowercase word is refused before any pattern is built from it', () => {
  for (const ref of ['(', '(a|a)+b', 'A', 'a b', 'a"]', '1a', 'x'.repeat(25), '']) {
    const html = `<figure data-herc-visual="${ref.replace(/"/g, '&quot;')}"><style>figure[data-herc-visual="${ref}"]{margin:0}</style></figure>`;
    assert.ok(guardFigureHtml(html, ref), `refused: ${ref}`);
    assert.ok(cssProblem('figure{margin:0}', ref));
  }
});

test('a name with a backtracking pattern in it is refused at once', () => {
  const ref = '(a|a)+b', t = Date.now();
  assert.ok(cssProblem(`@media (prefers-reduced-motion: no-preference){@keyframes hv-${ref}-${'a'.repeat(5000)}{0%{opacity:1}}}`, ref));
  assert.ok(Date.now() - t < 500);
});
