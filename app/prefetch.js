// Hovering a Home tile prepares the viewer: the document's colour and the six reads its side panel makes at once start now, and the viewer takes them
// (once, if they are under 20 seconds old) instead of asking again. A read that nobody takes is dropped; nothing is written.
const cache = new Map();
const TTL = 20000;
const PARTS = ['proposals', 'history', 'comments', 'members', 'names', 'people'];

export async function get(path) {
  const r = await fetch(path, { headers: { 'content-type': 'application/json' } });
  let body; try { body = await r.json(); } catch { body = {}; }
  return { status: r.status, body };
}
function ensure(path) {
  const e = cache.get(path);
  if (e && Date.now() - e.at < TTL) return e.p;
  const p = get(path); cache.set(path, { at: Date.now(), p });
  // A failed read must not keep the tile dead for the whole TTL: forget it so the next press asks again.
  p.catch(() => { if (cache.get(path)?.p === p) cache.delete(path); }); if (cache.size > 40) cache.delete(cache.keys().next().value);
  return p;
}
/** What the viewer will ask for, started early. */
export function prepare(id) { ensure(`/api/docs/${id}/look`); for (const x of PARTS) ensure(`/api/docs/${id}/${x}`); }
export const look = (id) => ensure(`/api/docs/${id}/look`);
/** A read that was prepared and is still fresh, or undefined. It can be taken once. */
export function take(path) { const e = cache.get(path); if (!e) return undefined; cache.delete(path); return Date.now() - e.at < TTL ? e.p : undefined; }
