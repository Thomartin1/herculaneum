// The Changes line of a proposal names the visuals it adds, in words the server writes from the figure, never the agent's. The <style> of a figure that
// passes the visual guard (scoped to the figure, allowed properties only) is left out of the page-styles reading, so a chart is not reported as a restyle of the page;
// a figure that fails the guard keeps its style in that reading.
import { figuresIn, guardFigureHtml } from './guard.js';
import { pauseControl, pauseRules } from './figure.js';
import { KIND_NAMES } from './names.js';

// Inside a page the engine has numbered every element with data-b, which the guard does not allow in a figure: it is judged without them.
function figures(html) {
  const out = [];
  for (const f of figuresIn(html)) {
    const text = html.slice(f.start, f.end);
    out.push({ ...f, text, kind: f.node.attrs.find((a) => a.name === 'data-herc-kind')?.value, animated: /<input[^>]*hv-pausebox/.test(text), genuine: !guardFigureHtml(text.replace(/ data-b="[^"]*"/g, ''), f.ref) });
  }
  return out;
}
const bare = (html, list) => { let out = html; for (const f of [...list].filter((x) => x.genuine).sort((a, b) => b.start - a.start)) out = out.slice(0, f.start) + f.text.replace(/<style[^>]*>[\s\S]*?<\/style>/, '') + out.slice(f.end); return out; };

// The warnings' reading keeps a figure's style, so a figure that hides its own text still warns hidden text. It leaves out only the three rules figure.js writes
// for the pause control (pauseRules), as whole top-level rules of the figure's own first style element (a selector list that merely ends in one is another rule),
// and only where the figure holds the server's exact pause control and no other element with a pause class (a static figure holds the rules and no control, and is
// left out too when nothing carries a pause class). The class test ignores case because a page without a doctype renders in quirks mode, where class selectors do.
const PAUSE_CLASS = /class="[^"]*\bhv-(?:pausebox|pause|on|off)\b/gi;
function topRules(css) {
  const out = []; let depth = 0, from = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && depth > 0 && --depth === 0) { out.push(css.slice(from, i + 1)); from = i + 1; }
  }
  out.push(css.slice(from));
  return out;
}
function unpaused(numbered, ref) {
  const text = numbered.replace(/ data-b="[^"]*"/g, '');
  const m = /^(<figure[^>]*>)<style>([\s\S]*?)<\/style>([\s\S]*)$/.exec(text);
  if (!m) return numbered;
  const body = m[3];
  const control = pauseControl(`hv-${ref}-`);
  const held = (body.match(PAUSE_CLASS) ?? []).length;
  if (!(held === 0 || (held === 4 && body.split(control).length === 2))) return numbered;
  const own = new Set(pauseRules(ref));
  const css = topRules(m[2]).filter((r) => !own.has(r.replace(/^\n/, ''))).join('');
  return `${m[1]}<style>${css}</style>${m[3]}`;
}
const scanned = (html, list) => { let out = html; for (const f of [...list].filter((x) => x.genuine).sort((a, b) => b.start - a.start)) out = out.slice(0, f.start) + unpaused(f.text, f.ref) + out.slice(f.end); return out; };

/** { added: ['a bar chart', 'an animated flow diagram'], before, after, scanBefore, scanAfter } where before and after are the pages without their genuine figures' style, and scanBefore and scanAfter keep the style but for the server's three pause-control rules. */
export function visualChanges(before, after) {
  if (!before.includes('data-herc-visual') && !after.includes('data-herc-visual')) return { added: [], before, after, scanBefore: before, scanAfter: after };
  const was = figures(before), now = figures(after);
  const had = new Map(); for (const f of was) had.set(f.text, (had.get(f.text) ?? 0) + 1);
  const added = [];
  for (const f of now) {
    if ((had.get(f.text) ?? 0) > 0) { had.set(f.text, had.get(f.text) - 1); continue; }
    const name = (Object.hasOwn(KIND_NAMES, f.kind) ? KIND_NAMES[f.kind] : 'visual').toLowerCase();
    added.push(`${f.animated ? 'an animated' : /^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`.replace('an animated an ', 'an animated '));
  }
  return { added, before: bare(before, was), after: bare(after, now), scanBefore: scanned(before, was), scanAfter: scanned(after, now) };
}
