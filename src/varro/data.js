// I6: the one function that marks text as data. Everything Varro reads from outside its own prompts (page parts, comments and, later,
// passages) goes into a prompt only through here, so that no text can close its wrapper or hide characters from the reader of a trace.

const ZERO_WIDTH = /[\u200B\u200C\u200D\u2060\uFEFF]/gu;
const BIDI = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/gu;
const TAGS = /[\u{E0000}-\u{E007F}]/gu;

/** The text without zero-width, bidirectional-control and Unicode Tag characters, and how many of each it held. */
export function cleanData(text) {
  const counts = { zeroWidth: 0, bidi: 0, tags: 0 };
  const strip = (re, key) => (s) => s.replace(re, () => { counts[key]++; return ''; });
  const out = [strip(ZERO_WIDTH, 'zeroWidth'), strip(BIDI, 'bidi'), strip(TAGS, 'tags')].reduce((s, f) => f(s), String(text ?? ''));
  return { text: out, counts };
}

// Every wrapper the prompts name, not only this text's own: a comment that closes <quote> or opens <request> forges another part of the prompt.
const WRAPPERS = ['title', 'outline', 'page', 'quote', 'comment', 'revisions', 'revision', 'request', 'result', 'context'];
const wrapperTag = (kind) => new RegExp(`<(\\s*/?\\s*)(${[...new Set([...WRAPPERS, kind])].join('|')})(?![a-z-])`, 'gi');

const attr = (v) => String(v).replace(/[&"<>\n\r]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;', '\n': ' ', '\r': ' ' })[c]);

/** `<kind a="b">text</kind>`, with a closing or an opening tag of that kind inside the text made harmless: a forged opening tag would let one request
 *  pass for another's, inside a job that holds several. Returns the wrapped text and the counts. */
export function asData(kind, attrs, text) {
  if (!/^[a-z][a-z-]*$/.test(kind)) throw new Error(`asData: ${kind} is not a tag name`);
  const { text: clean, counts } = cleanData(text);
  const safe = clean.replace(wrapperTag(kind), '&lt;$1$2');
  const a = Object.entries(attrs ?? {}).filter(([, v]) => v != null).map(([k, v]) => ` ${k}="${attr(v)}"`).join('');
  return { text: `<${kind}${a}>${safe}</${kind}>`, counts };
}

export const addCounts = (a, b) => ({ zeroWidth: a.zeroWidth + b.zeroWidth, bidi: a.bidi + b.bidi, tags: a.tags + b.tags });
export const noCounts = () => ({ zeroWidth: 0, bidi: 0, tags: 0 });
