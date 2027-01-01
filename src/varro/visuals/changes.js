// The Changes line of a proposal names the visuals it adds, in words the server writes from the figure, never the agent's. The <style> of a figure that
// passes the visual guard (scoped to the figure, allowed properties only) is left out of the page-styles reading, so a chart is not reported as a restyle of the page;
// a figure that fails the guard keeps its style in that reading.
import { figuresIn, guardFigureHtml } from './guard.js';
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

/** { added: ['a bar chart', 'an animated flow diagram'], before, after } where before and after are the pages without their genuine figures' style. */
export function visualChanges(before, after) {
  if (!before.includes('data-herc-visual') && !after.includes('data-herc-visual')) return { added: [], before, after };
  const was = figures(before), now = figures(after);
  const had = new Map(); for (const f of was) had.set(f.text, (had.get(f.text) ?? 0) + 1);
  const added = [];
  for (const f of now) {
    if ((had.get(f.text) ?? 0) > 0) { had.set(f.text, had.get(f.text) - 1); continue; }
    const name = (Object.hasOwn(KIND_NAMES, f.kind) ? KIND_NAMES[f.kind] : 'visual').toLowerCase() ?? 'visual';
    added.push(`${f.animated ? 'an animated' : /^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`.replace('an animated an ', 'an animated '));
  }
  return { added, before: bare(before, was), after: bare(after, now) };
}
