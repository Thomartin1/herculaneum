// The ask: every spec the schema allows is drawn at the page column with text of at least 11 px, instead of refused at the renderer's own layout
// check (timelines of up to 12 events, sequences of up to 6 actors, cycles of up to 8 nodes, left-to-right flows, two-bar charts, twelve-month lines).
// The specs use the words and numbers of the bench pages about couriers, batched trips and onboarding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFragment } from 'parse5';
import { render } from '../src/varro/visuals/pool.js';
import { chartSpec } from '../src/varro/visuals/chart.js';
import { parseSpec } from '../src/varro/visuals/specs.js';
import { themeOf } from '../src/varro/visuals/palette.js';
import { prepare, layoutProblem, COLUMN } from '../src/varro/visuals/svg.js';
import { figureOf, chartWire, diagramWire, node, pts } from './helpers-visuals.js';

const edge = (from, to, label = null) => ({ from, to, label });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CITIES = ['Marlow', 'Ashby', 'Dunmere'];
const PILOT = ['Pilot starts in Marlow with ten couriers', 'Ashby joins the pilot', 'Batching turned on for lunch orders', 'Rain rule added for bikes',
  'Dunmere joins, dedupe keys proposed', 'Producer adds the dedupe key', 'Payout service checks the key', 'Duplicate count compared for a quarter',
  'Stock and notifications follow', 'Kestrel volume doubles in March data', 'Harrow steady, no change needed', 'Remaining consumers, no deadline yet'];
const DAILY = [412, 398, 431, 455, 470, 388, 362, 405, 419, 428, 447, 466, 391, 371, 409, 415, 433, 452, 478, 395, 368,
  401, 424, 437, 458, 481, 399, 377, 416, 422, 440, 461, 486, 402, 381, 420, 429, 446, 469, 490];
/** Forty days of orders: more labels than a slanted axis holds in the column. */
const DAYS_40 = chartWire('line', [{ name: 'Orders', points: pts(DAILY.map((y, i) => [`Day ${i + 1}`, y])) }], { title: 'Orders per day over the pilot', yTitle: 'Orders' });
/** Eight series with long names: a legend wider than the column on one row. */
const PAY_GROUPS = chartWire('area', ['Marlow couriers on bikes', 'Marlow couriers on scooters', 'Ashby couriers on bikes', 'Ashby couriers on scooters',
  'Dunmere couriers on bikes', 'Dunmere couriers on scooters', 'Kestrel couriers on bikes', 'Harrow couriers on bikes']
  .map((name, s) => ({ name, points: pts(MONTHS.map((m, i) => [m, 120 + 15 * s + 4 * i])) })), { title: 'Online hours by courier group', yTitle: 'Online hours' });

const SPECS = {
  'a timeline of 3 events': diagramWire('timeline', { title: 'Your first week', events: [{ when: 'Monday 09:00', label: 'Laptop at the front desk' }, { when: 'Days 1 and 2', label: 'Setup and introductions' }, { when: 'Day 3', label: 'Sit with your team' }] }),
  'a timeline of 12 events': diagramWire('timeline', { title: 'The pilot through the year', events: MONTHS.map((m, i) => ({ when: `${m} 2026, week ${i + 1} of the pilot`, label: PILOT[i] })) }),
  'a sequence of 4 actors': diagramWire('sequence', {
    title: 'Who tells whom during the batch', nodes: [node('sys', 'System'), node('cour', 'Courier'), node('ca', 'Customer A'), node('cb', 'Customer B')],
    edges: [edge('sys', 'cour', 'Order A assigned'), edge('sys', 'ca', 'Courier is on the way'), edge('sys', 'cour', 'Order B 400 metres away'), edge('sys', 'ca', 'Detour costs under three minutes'),
      edge('sys', 'cb', 'New arrival time for order B'), edge('cour', 'sys', 'Picked up order B'), edge('cour', 'ca', 'Order A delivered first'), edge('cour', 'cb', 'Order B delivered last')],
  }),
  'a sequence of 6 actors': diagramWire('sequence', {
    title: 'A duplicate delivery and its dedupe key',
    nodes: [node('prod', 'Order service producer'), node('bus', 'Event bus'), node('pay', 'Payout service consumer'), node('tab', 'Handled events table'), node('stock', 'Stock service'), node('note', 'Notification service')],
    edges: [edge('prod', 'bus', 'Order paid, with dedupe key'), edge('bus', 'pay', 'Deliver order paid'), edge('pay', 'tab', 'Insert the key in one transaction'), edge('bus', 'pay', 'Deliver the same event again'),
      edge('pay', 'tab', 'Insert fails, key already seen'), edge('bus', 'stock', 'Deliver order paid'), edge('bus', 'note', 'Deliver order paid'), edge('note', 'prod', 'Receipt sent to the customer')],
  }),
  'a cycle of 4 nodes': diagramWire('cycle', { title: 'The review cycle', nodes: [node('draft', 'Draft'), node('review', 'Review'), node('revise', 'Revise'), node('merge', 'Merge')] }),
  'a cycle of 8 nodes': diagramWire('cycle', {
    title: 'A batched trip from start to next order',
    nodes: [node('accept', 'Courier accepts order A'), node('ra', 'Ride to restaurant A'), node('pa', 'Pick up order A'), node('offer', 'Order B offered nearby'),
      node('rb', 'Pick up order B'), node('da', 'Deliver order A first'), node('db', 'Deliver order B last'), node('idle', 'Wait for the next order')],
  }),
  'a left-to-right flow of 4 boxes': diagramWire('flow', {
    title: 'What to do when you are sick', direction: 'LR',
    nodes: [node('n1', 'You feel sick', 'round'), node('n2', 'Message your manager before 10:00'), node('n3', 'Still sick after three days?', 'diamond'), node('n4', 'Get a doctor note from day four')],
    edges: [edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4', 'yes')],
  }),
  'a flow of 4 boxes with no direction': diagramWire('flow', {
    title: 'How a change flows', nodes: [node('draft', 'Draft'), node('review', 'Review', 'diamond'), node('merge', 'Merge', 'round'), node('deploy', 'Deploy')],
    edges: [edge('draft', 'review'), edge('review', 'merge', 'approved'), edge('review', 'draft', 'changes'), edge('merge', 'deploy')],
  }),
  'a left-to-right flow of 8 boxes with labelled links': diagramWire('flow', {
    title: 'Courier trip flow', direction: 'LR',
    nodes: [node('s', 'Start'), node('h', 'Heading to Restaurant A'), node('a', 'At Restaurant A (pick up A)'), node('b', 'Order B appears 400 m away'),
      node('pb', 'Pick up order B'), node('da', 'Deliver order A'), node('db', 'Deliver order B'), node('d', 'Done')],
    edges: [edge('s', 'h', 'courier starts'), edge('h', 'a', 'arrives'), edge('a', 'b', 'waits for A'), edge('b', 'pb', 'system approves detour'),
      edge('pb', 'da', 'pick up B'), edge('da', 'db', 'deliver A first'), edge('db', 'd', 'deliver B')],
  }),
  'a chart of two bars, one below zero': chartWire('bar', [{ name: 'Change in ten minutes of rain', points: pts([['Orders', 40], ['Courier bikes', -20]]) }], { title: 'What the rain does within ten minutes', yTitle: 'Change', unit: '%' }),
  'a line of twelve months for three cities': chartWire('line', CITIES.map((name, c) => ({
    name, points: pts(MONTHS.map((m, i) => [m, [[16.1, 16.0, 16.3, 16.2, 16.4, 16.5, 17.3, 17.4, 17.2, 17.5, 17.6, 17.9], [14.2, 14.4, 14.3, 14.6, 14.5, 14.7, 15.6, 15.5, 15.8, 15.7, 15.9, 16.0], [13.8, 13.7, 14.0, 13.9, 14.1, 14.0, 15.1, 15.3, 15.2, 15.4, 15.3, 15.6]][c][i]])),
  })), { title: 'Hourly earnings by city', yTitle: 'Earnings per hour', unit: '€' }),
  'a line of forty days': DAYS_40,
  'an area of eight series with long names': PAY_GROUPS,
};

// The size a reader gets: each text's own or inherited font size, shrunk as the browser shrinks a drawing wider than the column.
function smallestText(html) {
  const attr = (n, k) => n.attrs?.find((a) => a.name === k)?.value;
  let svg = null;
  const sizes = [];
  const visit = (n, size) => {
    const own = attr(n, 'font-size') ?? /font-size:\s*([^;]+)/.exec(attr(n, 'style') ?? '')?.[1];
    const fs = own ?? size;
    if (n.tagName === 'svg') svg ??= n;
    if (n.tagName === 'text') sizes.push(fs);
    for (const c of n.childNodes ?? []) visit(c, fs);
  };
  visit(parseFragment(html), null);
  assert.ok(sizes.length && sizes.every((s) => /^[\d.]+px$/.test(s ?? '')), `every text carries a size in px: ${sizes}`);
  const width = Number(attr(svg, 'viewBox').split(/[\s,]+/)[2]);
  return Math.min(...sizes.map(parseFloat)) * Math.min(1, COLUMN / width);
}

test('every diagram and chart the ask names is drawn with text of at least 11 px in the page column', async () => {
  for (const [name, wire] of Object.entries(SPECS)) {
    const html = await figureOf(wire).catch((e) => assert.fail(`${name}: ${e.message}`));
    const px = smallestText(html);
    assert.ok(px >= 11, `${name}: its smallest text is ${px.toFixed(1)} px`);
  }
});

test('a legend of eight long series names writes each name whole', async () => {
  const html = await figureOf(PAY_GROUPS);
  for (const { name } of PAY_GROUPS.series) assert.match(html, new RegExp(`>${name}</text>`), name);
});

// The layout check promises no text over other text: labels slanted alike on a crowded axis cross each other, and the check finds it.
test('the layout check refuses slanted axis labels that cross, as forty days drawn at the chart\'s own size have', async () => {
  const raw = await render({ job: 'chart', spec: chartSpec(parseSpec(DAYS_40).spec, themeOf('<p>page</p>')) });
  const { root, box } = prepare(raw.svg, { prefix: 'hv-t-' });
  assert.match(layoutProblem(root, box) ?? 'no problem found', /^the labels "Day \d+" and "Day \d+" overlap/);
});
