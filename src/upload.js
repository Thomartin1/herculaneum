// What the "Upload a page" route learns about a file before it becomes a document: whether it is an HTML file, its title,
// and which resources it loads from outside. The viewer seals documents (FRAME_CSP in ui.js), so none of those resources run there.
import { parse } from 'parse5';

const HTML_NAME = /\.html?$/i;
const MAX_TITLE = 200;
const MAX_LISTED = 25;

export const isHtmlName = (name) => HTML_NAME.test(String(name ?? ''));

/** A file that claims to be HTML but holds binary data (a renamed image or archive): a NUL byte never occurs in a page. */
export const looksBinary = (text) => text.includes('\u0000');

const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
const text = (node) => (node.childNodes ?? []).map((c) => (c.nodeName === '#text' ? c.value : '')).join('');

/** Not an outside resource: a fragment points inside the page, and a javascript: URL fetches nothing. A data or blob URL is inside only where
 *  the seal lets one load (`media`: images, audio, video and fonts); a script, stylesheet or frame from one does not run. */
const inside = (u, media) => !u || /^(#|about:blank|javascript:)/i.test(u) || (media && /^(data:|blob:)/i.test(u));
// Anything else cannot load either: an absolute URL is outside, and a relative one has nothing beside the page to load from.
const outside = (u, media) => !inside(u.trim(), media);

// Every pattern here must stay linear in the page's size: a page is untrusted text of up to 5 MB, and the server is one process.
// A lazy `(.*?)\1` retries to the end of the text from each unclosed `url(`, and two `\s*` around an empty middle split a run of spaces
// in every way: both are quadratic. Each pattern splits its whitespace in one way only.
const cssUrls = (css) => {
  const found = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"\s*|'([^']*)'\s*|([^\s"'()]+)\s*)?\)/gi)) found.push(['image', m[1] ?? m[2] ?? m[3] ?? '']);
  for (const m of css.matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"\n]*)\1/gi)) found.push(['style', m[2]]);
  return found;
};

/** Absolute addresses an inline module script or an import map loads code from. */
const moduleUrls = (type, code) => {
  const found = [];
  if (type === 'importmap') {
    let map; try { map = JSON.parse(code); } catch { return found; }
    const take = (o) => { if (o && typeof o === 'object') for (const v of Object.values(o)) if (typeof v === 'string') found.push(v); };
    take(map.imports);
    if (map.scopes && typeof map.scopes === 'object') for (const o of Object.values(map.scopes)) take(o);
  } else if (type === 'module') {
    for (const m of code.matchAll(/\bfrom\s*(['"])([^'"\n]*)\1/g)) found.push(m[2]);
    for (const m of code.matchAll(/\bimport\s*(?:\(\s*)?(['"])([^'"\n]*)\1/g)) found.push(m[2]);
  }
  return found.filter((u) => /^(https?:)?\/\//i.test(u));
};

/** The text of the first element called `name` (a page's title element, or failing that its first h1), on one line, or null. */
function firstText(root, name) {
  let found = null;
  (function walk(n) {
    if (found !== null) return;
    if (n.nodeName === name && n.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const t = [];
      (function gather(x) { for (const c of x.childNodes ?? []) { if (c.nodeName === '#text') t.push(c.value); else gather(c); } })(n);
      found = t.join('').replace(/\s+/g, ' ').trim();
      return;
    }
    for (const c of n.childNodes ?? []) walk(c);
    if (n.content) walk(n.content);
  })(root);
  return found || null;
}

/** { title, external: { script: [url], style: [url], image: [url], other: [url] }, more } for one page; `more` counts what the lists cut. */
export function inspect(html, filename) {
  const root = parse(html);
  const seen = new Set();
  const external = { script: [], style: [], image: [], other: [] };
  let more = 0;
  const add = (kind, url, media = kind === 'image') => {
    const u = String(url ?? '').trim();
    if (!outside(u, media) || seen.has(`${kind} ${u}`)) return;
    seen.add(`${kind} ${u}`);
    if (external[kind].length < MAX_LISTED) external[kind].push(u); else more++;
  };
  (function walk(n) {
    const tag = n.tagName;
    if (tag) {
      if (tag === 'script') {
        add('script', attr(n, 'src'));
        const type = (attr(n, 'type') ?? '').trim().toLowerCase();
        for (const u of moduleUrls(type, text(n))) add('script', u);
      }
      else if (tag === 'link') {
        const rel = (attr(n, 'rel') ?? '').toLowerCase().split(/\s+/);
        if (rel.includes('stylesheet') || (rel.includes('preload') && attr(n, 'as') === 'style')) add('style', attr(n, 'href'));
        else if (rel.includes('modulepreload') || (rel.includes('preload') && attr(n, 'as') === 'script')) add('script', attr(n, 'href'));
        else if (rel.some((r) => r.includes('icon'))) add('image', attr(n, 'href'));
      } else if (tag === 'img' || tag === 'source' || tag === 'video' || tag === 'audio' || tag === 'input' || tag === 'image') {
        const kind = tag === 'img' || tag === 'image' || tag === 'input' || attr(n, 'type')?.startsWith('image/') ? 'image' : 'other';
        add(kind, attr(n, 'src') ?? attr(n, 'href') ?? attr(n, 'xlink:href'), true);
        add('image', attr(n, 'poster'));
        for (const part of (attr(n, 'srcset') ?? '').split(',')) add('image', part.trim().split(/\s+/)[0]);
      } else if (tag === 'iframe' || tag === 'embed' || tag === 'object') add('other', attr(n, 'src') ?? attr(n, 'data'));
      else if (tag === 'style') for (const [k, u] of cssUrls(text(n))) add(k, u);
      const style = attr(n, 'style');
      if (style) for (const [k, u] of cssUrls(style)) add(k, u);
    }
    for (const c of n.childNodes ?? []) walk(c);
    if (n.content) walk(n.content);
  })(root);
  const base = String(filename ?? '').replace(HTML_NAME, '').trim();
  return { title: (firstText(root, 'title') ?? firstText(root, 'h1') ?? (base || 'Untitled')).slice(0, MAX_TITLE), external, more };
}
