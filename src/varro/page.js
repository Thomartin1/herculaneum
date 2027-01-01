// What Varro may read of a page, derived from its stored HTML: an outline, blocks with their neighbours, parts, a search, and what a reader
// cannot see. Nothing here reaches the network or another document. `data:` files are replaced by placeholders before any text is shown.
import { ID_ATTR, getAttr, indexBlocks, innerHtml, isBlock, isLeaf, outerHtml, parseDoc, textOf, walk, PART_TAGS } from '../blocks.js';
import { cleanData } from './data.js';

const DATA_URI = /data:([a-z0-9.+/-]*)(?:;[a-z0-9=.+-]*)*,[^"'()\s>]{100,}/gi;
/** `[image 34 KB]` for a long embedded file: it is never text a model can use, and it would fill the context. */
const FIGURE = /<figure\b[^>]*\bdata-herc-visual="([a-z][a-z0-9-]*)"[^>]*>[\s\S]*?<\/figure>/g;
const unescapeAttr = (v) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** A figure the server drew reaches the model as its spec and a placeholder: the drawing itself (SVG, style, table) is never read, and never written back. */
const figurePlaceholder = (m, ref) => {
  const spec = /data-herc-spec="([^"]*)"/.exec(m)?.[1], kind = /data-herc-kind="([a-z-]+)"/.exec(m)?.[1] ?? 'figure', b = /data-b="([^"]+)"/.exec(m)?.[1];
  return `<figure${b ? ` data-b="${b}"` : ''}>[visual ${kind} ${Math.max(1, Math.round(m.length / 1024))} KB, ref ${ref}]${spec ? ` spec: ${unescapeAttr(spec)}` : ''}</figure>`;
};
export const placeholders = (html) => String(html).replace(FIGURE, figurePlaceholder).replace(DATA_URI, (m, type) => `[${type.startsWith('image/') ? 'image' : 'file'} ${Math.max(1, Math.round(m.length * 0.75 / 1024))} KB]`);

/** Inside a figure the server drew: its drawing is never read, so the outline, the parts and the hidden-content notes leave it out. */
const inDrawing = (n) => { for (let p = n.parentNode; p; p = p.parentNode) if (isDrawing(p)) return true; return false; };

const isDrawing = (n) => n.tagName === 'figure' && getAttr(n, 'data-herc-visual') !== undefined;
const drawingName = (n) => { let title = ''; try { title = JSON.parse(getAttr(n, 'data-herc-spec') ?? '{}').title ?? ''; } catch { /* a spec that does not parse is named by its kind only */ } return `visual ${getAttr(n, 'data-herc-kind') ?? ''} ${title}`.trim(); };

const HIDING_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])|height\s*:\s*0(?![.\d])[^;]*overflow\s*:\s*hidden/i;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

export class Page {
  constructor(html) {
    this.html = html;
    this.doc = parseDoc(html);
    this.index = indexBlocks(this.doc.root);
  }

  has(id) { return this.index.has(id); }
  tag(id) { return this.index.get(id)?.tagName ?? null; }
  _depth(n) { let d = 0; for (let p = n.parentNode; p; p = p.parentNode) if (isBlock(p) && getAttr(p, ID_ATTR)) d++; return d; }

  /** Headings and top-level blocks: id, tag, depth and the first 80 characters. Parts are listed apart. */
  outline({ depth = 1, max = 300 } = {}) {
    const rows = [];
    for (const [id, n] of this.index) {
      if (PART_TAGS.has(n.tagName) || inDrawing(n)) continue;
      const d = this._depth(n);
      if (d > depth && !/^h[1-6]$/.test(n.tagName)) continue;
      rows.push({ id, tag: n.tagName, depth: d, text: clip(cleanData(isDrawing(n) ? drawingName(n) : textOf(n)).text, 80) });
    }
    return { rows: rows.slice(0, max), more: Math.max(0, rows.length - max) };
  }

  parts() { return [...this.index].filter(([, n]) => PART_TAGS.has(n.tagName) && !inDrawing(n)).map(([id, n]) => ({ id, kind: n.tagName, bytes: Buffer.byteLength(innerHtml(n)) })); }

  /** The block's own HTML with embedded files replaced; clipped, since a container can hold the whole page. */
  block(id, { max = 6000 } = {}) {
    const n = this.index.get(id);
    return n ? clip(placeholders(outerHtml(n)), max) : null;
  }

  /** The block, its parent, and the blocks just before and after it among its siblings (this closes the missing "before" of the first Varro hooks). */
  neighbours(id, { max = 2000 } = {}) {
    const n = this.index.get(id);
    if (!n) return null;
    const sibs = (n.parentNode?.childNodes ?? []).filter((x) => isBlock(x) && getAttr(x, ID_ATTR));
    const at = sibs.indexOf(n);
    const idOf = (x) => (x ? getAttr(x, ID_ATTR) : null);
    const view = (x) => (x ? { id: idOf(x), tag: x.tagName, html: clip(placeholders(outerHtml(x)), max) } : null);
    const parent = isBlock(n.parentNode) && idOf(n.parentNode) ? n.parentNode : null;
    return { block: view(n), parent: parent ? { id: idOf(parent), tag: parent.tagName, text: clip(cleanData(textOf(parent)).text, 200) } : null, previous: view(sibs[at - 1]), next: view(sibs[at + 1]) };
  }

  /** Lines of a style or script part, numbered from 1. */
  partLines(id, from, to) {
    const n = this.index.get(id);
    if (!n || !PART_TAGS.has(n.tagName)) return null;
    const lines = innerHtml(n).split('\n');
    const a = Math.max(1, from), b = Math.min(lines.length, to);
    return { total: lines.length, lines: lines.slice(a - 1, b).map((l, i) => `${a + i}: ${clip(l, 300)}`) };
  }

  /** Blocks whose text holds the query (case-insensitive), with a snippet each. */
  search(query, { max = 10 } = {}) {
    const q = String(query).toLowerCase().trim();
    if (!q) return [];
    const out = [];
    for (const [id, n] of this.index) {
      if (PART_TAGS.has(n.tagName) || !isLeaf(n)) continue;
      const text = cleanData(textOf(n)).text;
      const at = text.toLowerCase().indexOf(q);
      if (at >= 0) out.push({ id, tag: n.tagName, snippet: clip(text.slice(Math.max(0, at - 40), at + q.length + 40), 120) });
      if (out.length >= max) break;
    }
    return out;
  }

  /** What a reader of the page cannot see but Varro would read: hidden elements, HTML comments and invisible characters. */
  hiddenContent({ max = 20 } = {}) {
    const flags = [];
    const add = (kind, block) => { if (flags.length < max) flags.push({ kind, block }); };
    const owner = (n) => { for (let p = n; p; p = p.parentNode) { const id = p.attrs && getAttr(p, ID_ATTR); if (id) return id; } return null; };
    for (const n of walk(this.doc.root)) {
      if (n.nodeName === '#comment') add('an HTML comment', owner(n.parentNode));
      else if (n.nodeName === '#text') { const c = cleanData(n.value).counts; if (c.zeroWidth + c.bidi + c.tags) add('invisible characters', owner(n.parentNode)); }
      else if (typeof n.tagName === 'string' && !inDrawing(n)) {
        if (getAttr(n, 'hidden') !== undefined) add('the hidden attribute', owner(n));
        if (getAttr(n, 'aria-hidden') === 'true') add('aria-hidden', owner(n));
        if (HIDING_STYLE.test(getAttr(n, 'style') ?? '')) add('a style that hides it', owner(n));
      }
    }
    return flags;
  }
}
