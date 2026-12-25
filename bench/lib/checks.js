// What a step may assert. Every key below is one check, reported as "<scenario>#<step>.<key>".
//   status, ok, reason          the step's own HTTP answer
//   body_has / body_lacks       text in the answer (pages, share links)
//   header_has                  text in the answer's Content-Security-Policy header
//   text_has / text_lacks       the document's visible text (what search sees)
//   html_has / html_lacks       the document's source
//   blocks: [{at, exists, count, text_has, text_lacks, html_has, html_lacks, attr:{name: value|null}}]
//   order: [[a, b], …]          block a comes before block b
//   thread: {ref, state, status, replies, last_by, last_has, last_lacks}     state = ok | edited | moved | orphaned | document (or a list of acceptable ones)
//   proposal: {ref, status, ops, fresh, kind, version, by, overlaps, reason_has}                   ref = a saved name, {"thread": name} or "last"
//   open_proposals: n
//   revs: n                     revisions added by this step
//   verify: true                the history replays and the audit chain holds
//   scripts_ok: true            every inline script still compiles, every JSON island still parses, braces balance in styles
//   notified: {who, kind}       that person has such a notification for this document
//   found: bool                 (search) this document is in the results
//   agent: {replied, proposed, asks}   what the agent did in the step's thread: this is the rubric for a real model
import vm from 'node:vm';
import { parseDoc, walk, getAttr, textOf, outerHtml } from '../../src/blocks.js';
import { documentText } from '../../src/search.js';
import { findAll, locate, blocksOf } from './locate.js';

const list = (v) => (Array.isArray(v) ? v : [v]);
const short = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > 160 ? `${s.slice(0, 160)}…` : s; };

export function scriptProblems(html) {
  const bad = [];
  for (const n of walk(parseDoc(html).root)) {
    if (n.tagName === 'script') {
      const type = (getAttr(n, 'type') ?? '').toLowerCase(); const src = n.childNodes.map((c) => c.value ?? '').join('');
      if (getAttr(n, 'src') || !src.trim()) continue;
      try {
        if (type.includes('json')) JSON.parse(src);
        else if (type === '' || type.includes('javascript')) new vm.Script(src);
      } catch (e) { bad.push(`script: ${e.message}`); }
    } else if (n.tagName === 'style') {
      const css = n.childNodes.map((c) => c.value ?? '').join('').replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|'[^']*'/g, '');
      if ((css.match(/{/g) ?? []).length !== (css.match(/}/g) ?? []).length) bad.push('style: unbalanced braces');
    }
  }
  return bad;
}

export async function evaluate(expect, c) {
  const out = [];
  const add = (key, pass, got) => out.push({ key, pass: !!pass, ...(pass ? {} : { got: short(got) }) });
  const guard = async (key, fn) => { try { await fn(); } catch (e) { add(key, false, `${e.constructor.name}: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ""}`); } };
  for (const [key, want] of Object.entries(expect)) {
    await guard(key, async () => {
      const r = c.res ?? {};
      switch (key) {
        case 'status': add(key, r.status === want, r.status); break;
        case 'ok': add(key, (r.body?.ok ?? (r.status >= 200 && r.status < 300)) === want, r.body); break;
        case 'reason': add(key, r.body?.reason === want, r.body); break;
        case 'body_has': for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)).includes(w), `missing "${w}"`); break;
        case 'header_has': for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, (r.csp ?? '').includes(w), `missing "${w}"`); break;
        case 'body_lacks': for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, !(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)).includes(w), `has "${w}"`); break;
        case 'text_has': { const t = documentText(await c.html()); for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, t.includes(w), `missing "${w}"`); break; }
        case 'text_lacks': { const t = documentText(await c.html()); for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, !t.includes(w), `still has "${w}"`); break; }
        case 'html_has': { const h = await c.html(); for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, h.includes(w), `missing "${w}"`); break; }
        case 'html_lacks': { const h = await c.html(); for (const [i, w] of list(want).entries()) add(`${key}[${i}]`, !h.includes(w), `still has "${w}"`); break; }
        case 'blocks': {
          const h = await c.html(); const all = blocksOf(h);
          for (const [i, b] of want.entries()) {
            await guard(`${key}[${i}]`, () => {
              const ids = findAll(h, b.at, { nested: true }); const k = `${key}[${i}]`;
              if (b.exists !== undefined) add(`${k}.exists`, (ids.length > 0) === b.exists, `${ids.length} match "${b.at}"`);
              if (b.count !== undefined) add(`${k}.count`, ids.length === b.count, `${ids.length} match "${b.at}"`);
              if (b.exists === false || b.count !== undefined) return;
              const want = locate(h, b.at); const blk = all.find((x) => x.id === want); const src = outerHtml(blk.node);
              for (const [j, w] of list(b.text_has ?? []).entries()) add(`${k}.text_has[${j}]`, blk.text.includes(w), blk.text);
              for (const [j, w] of list(b.text_lacks ?? []).entries()) add(`${k}.text_lacks[${j}]`, !blk.text.includes(w), blk.text);
              for (const [j, w] of list(b.html_has ?? []).entries()) add(`${k}.html_has[${j}]`, src.includes(w), src);
              for (const [j, w] of list(b.html_lacks ?? []).entries()) add(`${k}.html_lacks[${j}]`, !src.includes(w), src);
              for (const [a, v] of Object.entries(b.attr ?? {})) add(`${k}.attr.${a}`, (getAttr(blk.node, a) ?? null) === v, getAttr(blk.node, a) ?? null);
            });
          }
          break;
        }
        case 'order': {
          const h = await c.html(); const ids = blocksOf(h).map((b) => b.id);
          for (const [i, [a, b]] of want.entries()) await guard(`${key}[${i}]`, () => add(`${key}[${i}]`, ids.indexOf(locate(h, a)) < ids.indexOf(locate(h, b)), `"${a}" is not before "${b}"`));
          break;
        }
        case 'thread': for (const [i, w] of list(want).entries()) {
          const k = list(want).length > 1 ? `${key}[${i}]` : key;
          await guard(k, async () => {
            const t = await c.thread(w.ref); const last = [t, ...t.replies].filter((x) => x.body !== null).at(-1);
            if (w.state !== undefined) add(`${k}.state`, list(w.state).includes(t.anchorState.state), t.anchorState);
            if (w.status !== undefined) add(`${k}.status`, t.status === w.status, t.status);
            if (w.replies !== undefined) add(`${k}.replies`, t.replies.length === w.replies, t.replies.length);
            if (w.last_by !== undefined) add(`${k}.last_by`, c.nameOf(last.author) === w.last_by, c.nameOf(last.author));
            for (const [j, x] of list(w.last_has ?? []).entries()) add(`${k}.last_has[${j}]`, last.body.toLowerCase().includes(x.toLowerCase()), last.body);
            for (const [j, x] of list(w.last_lacks ?? []).entries()) add(`${k}.last_lacks[${j}]`, !last.body.toLowerCase().includes(x.toLowerCase()), last.body);
          });
        } break;
        case 'proposal': for (const [i, w] of list(want).entries()) {
          const k = list(want).length > 1 ? `${key}[${i}]` : key;
          await guard(k, async () => {
            const p = await c.proposal(w.ref);
            if (w.status !== undefined) add(`${k}.status`, p.status === w.status, p.status);
            if (w.ops !== undefined) add(`${k}.ops`, p.ops.length === w.ops, p.ops.length);
            if (w.fresh !== undefined) add(`${k}.fresh`, p.fresh === w.fresh, { fresh: p.fresh, refreshError: p.refreshError });
            if (w.kind !== undefined) add(`${k}.kind`, (p.kind ?? null) === w.kind, p.kind);
            if (w.version !== undefined) add(`${k}.version`, p.version === w.version, p.version);
            if (w.by !== undefined) add(`${k}.by`, c.nameOf(p.author) === w.by, c.nameOf(p.author));
            if (w.overlaps !== undefined) add(`${k}.overlaps`, (p.overlaps ?? []).length === w.overlaps, p.overlaps);
            for (const x of list(w.reason_has ?? [])) add(`${k}.reason_has`, String(p.reason ?? '').includes(x), p.reason);
          });
        } break;
        case 'open_proposals': { const n = (await c.openProposals()).length; add(key, n === want, n); break; }
        case 'revs': { const n = (await c.rev()) - c.revBefore; add(key, n === want, n); break; }
        case 'verify': { const v = await c.verify(); add(key, v.ok === want, v); break; }
        case 'scripts_ok': { const bad = scriptProblems(await c.html()); add(key, (bad.length === 0) === want, bad); break; }
        case 'notified': for (const [i, w] of list(want).entries()) { const n = await c.notifications(w.who); add(list(want).length > 1 ? `${key}[${i}]` : key, n.some((x) => x.kind === w.kind), n.map((x) => x.kind)); } break;
        case 'found': add(key, Array.isArray(r.body) && r.body.some((d) => d.id === c.docId) === want, r.body); break;
        case 'agent': {
          const a = await c.agentDid();
          if (want.replied !== undefined) add(`${key}.replied`, a.replied === want.replied, a);
          if (want.proposed !== undefined) add(`${key}.proposed`, a.proposed === want.proposed, a);
          if (want.asks !== undefined) add(`${key}.asks`, a.asks === want.asks, a);
          break;
        }
        default: add(key, false, 'unknown check');
      }
    });
  }
  return out;
}
