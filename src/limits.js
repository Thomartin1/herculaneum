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
