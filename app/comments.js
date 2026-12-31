// Tagged people (and agents) are found in the raw text; the pieces come back apart, so each is escaped on its own by whoever draws it.
const WORD = /[\p{L}\p{N}_@]/u;

/** A comment's body as [{ text, at }] where `at` marks a tag of someone who was tagged by this comment (people and mentions come from the server). */
export function tagged(c, D) {
  const ids = c.people || [], ag = (c.mentions || []).map((m) => m.toLowerCase()), labels = [];
  (D.pp || []).forEach((p) => { if (p.agent) { if (!p.builtin && ag.includes(p.id.toLowerCase())) labels.push(p.id); } else if (ids.includes(p.id)) labels.push(p.name, p.name.split(/\s+/)[0]); });
  ids.forEach((id) => { const n = D.nm && D.nm[id]; if (n) labels.push(n, n.split(/\s+/)[0]); });
  if (c.varro) labels.push('varro'); // only a comment the server marked as a call for Varro draws the tag
  labels.sort((a, b) => b.length - a.length);
  const t = String(c.body || ''), low = t.toLowerCase(), out = []; let from = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '@' || (i && !/[\s(]/.test(t[i - 1]))) continue;
    const l = labels.find((x) => x && low.startsWith(x.toLowerCase(), i + 1) && !WORD.test(t[i + 1 + x.length] || ''));
    if (!l) continue;
    if (i > from) out.push({ text: t.slice(from, i), at: false });
    out.push({ text: t.slice(i, i + 1 + l.length), at: true }); from = i + 1 + l.length; i = from - 1;
  }
  if (from < t.length) out.push({ text: t.slice(from), at: false });
  return out;
}
