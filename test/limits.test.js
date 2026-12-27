// Per-address limits count an IPv6 visitor by its /64 (alpha security review, finding 1): one person holds a whole /64.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addressKey } from '../src/limits.js';

test('two addresses of one IPv6 /64 share a key, another /64 does not', () => {
  const a = addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  assert.equal(a, '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8:1:2::1'), a);
  assert.equal(addressKey('2001:0DB8:1:2:0:0:0:9'), a);
  assert.notEqual(addressKey('2001:db8:1:3::1'), a);
});

test('compressed forms and IPv4 keep their meaning', () => {
  assert.equal(addressKey('::1'), '0:0:0:0::/64');
  assert.equal(addressKey('203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey(undefined), 'unknown');
  assert.equal(addressKey('not an address'), 'not an address');
});
