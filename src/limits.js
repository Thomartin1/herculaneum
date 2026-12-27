// Fixed-window counters in memory: enough for one server process, which is all SQLite allows anyway.
export class RateLimit {
  constructor(now = () => Date.now()) { this.now = now; this.hits = new Map(); }
  /** Count `cost` hits (bytes, for uploads) for `key`. False once more than `max` happened in the current window. */
  ok(key, max, windowMs, cost = 1) {
    const t = this.now();
    let e = this.hits.get(key);
    if (!e || t >= e.until) {
      if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (t >= v.until) this.hits.delete(k);
      e = { n: 0, until: t + windowMs };
      this.hits.set(key, e);
    }
    e.n += cost;
    return e.n <= max;
  }
}

/**
 * The key a per-address limit counts under. An IPv6 visitor usually holds a whole /64, so counting each
 * address separately would let one person step round every limit; they all count under the /64 instead.
 * IPv4 (also as ::ffff:a.b.c.d) and anything not an address stay as they are.
 */
export function addressKey(addr) {
  const s = String(addr ?? '').trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return mapped[1];
  if (!s.includes(':') || !/^[0-9a-f:.]+$/.test(s)) return s || 'unknown';
  let [head, tail = null, extra] = s.split('::');
  if (extra !== undefined || s.includes(':::')) return s;
  const parts = (x) => (x ? x.split(':') : []);
  const h = parts(head), t = tail === null ? [] : parts(tail);
  if (tail === null && h.length !== 8) return s;
  if (tail !== null && h.length + t.length > 7) return s;
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
