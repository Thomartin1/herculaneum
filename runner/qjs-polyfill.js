// What linkedom's parser needs before it loads, and QuickJS lacks: atob and btoa.
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
if (typeof globalThis.atob !== 'function') {
  globalThis.atob = (s) => { s = String(s).replace(/[^A-Za-z0-9+/]/g, ''); let o = '', b = 0, n = 0; for (const c of s) { b = (b << 6) | A.indexOf(c); n += 6; if (n >= 8) { n -= 8; o += String.fromCharCode((b >> n) & 255); } } return o; };
  globalThis.btoa = (s) => { s = String(s); let o = ''; for (let i = 0; i < s.length; i += 3) { const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2); const t = (a << 16) | ((b || 0) << 8) | (c || 0); o += A[(t >> 18) & 63] + A[(t >> 12) & 63] + (i + 1 < s.length ? A[(t >> 6) & 63] : '=') + (i + 2 < s.length ? A[t & 63] : '='); } return o; };
}
// QuickJS has no Intl: number and date formats are asked of the frame's own Intl, so the page reads as it does in the browser.
if (typeof globalThis.Intl === 'undefined') {
  const hs = globalThis.__hostSync;
  const ask = (kind, l, o, v) => { try { const r = hs('intl', JSON.stringify([kind, l === undefined ? null : l, o || {}, v])); return r ? JSON.parse(r) : null; } catch (e) { return null; } };
  class NumberFormat {
    constructor(l, o) { this.l = l; this.o = o || {}; }
    format(n) {
      const o = this.o; n = Number(n);
      if (o.useGrouping === false && !o.style && !o.notation) { const max = o.maximumFractionDigits ?? 3; let s = n.toFixed(max); if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, ''); return s; }
      const r = ask('number', this.l, o, n); return r === null ? String(n) : r;
    }
    formatToParts(n) { return [{ type: 'literal', value: this.format(n) }]; }
    resolvedOptions() { return { locale: this.l || 'en-US', numberingSystem: 'latn', ...this.o }; }
  }
  class DateTimeFormat {
    constructor(l, o) { this.l = l; this.o = o || {}; }
    format(d) { const r = ask('date', this.l, this.o, d === undefined ? Date.now() : +new Date(d)); return r === null ? new Date(d).toString() : r; }
    formatToParts(d) { return [{ type: 'literal', value: this.format(d) }]; }
    resolvedOptions() { return { locale: this.l || 'en-US', timeZone: ask('zone') || 'UTC', calendar: 'gregory', ...this.o }; }
  }
  class Collator { constructor(l, o) { this.o = o || {}; } compare(a, b) { a = String(a); b = String(b); if (this.o.sensitivity === 'base' || this.o.sensitivity === 'accent') { a = a.toLowerCase(); b = b.toLowerCase(); } return a < b ? -1 : a > b ? 1 : 0; } resolvedOptions() { return { locale: 'en-US' }; } }
  class PluralRules { constructor(l, o) { this.o = o || {}; } select(n) { return this.o.type === 'ordinal' ? (n % 10 === 1 && n % 100 !== 11 ? 'one' : n % 10 === 2 && n % 100 !== 12 ? 'two' : n % 10 === 3 && n % 100 !== 13 ? 'few' : 'other') : n === 1 ? 'one' : 'other'; } }
  class RelativeTimeFormat { constructor(l, o) { this.l = l; this.o = o || {}; } format(v, u) { const r = ask('relative', this.l, this.o, [v, u]); return r === null ? v + ' ' + u : r; } }
  class ListFormat { constructor(l, o) { this.o = o || {}; } format(a) { a = [...a]; return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + (this.o.type === 'disjunction' ? ' or ' : ' and ') + a[a.length - 1]; } }
  globalThis.Intl = { NumberFormat, DateTimeFormat, Collator, PluralRules, RelativeTimeFormat, ListFormat, getCanonicalLocales: (l) => [].concat(l || []) };
  Number.prototype.toLocaleString = function (l, o) { return new NumberFormat(l, o).format(this); };
  const dateOpts = { date: { year: 'numeric', month: 'numeric', day: 'numeric' }, time: { hour: 'numeric', minute: 'numeric', second: 'numeric' } };
  Date.prototype.toLocaleDateString = function (l, o) { return new DateTimeFormat(l, o || dateOpts.date).format(this); };
  Date.prototype.toLocaleTimeString = function (l, o) { return new DateTimeFormat(l, o || dateOpts.time).format(this); };
  Date.prototype.toLocaleString = function (l, o) { return new DateTimeFormat(l, o || { ...dateOpts.date, ...dateOpts.time }).format(this); };
}

// QuickJS does not count an ArrayBuffer's bytes against its memory limit, so one request is capped here; a stream of smaller ones is stopped by the host's heap check.
// The prototype's constructor is replaced too, or the document could get the original back from any buffer.
{
  const Native = globalThis.ArrayBuffer;
  const Capped = new Proxy(Native, { construct(t, a, nt) { if (Number(a[0]) > 16 * 1024 * 1024) throw new RangeError('out of memory'); return Reflect.construct(t, a, nt === Capped ? t : nt); } });
  Object.defineProperty(Native.prototype, 'constructor', { value: Capped, writable: true, configurable: true });
  globalThis.ArrayBuffer = Capped;
}
