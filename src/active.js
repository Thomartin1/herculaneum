// What a proposal may not get approved by its own requester: a change to anything that runs or leaves the page.
import { parse, serializeOuter } from 'parse5';

const ACTIVE_TAGS = new Set(['script', 'style']);
// Attributes that run code or point the page somewhere else; every on* handler counts too.
const ACTIVE_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'srcdoc']);

/** Every script/style element and every sensitive attribute of a document, one string each, in document order. */
export function activeParts(html) {
  const out = [];
  const visit = (n) => {
    if (typeof n.tagName === 'string') {
      if (ACTIVE_TAGS.has(n.tagName)) out.push(serializeOuter(n));
      for (const a of n.attrs) if (ACTIVE_ATTRS.has(a.name) || a.name.startsWith('on')) out.push(`${n.tagName}@${a.name}=${a.value}`);
    }
    for (const c of n.childNodes ?? []) visit(c);
    if (n.content) visit(n.content);
  };
  visit(parse(html));
  return out;
}

/** True when the two versions of a document differ in any script, style or sensitive attribute (added, removed, edited or reordered). */
export function touchesActive(before, after) {
  const a = activeParts(before), b = activeParts(after);
  return a.length !== b.length || a.some((x, i) => x !== b[i]);
}
