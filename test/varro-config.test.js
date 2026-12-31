import test from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, ROUTING, ModelRefused, costMicro, retiringSoon, usableModel } from '../src/varro/config.js';

// Intent: price and routing tables as dated config with each model's retirement date (design 5.1, 5.2).
const T = Date.parse('2026-12-31T12:00:00Z');

test('every routed model is a pinned, versioned id with a listed price, and no alias', () => {
  const ids = new Set(Object.values(ROUTING).flatMap((r) => [r.model, ...r.onFailure.map((f) => f.model)]));
  for (const id of ids) {
    assert.ok(MODELS[id]?.eur, `${id} has no price`);
    assert.match(id, /\d{3,4}|-\d-\d/, `${id} is not versioned`);
    assert.doesNotMatch(id, /latest/);
    assert.equal(MODELS[id].preview ?? false, false, `${id} is a preview model on a routed step`);
  }
});

test('a retired, unpriced, preview or unknown model is refused; a preview one only for the evaluation', () => {
  assert.throws(() => usableModel('codestral-2508', { now: T }), ModelRefused); // retires 31 Dec 2026, no price
  assert.throws(() => usableModel('mistral-large-latest', { now: T }), /pinned and versioned/);
  assert.throws(() => usableModel('mistral-5-flash', { now: T }), /preview/);
  assert.equal(usableModel('mistral-5-flash', { now: T, evaluation: true }).name, 'Mistral 5 Flash');
  assert.equal(usableModel('mistral-small-2603', { now: T }).name, 'Mistral Small 4');
  const dated = { x: { name: 'x', eur: { in: 1, cached: null, out: 1 }, retires: '2027-01-10' } };
  assert.doesNotThrow(() => usableModel('x', { now: Date.parse('2027-01-10T12:00:00Z'), models: dated }));
  assert.throws(() => usableModel('x', { now: Date.parse('2027-01-11T00:00:01Z'), models: dated }), /retired on 2027-01-10/);
});

test('a routed model that retires within 30 days is listed for a warning', () => {
  const models = { a: { eur: {}, retires: '2027-01-15' }, b: { eur: {}, retires: '2027-06-01' }, c: { eur: {}, retires: null } };
  const routing = { s: { model: 'c', onFailure: [{ model: 'c' }, { model: 'a' }] }, t: { model: 'b', onFailure: [{ model: 'b' }] } };
  assert.deepEqual(retiringSoon(T, 30, routing, models), [{ model: 'a', retires: '2027-01-15' }]);
  assert.deepEqual(retiringSoon(T), []);
});

test("cost is worked from the table: Large 4 on the EU endpoint, cached input at its listed price, Small 4 cached at a tenth", () => {
  // 10 000 in (4 000 cached), 1 000 out. Large 4: (6000 x 0.595 + 4000 x 0.0595 + 1000 x 1.785) x 1.1 = 6 152.3, rounded up to 6 153 micro-euros
  assert.equal(costMicro('mistral-large-4-0', { in: 10_000, out: 1000, cachedIn: 4000 }), Math.ceil((3570 + 238 + 1785) * 1.1));
  // Small 4 lists no cached price: 4 000 cached tokens at 10 % of 0.1275
  assert.equal(costMicro('mistral-small-2603', { in: 10_000, out: 1000, cachedIn: 4000 }, { endpointFactor: 1 }), Math.ceil(6000 * 0.1275 + 4000 * 0.01275 + 1000 * 0.51));
  assert.throws(() => costMicro('mistral-medium-3-5', { in: 1, out: 1 }), ModelRefused);
});

test('a typo or wording fix goes Small 4 high, then Large 4 low (answer 3: Large 4 for second failures)', () => {
  assert.deepEqual(ROUTING.typo.onFailure.map((f) => `${f.model}/${f.reasoning}`), ['mistral-small-2603/high', 'mistral-large-4-0/low']);
});
