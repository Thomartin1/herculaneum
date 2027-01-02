// The data check (plan tier 1): every value a chart plots must appear in the page's text or in the request that asked for the chart. Totals and shares
// are computed by the renderer, so the model never supplies them and they are not checked. A value the model could not have read is a missing value:
// Varro asks for the numbers rather than plotting a guess.
import { parse } from 'parse5';

const WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  // French, for pages written in it
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15, seize: 16, vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60, cent: 100,
};
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, millions: 1e6, b: 1e9, bn: 1e9, billion: 1e9, md: 1e9 };
const NBSP = /[\u00a0\u202f\u2009]/g;

/** The text of a page a person reads: no script, no style, and the values of figures already on it come with their tables. */
export function pageText(html) {
  const out = [];
  // A page may nest deeper than the call stack, so the walk keeps its own; a string on it is a block's closing space, written after everything in the block.
  const visit = (root) => {
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (typeof n === 'string') { out.push(n); continue; }
      if (n.nodeName === '#text') { out.push(n.value); continue; }
      if (n.tagName === 'style') continue;
      // A data block is text the page holds for its own charts; a program is not.
      if (n.tagName === 'script' && !/^application\/(ld\+)?json$/i.test(n.attrs?.find((a) => a.name === 'type')?.value ?? '')) continue;
      if (['p', 'li', 'td', 'th', 'tr', 'div', 'br', 'h1', 'h2', 'h3'].includes(n.tagName)) stack.push(' ');
      if (n.content) stack.push(n.content);
      const kids = n.childNodes ?? [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
  };
  try { visit(parse(String(html))); } catch { return ''; }
  return out.join(' ');
}

/** Every number a text states, each with its readings: as written, scaled by k/M/B, and as a percent. */
export function numbersIn(text) {
  const found = [];
  const s = String(text).replace(NBSP, ' ').replace(/−/g, '-');
  for (const m of s.matchAll(/-?(\d{1,3}(?:[ ,.]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)\s*(%|k\b|thousand|millions?|million|bn|billion|md\b|m\b|b\b)?/gi)) {
    const raw = m[1];
    const reads = new Set();
    const both = raw.includes(',') && raw.includes('.');
    if (both) { const dec = raw.lastIndexOf(',') > raw.lastIndexOf('.') ? ',' : '.'; const grp = dec === ',' ? '.' : ','; reads.add(parseFloat(raw.split(grp).join('').replace(dec, '.'))); }
    else if (/^\d{1,3}( \d{3})+([.,]\d+)?$/.test(raw)) reads.add(parseFloat(raw.replace(/ /g, '').replace(',', '.')));
    else if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) { reads.add(parseFloat(raw.replace(/[.,]/g, ''))); if (!/^\d{1,3}([.,]\d{3}){2,}$/.test(raw)) reads.add(parseFloat(raw.replace(',', '.'))); }
    else reads.add(parseFloat(raw.replace(',', '.')));
    const suffix = (m[2] ?? '').toLowerCase();
    for (const v of [...reads]) {
      if (SCALE[suffix]) reads.add(v * SCALE[suffix]);
      if (suffix === '%') reads.add(v / 100);
    }
    for (const v of reads) if (Number.isFinite(v)) found.push(v);
  }
  for (const w of s.toLowerCase().match(/[a-zé]+/g) ?? []) if (Object.hasOwn(WORDS, w)) found.push(WORDS[w]);
  return found;
}

const same = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** The plotted values of a spec: [{ label, series, what, value }]. */
export function plotted(spec) {
  const out = [];
  for (const s of spec.series ?? []) for (const p of s.points) {
    out.push({ series: s.name, label: p.label, what: 'y', value: p.y });
    if (p.x !== undefined) out.push({ series: s.name, label: p.label, what: 'x', value: p.x });
  }
  return out;
}

/** Returns the plotted values that neither the page nor the request states. */
export function missingValues(spec, { page, request }) {
  const known = [...numbersIn(pageText(page)), ...numbersIn(request ?? '')];
  return plotted(spec).filter((p) => !known.some((k) => same(k, p.value)));
}

/** The question Varro asks when values are missing: it names what is missing by label, never the number the model wrote. */
export function askForNumbers(missing) {
  const names = [...new Set(missing.map((m) => (m.what === 'x' ? `the x of ${m.label}` : `${m.label}${m.series && m.series !== m.label ? ` (${m.series})` : ''}`)))];
  const shown = names.slice(0, 6).join(', ');
  return `I can't find the numbers for ${shown}${names.length > 6 ? ` and ${names.length - 6} more` : ''} on the page or in your comment, and I won't invent them. Can you give me the values for the chart?`;
}
