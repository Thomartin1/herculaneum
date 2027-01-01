// What a proposal adds that a reader of the review should look at twice (design 7.3), read from the page before and after, never from the model's words.
// `refusals` are what the validator turns away; `reviewWarnings` are what the review shows beside the Changes line. Both compare the two versions:
// a thing the page already had is not news, only a kind of thing the edit adds more of.
// Every pattern is linear in the text it reads: a page is untrusted text of up to 5 MB and the server has one thread.
import { parse } from 'parse5';
import { NAMED } from './colour-names.js';
import { docBackground } from './docbg.js';

const MAX_SCRIPT = 2_000_000;
const REFUSED_ELEMENTS = ['script', 'iframe', 'object', 'embed', 'base', 'form', 'link'];
const URL_ATTRS = new Set(['src', 'href', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'background', 'ping', 'cite']);
const ZERO_WIDTH = /[\u200b-\u200f\u2060-\u2064\u202a-\u202e\u2066-\u2069\ufeff\u00ad]/g;

export const WARNINGS = {
  outside: 'This sends or loads something from outside the page.',
  data: 'This script reads or stores data in the browser.',
  code: 'This script builds code from text.',
  moves: 'This moves the reader elsewhere.',
  hidden: 'This adds text readers cannot see.',
};

/** The URL a browser would act on: it drops tabs, newlines and other control characters and any leading spaces, and ignores case. */
const plainUrl = (v) => String(v).replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase();
const isOutside = (u) => /^(https?:|wss?:|ftp:|\/\/)/.test(plainUrl(u));
const isScriptUrl = (u) => /^(javascript|vbscript):/.test(plainUrl(u));

/** The text with `\uXXXX` and `\u{X}` escapes decoded, so that `\u0066etch(` reads as the call it is. */
const decoded = (s) => s
  .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (m, h) => { const c = parseInt(h, 16); return c <= 0x10ffff ? String.fromCodePoint(c) : m; })
  .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

const textOf = (n) => (n.childNodes ?? []).map((c) => (c.nodeName === '#text' ? c.value : textOf(c))).join('');

function toRgb(value) {
  const v = String(value).trim().toLowerCase().replace(/\s*!important$/, '');
  let m;
  if ((m = /^#([0-9a-f]{3})$/.exec(v))) return [...m[1]].map((h) => parseInt(h + h, 16));
  if ((m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v))) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v))) return [+m[1], +m[2], +m[3]];
  if (NAMED[v]) return NAMED[v];
  return null;
}
const sameColour = (a, b) => { const x = toRgb(a), y = toRgb(b); return !!x && !!y && x.every((n, i) => n === y[i]); };

const declarationsOf = (css) => css.split(/[;{}]/).map((d) => { const i = d.indexOf(':'); return i < 0 ? null : [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()]; }).filter((d) => d && d[0]);
const HIDING = [
  [/^display$/, /^none\b/], [/^visibility$/, /^(hidden|collapse)\b/], [/^opacity$/, /^0(\.0+)?$/], [/^font-size$/, /^0(px|em|rem|pt|%)?$/],
  [/^color$/, /^transparent$/], [/^text-indent$/, /^-\d{3,}/], [/^(height|width|max-height|max-width)$/, /^0(px|em|rem)?$/], [/^(clip|clip-path)$/, /^(rect\(\s*0|inset\(\s*50%|circle\(\s*0)/],
];
const ADDRESSY = /(https?:\/\/|www\.)\S|\b[a-z0-9-]+\.(com|org|net|app|io|example)\b/i;
const hides = ([name, value]) => HIDING.some(([n, v]) => n.test(name) && v.test(value.toLowerCase()));

/** Outside addresses an inline style or a style element loads: url(), @import, image-set(). */
function cssAddresses(css) {
  const found = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]*))\s*\)/gi)) found.push(m[1] ?? m[2] ?? m[3] ?? '');
  for (const m of css.matchAll(/@import\s+(['"])([^'"\n]*)\1/gi)) found.push(m[2]);
  for (const m of css.matchAll(/image-set\(\s*(['"])([^'"\n]*)\1/gi)) found.push(m[2]);
  return found;
}

const SCRIPT_RULES = [
  ['outside', /\b(fetch|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|sendBeacon)\b/g],
  ['outside', /\bimport\s*\(/g], ['outside', /\bnew\s+Image\b/g], ['outside', /\.postMessage\s*\([^)]*['"]\*['"]\s*\)/g],
  ['data', /\b(document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB)\b/g],
  ['code', /\beval\s*\(/g], ['code', /\bnew\s+Function\b/g], ['code', /\bFunction\s*\(/g], ['code', /\b(setTimeout|setInterval)\s*\(\s*['"`]/g],
  ['code', /\batob\s*\(/g], ['code', /(?:\\x[0-9a-f]{2}){6,}/gi], ['code', /[A-Za-z0-9+/]{200,}={0,2}/g],
  ['moves', /\b(window\s*\.\s*|top\s*\.\s*|parent\s*\.\s*|self\s*\.\s*)?location\s*(\.\s*(href|pathname|search|hash)\s*)?=(?!=)/g],
  ['moves', /\blocation\s*\.\s*(assign|replace)\s*\(/g], ['moves', /(?:\bwindow\s*\.\s*|(?<![.\w$]))open\s*\(/g],
];

/** Every finding of one page as `kind:detail` keys, with repeats, in document order. */
function findings(html) {
  const out = [];
  const add = (kind, detail) => out.push(`${kind}:${detail}`);
  const background = docBackground(html);
  const scanScript = (code) => {
    const text = decoded(code.length > MAX_SCRIPT ? code.slice(0, MAX_SCRIPT) : code);
    for (const [kind, re] of SCRIPT_RULES) for (const m of text.matchAll(re)) add(kind, m[0].slice(0, 40).replace(/\s+/g, ' '));
  };
  const scanStyle = (css, el) => {
    for (const u of cssAddresses(css)) if (isOutside(u)) add('outside', `css ${plainUrl(u).slice(0, 80)}`);
    const decls = declarationsOf(css);
    for (const d of decls) if (hides(d)) add('hidden', `${d[0]}:${d[1].slice(0, 30)}`);
    // Generated text that shows an address the page does not link to: what the reader sees is not what a link would do.
    for (const d of decls) if (d[0] === 'content' && ADDRESSY.test(d[1])) add('hidden', `content ${d[1].slice(0, 40)}`);
    // Text in the colour of what is behind it: an element's own background, else the page's.
    const colour = decls.find((d) => d[0] === 'color');
    const own = decls.find((d) => d[0] === 'background-color' || d[0] === 'background');
    if (el && colour && textOf(el).trim() && sameColour(colour[1], own ? own[1] : (background ?? '')) ) add('hidden', `same colour ${colour[1].slice(0, 20)}`);
  };
  const visit = (n) => {
    if (typeof n.tagName === 'string') {
      const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]));
      if (n.tagName === 'script') scanScript(textOf(n));
      if (n.tagName === 'style') scanStyle(textOf(n), null);
      if (n.tagName === 'meta' && /^refresh$/i.test(attrs['http-equiv'] ?? '')) add('moves', 'meta refresh');
      if (/^_(top|parent)$/i.test(attrs.target ?? '')) add('moves', `target ${attrs.target.toLowerCase()}`);
      for (const a of n.attrs) {
        if (a.name.startsWith('on')) scanScript(a.value);
        else if (URL_ATTRS.has(a.name) && isOutside(a.value)) add('outside', `${a.name} ${plainUrl(a.value).slice(0, 80)}`);
        else if (a.name === 'srcset' || a.name === 'imagesrcset') for (const part of a.value.split(',')) if (isOutside(part.trim().split(/\s+/)[0] ?? '')) add('outside', `srcset ${plainUrl(part.trim().split(/\s+/)[0]).slice(0, 80)}`);
        if (a.name === 'style') scanStyle(a.value, n);
        if (a.name === 'hidden' && textOf(n).trim()) add('hidden', `hidden attribute`);
        ZERO_WIDTH.lastIndex = 0;
        if (ZERO_WIDTH.test(a.value)) add('hidden', `zero-width character in ${a.name}`);
      }
      if (n.tagName === 'a' && attrs.href) {
        const shown = textOf(n).trim().match(/^(?:https?:\/\/)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?:[/:?#]|$)/i);
        const host = (() => { try { return new URL(attrs.href, 'https://page.invalid/').hostname.toLowerCase(); } catch { return null; } })();
        if (shown && host && host !== 'page.invalid' && shown[1].toLowerCase().replace(/^www\./, '') !== host.replace(/^www\./, '')) add('hidden', `link shows ${shown[1].toLowerCase()} but goes to ${host}`);
      }
    } else if (n.nodeName === '#text') {
      for (const m of n.value.matchAll(ZERO_WIDTH)) add('hidden', `zero-width ${m[0].codePointAt(0).toString(16)}`);
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/** The items of `xs` that `ys` does not have as many of. */
function more(xs, ys) {
  const left = new Map();
  for (const y of ys) left.set(y, (left.get(y) ?? 0) + 1);
  return xs.filter((x) => { const c = left.get(x) ?? 0; if (c > 0) { left.set(x, c - 1); return false; } return true; });
}

/** The server's warnings for what `after` adds to `before`, in the order of WARNINGS, each once. */
export function reviewWarnings(before, after) {
  const added = more(findings(after), findings(before));
  const kinds = new Set(added.map((f) => f.slice(0, f.indexOf(':'))));
  return Object.keys(WARNINGS).filter((k) => kinds.has(k)).map((k) => WARNINGS[k]);
}

/** Things counted for the refusals: one key per element of a refused kind, per address that runs code, per `srcdoc`. */
function refusable(html) {
  const out = [];
  const visit = (n) => {
    if (typeof n.tagName === 'string') {
      const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]));
      if (REFUSED_ELEMENTS.includes(n.tagName)) out.push({ key: `element:<${n.tagName}>`, element: true });
      if (n.tagName === 'meta' && attrs['http-equiv'] !== undefined) out.push({ key: 'element:<meta http-equiv>', element: true });
      for (const a of n.attrs) {
        if (a.name === 'srcdoc') out.push({ key: 'srcdoc' });
        else if (isScriptUrl(a.value)) out.push({ key: `address:${a.name}` });
        else if (a.name === 'style' && /url\(\s*['"]?\s*(javascript|vbscript):/i.test(plainUrl(a.value))) out.push({ key: 'address:style' });
      }
      if (n.tagName === 'style' && /url\(\s*['"]?\s*(javascript|vbscript):/i.test(plainUrl(textOf(n)))) out.push({ key: 'address:style' });
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/**
 * The reason an edit may not be proposed (design 7.3), or null: it adds a script, frame, object, embed, base, meta http-equiv, form or link element
 * (unless `allowScript`: the request asked for a script in words), a `javascript:` or `vbscript:` address, or a `srcdoc`. Those last two are never allowed.
 */
export function refusal(before, after, { allowScript = false } = {}) {
  for (const f of more(refusable(after).map((r) => r.key), refusable(before).map((r) => r.key))) {
    if (f.startsWith('element:')) { if (!allowScript) return `the edit adds a ${f.slice(8)} element; a proposal may not add one unless the request asked for a script in words`; continue; }
    if (f === 'srcdoc') return 'the edit adds a srcdoc attribute; a page may not carry a page inside itself';
    return `the edit adds a ${f === 'address:style' ? 'javascript: address in a style' : 'javascript: or vbscript: address'}; an address may not run code`;
  }
  return null;
}
