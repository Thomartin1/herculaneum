// Full-text search over the documents a person may read. Accents and case are ignored, every word must match,
// the last word may be unfinished, and titles count more than text. Text inside <script>/<style> is not searched.
// The searchable text is stored beside each document. The server rebuilds it in the background after a change, and a
// search catches up on whatever is left.
import { parseDoc, walk } from './blocks.js';

const SKIP = new Set(['script', 'style', 'template', 'title', 'noscript']);
/** One output character per input character, so a position in the folded text is a position in the original. */
const fold = (s) => Array.from({ length: s.length }, (_, i) => s[i].normalize('NFD')[0].toLowerCase()[0]).join('');

export function documentText(html) {
  const parts = [];
  for (const n of walk(parseDoc(html).root)) {
    if (n.nodeName !== '#text') continue;
    let skip = false;
    for (let p = n.parentNode; p; p = p.parentNode) if (SKIP.has(p.tagName)) { skip = true; break; }
    if (!skip) parts.push(n.value);
  }
  return parts.join(' ').normalize('NFC').replace(/\s+/g, ' ').trim();
}

function index(store, id) {
  const d = store.loadDoc(id);
  const text = documentText(d.html);
  store.putText(id, { rev: d.rev, title: fold(d.title.normalize('NFC')), text, folded: fold(text) });
}

/** Index one document whose text is out of date. False when there is none left. */
export function indexOne(store) {
  const [id] = store.staleText(null, 1);
  if (id) index(store, id);
  return !!id;
}

/** docs: summaries of what the person may read. Best first, with a snippet; an empty query returns everything as given. */
export function searchDocs(store, docs, query) {
  const words = fold(String(query ?? '').normalize('NFC').slice(0, 200)).split(/\s+/).filter(Boolean);
  if (!words.length) return docs;
  const ids = docs.map((d) => d.id);
  for (const id of store.staleText(ids)) index(store, id);
  const collections = Object.fromEntries(docs.filter((d) => d.collection).map((d) => [d.id, fold(d.collection.normalize('NFC'))]));
  const byId = new Map(docs.map((d) => [d.id, d]));
  return store.matchText(ids, words, collections).map(({ id, title, text, at }) => {
    const doc = byId.get(id);
    let snippet;
    if (at) {
      // `at` counts characters as SQLite does (code points), starting at 1.
      const chars = Array.from(text); const i = at - 1;
      const sp = chars.indexOf(' ', Math.max(0, i - 60)); const from = i < 60 ? 0 : sp < 0 || sp >= i ? i - 60 : sp + 1; const to = Math.min(chars.length, from + 180);
      snippet = `${from ? '…' : ''}${chars.slice(from, to).join('')}${to < chars.length ? '…' : ''}`;
    }
    const head = `${title} ${collections[id] ?? ''}`;
    return { doc: snippet ? { ...doc, snippet } : doc, score: words.filter((w) => head.includes(w)).length };
  }).sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt).map((h) => h.doc);
}
