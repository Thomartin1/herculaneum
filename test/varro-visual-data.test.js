// The data check (plan tier 1, row "data check on bench pages"): a chart may plot only numbers the page or the requesting comment states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { missingValues, askForNumbers, numbersIn } from '../src/varro/visuals/datacheck.js';
import { parseSpec } from '../src/varro/visuals/specs.js';
import { chartWire, pts } from './helpers-visuals.js';

const bench = (d) => readFileSync(new URL(`../bench/corpus/${d}/doc.html`, import.meta.url), 'utf8');
const spec = (rows, kind = 'bar') => { const p = parseSpec(chartWire(kind, [{ name: 'S', points: pts(rows) }])); assert.ok(p.ok, p.error); return p.spec; };
const miss = (s, page, request) => missingValues(s, { page, request }).map((m) => m.label);

test('prices in a table on the pricing page pass; an invented price is missing', () => {
  const page = bench('03-pricing-table');
  assert.deepEqual(miss(spec([['Starter', 0], ['Team', 10], ['Business', 22]]), page), []);
  assert.deepEqual(miss(spec([['Starter', 0], ['Team', 11], ['Business', 22]]), page), ['Team']);
});

test('values held only in a JSON data block of the dashboard count as the page stating them', () => {
  const page = bench('09-data-dashboard');
  assert.deepEqual(miss(spec([['Jan', 412], ['Feb', 398], ['Mar', 440]]), page), []);
  assert.deepEqual(miss(spec([['Jan', 412], ['Feb', 399]]), page), ['Feb']);
});

test('numbers in the requesting comment count, with thousands separators, k and percent', () => {
  const page = '<p>Nothing numeric here.</p>';
  assert.deepEqual(miss(spec([['A', 1200], ['B', 3500], ['C', 0.25]]), page, 'Plot A = 1,200, B = 3.5k and C = 25%'), []);
  assert.deepEqual(miss(spec([['A', 1200], ['B', 3500]]), page, 'Plot A = 1 200 and B = 3 500'), []);
  assert.deepEqual(miss(spec([['A', 1200]]), page, 'Plot A = 1.200,00'), []);
});

test('number words on the page count, in English and French', () => {
  assert.deepEqual(miss(spec([['Growth', 12]]), '<p>Revenue grew by twelve percent.</p>'), []);
  assert.deepEqual(miss(spec([['Croissance', 12]]), '<p>La croissance est de douze pour cent.</p>'), []);
});

test('script text is not page text: a number only a program holds is missing', () => {
  assert.deepEqual(miss(spec([['X', 777]]), '<p>hi</p><script>const n = 777;</script>'), ['X']);
});

test('the question names what is missing by label and never repeats the invented number', () => {
  const m = missingValues(spec([['Team', 987654], ['Starter', 0]]), { page: bench('03-pricing-table'), request: '' });
  const q = askForNumbers(m);
  assert.match(q, /Team/);
  assert.doesNotMatch(q, /987654/);
});

test('a number with a decimal comma is read as a decimal, not as thousands', () => {
  assert.ok(numbersIn('pi is 3,14').includes(3.14));
});

test('values printed as text inside the weekly report’s own SVG chart pass; a different one is missing', () => {
  const page = bench('04-weekly-report-svg');
  assert.deepEqual(miss(spec([['Week 1', 31], ['Week 2', 36], ['Week 3', 24], ['Week 4', 44]]), page), []);
  assert.deepEqual(miss(spec([['Week 1', 31], ['Week 2', 37]]), page), ['Week 2']);
});
