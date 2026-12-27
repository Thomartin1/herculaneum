// The document page: the sealed frame, and the side panel (proposals, comments, history, people).
// The frame is never touched by React except through its ref: its address is set by hand, as before, so React and the frame stay apart.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { m, useReducedMotion } from 'motion/react';
import { Account } from './shell.jsx';
import { acceptBackground } from './colour.js';
import { NOTICE } from '../src/shared.js';
import { tagged } from './comments.js';

const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
const SAY = { viewer: 'view it', commenter: 'comment on it', editor: 'edit it' };
const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase();
const clip = (t, n) => { t = String(t == null ? '' : t); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const stateOf = (t) => (t.status === 'resolved' ? 'resolved' : t.addressed ? 'addressed' : 'open');
const itemKey = (p, v) => `${p.id}:${v.threadId || `#${v.index}`}`;
const codeKey = (p, v) => `${itemKey(p, v)}@${p.version}`;
const tabs = ['proposals', 'comments', 'history', 'people'];

async function api(p, m, b) {
  const r = await fetch(p, { method: m || 'GET', headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  if (r.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return new Promise(() => {}); }
  let j; try { j = await r.json(); } catch { j = {}; }
  return { status: r.status, body: j };
}

// A long block is shown around what differs, never from its start: the change can sit far into a script.
function around(before, after) {
  before = String(before == null ? '' : before); after = String(after == null ? '' : after);
  let i = 0; while (i < before.length && i < after.length && before[i] === after[i]) i++;
  let j = 0; while (j < before.length - i && j < after.length - i && before[before.length - 1 - j] === after[after.length - 1 - j]) j++;
  const from = Math.max(0, i - 120), cut = (t) => (from ? '…' : '') + t.slice(from, t.length - j + 120) + (j > 120 ? '…' : '');
  return [cut(before), cut(after)];
}

function CodeLines({ r }) {
  if (!r.ok) return <div className="bad">{r.message || r.code || 'This item no longer applies.'}</div>;
  const n = (x) => (Array.isArray(x) ? x.length : Number(x) || 0), sh = (t) => (t == null ? '' : String(t));
  return r.changes.map((c, i) => {
    if (c.op === 'rewrite') return <div key={i}>{`Whole page: ${n(c.changed)} changed, ${n(c.added)} added, ${n(c.removed)} removed`}</div>;
    if (['replace', 'patch', 'split', 'merge'].includes(c.op)) { const d = around(c.before, c.after); return <div key={i}><code>{c.block}</code>{' '}<del>{sh(d[0])}</del>{' '}<ins>{sh(d[1])}</ins></div>; }
    if (c.op === 'delete') return <div key={i}><code>{c.block}</code>{' '}<del>{sh(c.before)}</del></div>;
    if (c.op === 'insert') return <div key={i}><code>insert</code>{' '}<ins>{sh(c.after_html)}</ins></div>;
    if (c.op === 'attr') return <div key={i}><code>{c.block}</code>{' '}<del>{sh(JSON.stringify(c.before))}</del>{' '}<ins>{sh(JSON.stringify(c.after))}</ins></div>;
    return <div key={i}><code>{`${c.op} ${c.block || ''}`}</code></div>;
  });
}

function CollectionCard({ D, DOC, api, refresh, refuse, busy }) {
  const [v, setV] = useState(D.mb.collection || '');
  if (!['editor', 'owner'].includes(D.mb.role)) return D.mb.collection ? <div className="card"><b>Collection</b><p>{D.mb.collection}</p></div> : null;
  const commit = async (x) => { if ((x.value.trim() || null) === (D.mb.collection || null)) return; const r = await api(`/api/docs/${DOC}/collection`, 'POST', { name: x.value.trim() || null }); refuse(r); if (!busy()) await refresh(); };
  return (
    <div className="card"><label><b>Collection</b><input list="cols" maxLength={80} autoComplete="off" placeholder="None" value={v} onChange={(ev) => setV(ev.target.value)} onBlur={(ev) => commit(ev.target)} onKeyDown={(ev) => { if (ev.key === 'Enter') ev.target.blur(); }} /></label>
      <datalist id="cols">{(D.mb.collections || []).map((c) => <option key={c} value={c} />)}</datalist><small>Groups documents on the home page. Clear it to take this document out.</small></div>
  );
}

function DeleteCard({ D, onDelete }) {
  const [t, setT] = useState(''), [err, setErr] = useState('');
  return (
    <div className="card"><b>Delete this document</b><p><small>It disappears for everyone and its read-only link stops working. Whoever runs this server can bring it back until it is erased for good, on request or to free space. To confirm, type its title:</small></p>
      <form onSubmit={(ev) => onDelete(ev, t, setErr)}><p><input id="dt" autoComplete="off" aria-label="Document title" placeholder={D.mb.title} value={t} onChange={(ev) => setT(ev.target.value)} /></p><p><button className="danger">Delete document</button></p><p id="dterr" className="bad" role="alert">{err}</p></form></div>
  );
}

function ShareCard({ people, refresh, blur }) {
  const [email, setEmail] = useState(''), [role, setRole] = useState('commenter');
  return (
    <div className="card"><b>Share with someone</b><p><input id="pe" type="email" placeholder="Email address" value={email} onChange={(ev) => setEmail(ev.target.value)} /></p>
      <p><select id="pr" value={role} onChange={(ev) => setRole(ev.target.value)}>{ROLES.map((x) => <option key={x}>{x}</option>)}</select>{' '}<button className="primary" onClick={async () => { const u = email.trim(); if (!u) return; const r = await people({ user: u, role }); if (r.status !== 200) return alert(r.body.error || r.body.message || r.body.reason); blur(); setEmail(''); await refresh(); }}>Share</button></p><small>No email is sent. If they have no account yet, access starts when they first sign in with this address.</small></div>
  );
}

export function Viewer({ doc, who, theme, unread = 0, scriptNote = false }) {
  const [D, setD] = useState(null);
  const [tab, setTab] = useState('proposals');
  const [mode, setMode] = useState({ kind: 'head' });
  const [sel, setSel] = useState(null);
  const [focusT, setFocusT] = useState(null);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [banner, setBanner] = useState(null);
  const [rev, setRev] = useState('');
  const [rmsg, setRmsg] = useState('');
  const [drafts, setDrafts] = useState({});
  const [unticked, setUnticked] = useState({});
  const [codeOpen, setCodeOpen] = useState(() => new Set());
  const [codeCache, setCodeCache] = useState({});
  const [aux, setAux] = useState(null);
  const [, bump] = useState(0);
  const [sug, setSug] = useState(null);
  const frame = useRef(null);
  const sugBox = useRef(null);
  const S = useRef({ headRev: 0, mode: { kind: 'head' }, tab: 'proposals', sel: null, D: null, drawn: '', picks: {}, done: null, sug: null, after: null });
  const st = S.current;
  st.mode = mode; st.tab = tab; st.sel = sel; st.D = D; st.sug = sug;
  const DOC = doc.id;

  const markBlocks = useCallback((ids, scroll) => { try { frame.current.contentWindow.postMessage({ herc: 1, mark: ids, scroll: !!scroll }, '*'); } catch { /* the frame is gone */ } }, []);
  const setFrame = useCallback((url, mark) => {
    const f = frame.current; f.removeAttribute('srcdoc'); f.src = url; f.onload = () => markBlocks(mark || []);
  }, [markBlocks]);
  const loadHead = useCallback(async () => {
    const d = (await api(`/api/docs/${DOC}`)).body; st.headRev = d.rev; setRev(`rev ${d.rev}`); setBanner(null); setFrame(`/frame/${DOC}?head=${d.rev}`);
  }, [DOC, setFrame, st]);
  const backToHead = useCallback(async () => { setMode({ kind: 'head' }); st.mode = { kind: 'head' }; await loadHead(); await refresh(); }, []);
  const load = useCallback(async () => {
    const [ps, h, cs, mb, nm, pp] = await Promise.all(['proposals', 'history', 'comments', 'members', 'names', 'people'].map((x) => api(`/api/docs/${DOC}/${x}`)));
    if (ps.status === 404) { location.href = '/'; return new Promise(() => {}); }
    const next = { ps: ps.body, h: h.body, cs: cs.body, mb: mb.body, nm: nm.body, pp: Array.isArray(pp.body) ? pp.body : [] };
    st.D = next;
    const last = next.h.length ? next.h[next.h.length - 1].rev : 0;
    if (st.mode.kind === 'head' && last !== st.headRev) await loadHead();
    return next;
  }, [DOC, loadHead, st]);
  const refresh = useCallback(async () => { const next = await load(); st.drawn = JSON.stringify(next); setD(next); }, [load, st]);
  const busy = () => !!document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);

  // ---- the frame's own messages ----
  useEffect(() => {
    const onLeave = (ev) => {
      if (/^(frame|child)-src/.test(ev.violatedDirective)) { frame.current.srcdoc = NOTICE; setBanner({ kind: 'leaving' }); }
    };
    document.addEventListener('securitypolicyviolation', onLeave);
    const onMsg = (ev) => {
      if (ev.source !== frame.current.contentWindow) return;
      const d = ev.data;
      if (!d || d.herc !== 1) return;
      if (typeof d.block === 'string') { setSel({ id: d.block, quote: d.quote || '' }); markBlocks([d.block]); setTab('comments'); return; }
      if ('bg' in d) acceptBackground(d.bg);
    };
    window.addEventListener('message', onMsg);
    return () => { document.removeEventListener('securitypolicyviolation', onLeave); window.removeEventListener('message', onMsg); };
  }, [markBlocks]);

  // ---- first load and the poll: redraw only when something changed and nobody is in a field ----
  useEffect(() => {
    let alive = true, timer;
    (async () => {
      await refresh();
      if (!alive) return;
      const c = new URLSearchParams(location.search).get('c');
      if (c) openThread(c);
      timer = setInterval(async () => { if (busy()) return; const next = await load(); if (!busy() && JSON.stringify(next) !== st.drawn) { st.drawn = JSON.stringify(next); setD(next); } }, 4000);
    })();
    return () => { alive = false; clearInterval(timer); };
  }, []);

  useLayoutEffect(() => { if (st.after) { const f = st.after; st.after = null; f(); } });

  const nm = (id) => (D?.nm && D.nm[id]) || id;
  const by = (id, ch) => (ch && ch !== 'browser' && ch !== 'pherc' ? <>{`${ch} (agent), for ${nm(id)}`}</> : <>{nm(id)}{ch === 'pherc' ? <>{' '}<small>via pherc</small></> : null}</>);

  // ---- proposals ----
  const chosenOf = (p, unt = unticked) => (p.itemViews || []).filter((v) => v.clean && !(unt[p.id] || []).includes(itemKey(p, v))).map((v) => v.index);
  async function preview(p, unt) {
    const vs = p.itemViews || [];
    let items = chosenOf(p, unt);
    if (!items.length) return backToHead();
    if (items.length === vs.length) items = [];
    const r = await api(`/api/proposals/${p.id}/preview${items.length ? `?items=${items.join(',')}` : ''}`);
    if (!r.body.ok) return alert(`Cannot preview: ${r.body.message || r.body.code}`);
    setMode({ kind: 'preview', id: p.id }); setBanner({ kind: 'preview', id: p.id });
    setFrame(`/frame/${DOC}?preview=${p.id}${items.length ? `&items=${items.join(',')}` : ''}`, r.body.changed);
    frame.current.onload = () => markBlocks(r.body.changed, true);
  }
  function tick(p, v, checked) {
    const key = itemKey(p, v);
    const all = (p.itemViews || []).filter((x) => x.clean).map((x) => itemKey(p, x));
    const off = new Set(unticked[p.id] || []);
    if (checked) off.delete(key); else off.add(key);
    const unt = { ...unticked, [p.id]: all.filter((k) => off.has(k)) };
    setUnticked(unt);
    if (mode.kind === 'preview' && mode.id === p.id) preview(p, unt);
  }
  async function toggleCode(p, v) {
    const k = codeKey(p, v);
    if (codeOpen.has(k)) { const n = new Set(codeOpen); n.delete(k); setCodeOpen(n); return; }
    const n = new Set(codeOpen); n.add(k); setCodeOpen(n);
    if (codeCache[k]) return;
    const r = await api(`/api/proposals/${p.id}/code?item=${v.index}`);
    setCodeCache((c) => ({ ...c, [k]: r.body }));
  }
  const toast = (r, what) => { if (!r.body.ok && r.body.ok !== undefined) alert(`${what} refused: ${r.body.reason || r.body.error}${r.body.message ? ` — ${r.body.message}` : ''}`); };
  async function act(p, what) {
    let body = {};
    if (what === 'accept') {
      body = { seenVersion: p.version };
      const chosen = chosenOf(p); if (!chosen.length) return;
      if (chosen.length < (p.itemViews || []).length) body.items = chosen;
    }
    const r = await api(`/api/proposals/${p.id}/${what}`, 'POST', body); toast(r, what); await backToHead();
  }

  // ---- comments ----
  const proposed = new Set((D?.ps || []).flatMap((p) => (p.itemViews || []).map((v) => v.threadId).filter(Boolean)));
  async function addComment() {
    const t = (drafts.nc || '').trim(); if (!t) return;
    const r = await api(`/api/docs/${DOC}/comments`, 'POST', { body: t, blockId: sel && sel.id, quote: (sel && sel.quote) || null, people: st.picks.nc || [] });
    toast(r, 'comment'); if (r.status !== 201) return;
    sent('nc'); setSel(null); await refresh();
  }
  async function reply(id) {
    const f = `rp-${id}`; const t = drafts[f] || ''; if (!t.trim()) return;
    const r = await api(`/api/docs/${DOC}/comments`, 'POST', { body: t, threadId: id, people: st.picks[f] || [] });
    toast(r, 'reply'); if (r.status !== 201) return;
    sent(f); await refresh();
  }
  const sent = (id) => { setDrafts((d) => { const n = { ...d }; delete n[id]; return n; }); delete st.picks[id]; };
  async function resolve(id, on) { await api(`/api/docs/${DOC}/comments/${id}/${on ? 'resolve' : 'reopen'}`, 'POST'); await refresh(); }
  const show = (id) => markBlocks([id], true);
  async function viewRev(n) {
    const r = await api(`/api/docs/${DOC}/revision/${n}`);
    if (r.status !== 200) return alert('no such revision');
    const ids = (r.body.changes || []).flatMap((c) => [c.block].concat(c.added || [], (c.absorbed || []).map((a) => a.id))).filter(Boolean);
    setMode({ kind: 'rev', n }); st.mode = { kind: 'rev', n }; setBanner({ kind: 'rev', n });
    setFrame(`/frame/${DOC}?rev=${n}`, ids); frame.current.onload = () => markBlocks(ids, true);
  }
  async function openRev(n) {
    setTab('history'); await viewRev(n);
    st.after = () => { const c = document.getElementById(`rv-${n}`); if (c) c.scrollIntoView({ block: 'center' }); };
    bump((n) => n + 1);
  }
  async function revert(n) {
    const r = await api(`/api/docs/${DOC}/revert`, 'POST', { rev: n });
    if (!r.body.ok) return alert(`Cannot revert: ${r.body.message || r.body.reason}`);
    alert(`Revert proposed as ${r.body.proposal.id}${r.body.skipped.length ? ` — ${r.body.skipped.length} part(s) changed since and were left out` : ''}. Review it under proposals.`);
    setTab('proposals'); await refresh();
  }
  async function restore(n) {
    if (!confirm(`Make rev ${n} the current version? This adds a new revision; nothing is erased.`)) return;
    const r = await api(`/api/docs/${DOC}/restore`, 'POST', { rev: n }); toast(r, 'restore'); await backToHead();
  }
  async function verify() {
    const r = await api(`/api/docs/${DOC}/verify`); setAux({ kind: 'verify', b: r.body });
  }
  async function audit() {
    const r = await api(`/api/docs/${DOC}/audit?limit=100`); setAux({ kind: 'audit', b: r.body });
  }
  function openThread(c) {
    const D2 = st.D; if (!D2) return;
    const t = D2.cs.find((x) => x.id === c || x.replies.some((y) => y.id === c)); if (!t) return;
    setFocusT(t.id); setTab('comments'); if (stateOf(t) === 'resolved') setResolvedOpen(true);
    st.after = () => { const card = document.getElementById(`th-${t.id}`); if (card) card.scrollIntoView({ block: 'center' }); };
    const a = t.anchorState; if (a && a.blockId && a.state !== 'orphaned') frame.current.onload = () => markBlocks([a.blockId], true);
    bump((n) => n + 1);
  }

  // ---- people ----
  const people = (b, p) => api(`/api/docs/${DOC}/members${p || ''}`, 'POST', b);
  const refuse = (r) => { if (r.status !== 200) alert(r.body.error || r.body.message || r.body.reason); };
  const blur = () => { if (document.activeElement) document.activeElement.blur(); };
  async function setAccess(b) { const r = await api(`/api/docs/${DOC}/access`, 'POST', b); refuse(r); blur(); await refresh(); }
  async function deleteDoc(ev, title, setErr) {
    ev.preventDefault();
    const r = await api(`/api/docs/${DOC}/delete`, 'POST', { title });
    if (r.status !== 200) { setErr(r.body.message || r.body.error || 'That did not work.'); return; }
    location.href = '/';
  }

  // ---- drafts and @ suggestions ----
  function closeSug() {
    const s = st.sug; if (!s) return;
    s.el.removeAttribute('aria-activedescendant'); s.el.removeAttribute('aria-controls'); st.sug = null; setSug(null);
  }
  function openSug(el) {
    const m = /(?:^|[\s(])@([^\n@]{0,40})$/.exec(el.value.slice(0, el.selectionStart));
    if (!m) return closeSug();
    const at = el.selectionStart - m[1].length - 1, q = fold(m[1]);
    const done = st.done;
    if (done && done.id === el.id && done.at === at && el.value.startsWith(done.text, at)) return closeSug();
    const hits = D.pp.filter((p) => p.id !== D.mb.you && (fold(p.name).startsWith(q) || fold(p.name).split(/\s+/).some((w) => w.startsWith(q)) || (p.agent && fold(p.id).startsWith(q)))).slice(0, 8);
    if (!hits.length) return closeSug();
    el.setAttribute('aria-controls', 'sug');
    const s = { el, at, hits, i: 0 }; st.sug = s; setSug(s);
  }
  useLayoutEffect(() => {
    const box = sugBox.current; if (!box) return;
    if (!sug) { box.removeAttribute('style'); return; }
    const b = sug.el.getBoundingClientRect(), h = box.offsetHeight;
    box.style.left = `${Math.max(4, Math.min(b.left, innerWidth - box.offsetWidth - 4))}px`;
    box.style.top = `${b.bottom + h + 4 > innerHeight ? Math.max(4, b.top - h - 2) : b.bottom + 2}px`;
    sug.el.setAttribute('aria-activedescendant', `sg-${sug.i}`);
    const x = box.children[sug.i]; if (x && x.scrollIntoView) x.scrollIntoView({ block: 'nearest' });
  }, [sug]);
  function mark(i) { const s = st.sug; const n = (i + s.hits.length) % s.hits.length; const next = { ...s, i: n }; st.sug = next; setSug(next); }
  function pick(i) {
    const { el, at, hits } = st.sug, p = hits[i], text = `@${p.agent ? p.id : p.name} `, end = el.selectionStart;
    const value = el.value.slice(0, at) + text + el.value.slice(end);
    setDrafts((d) => ({ ...d, [el.id]: value }));
    if (!p.agent) (st.picks[el.id] = st.picks[el.id] || []).push(p.id);
    st.done = { id: el.id, at, text };
    st.after = () => { el.focus(); el.setSelectionRange(at + text.length, at + text.length); };
    closeSug();
  }
  const changeField = (ev) => { const t = ev.target; setDrafts((d) => ({ ...d, [t.id]: t.value })); st.after = () => openSug(t); };
  const onKeyDown = (ev) => {
    const s = st.sug;
    if (!s || ev.target !== s.el || ev.nativeEvent.isComposing) return;
    if (ev.key === 'ArrowDown') mark(s.i + 1); else if (ev.key === 'ArrowUp') mark(s.i - 1);
    else if (ev.key === 'Enter' || ev.key === 'Tab') pick(s.i); else if (ev.key === 'Escape') closeSug(); else return;
    ev.preventDefault();
  };

  // ---- render ----
  const body = (c) => <>{tagged(c, D).map((x, i) => (x.at ? <span key={i} className="at">{x.text}</span> : x.text))}</>;
  const msg = (c) => (
    <div><b>{by(c.author, c.channel)}</b>{' '}<small>{`${new Date(c.createdAt).toLocaleString()}${c.edits && c.edits.length ? ' · edited' : ''}`}</small><div>{c.deleted ? <i>deleted</i> : body(c)}</div></div>
  );
  function anchor(t) {
    const a = t.anchorState || {};
    if (!t.anchor) return <span className="badge">document</span>;
    const cls = a.state === 'orphaned' ? 'bad' : a.state === 'ok' ? 'ok' : 'warn';
    return <span className={`badge ${cls}`}>{`${a.state}${a.blockId ? ` · ${a.blockId}` : ''}`}</span>;
  }
  function thread(t) {
    const orphan = t.anchorState && t.anchorState.state === 'orphaned', s = stateOf(t), prop = s === 'open' && proposed.has(t.id);
    const field = `rp-${t.id}`;
    const openRevBtn = (n, e) => { e.preventDefault(); openRev(n); };
    return (
      <div className={`card${t.id === focusT ? ' focus' : ''}`} id={`th-${t.id}`} key={t.id}><div>{anchor(t)}{s === 'resolved' ? <>{' '}<span className="badge ok">resolved</span></> : null}
        {s !== 'open' && t.addressed ? <>{' '}<a href="#" className="badge ok" onClick={(e) => openRevBtn(t.addressed.rev, e)}>{`${t.addressed.agent ? 'AI-addressed' : 'Addressed'} · revision ${t.addressed.rev}`}</a></> : null}
        {prop ? <>{' '}<span className="badge warn">answer proposed</span></> : null}
        {t.anchor && t.anchor.quote ? <div><small>{`“${t.anchor.quote}”`}</small></div> : null}
        {orphan ? <div className="warn"><small>{`Its block was deleted in rev ${t.anchorState.deletedRev}.${t.anchorState.lastText ? ` It said: “${String(t.anchorState.lastText).slice(0, 120)}”` : ''}`}</small></div> : null}</div>
        {msg(t)}{t.replies.map((r) => <div className="reply" key={r.id}>{msg(r)}</div>)}
        <div className="rrow"><div className="rline"><input id={field} autoComplete="off" aria-autocomplete="list" aria-label="Reply" placeholder="Reply (@ to tag someone)" value={drafts[field] || ''} onChange={changeField} />{' '}<button onClick={() => reply(t.id)}>Send</button></div>
          <button className={s === 'addressed' ? 'primary' : undefined} onClick={() => resolve(t.id, s !== 'resolved')}>{s === 'resolved' ? 'Reopen' : 'Resolve'}</button>
          {t.addressed && s !== 'open' ? <>{' '}<button onClick={() => openRev(t.addressed.rev)}>{`View revision ${t.addressed.rev}`}</button></> : null}
          {t.anchorState && t.anchorState.blockId && !orphan ? <>{' '}<button onClick={() => show(t.anchorState.blockId)}>Show</button></> : null}</div></div>
    );
  }
  function proposalCard(p) {
    const vs = p.itemViews || [], on = chosenOf(p).length;
    return (
      <div className="card" key={p.id}><b>{p.unit || String(p.intent || '(no description)').split('\n')[0]}</b><br /><small>Proposed revision · {by(p.author, p.channel)}{p.fresh ? null : <>{' · '}<span className="bad">out of date</span></>}</small>
        {p.overlaps.length ? <div className="warn">{`Also touches the same part as another proposal by ${p.overlaps.map((o) => nm(o.requester)).join(', ')}`}</div> : null}
        {vs.map((v) => {
          const k = codeKey(p, v), sum = String(p.intent || '').split('\n').slice(1).join(' ');
          return (
            <div className="item" key={itemKey(p, v)}><label className="opt"><input type="checkbox" className={`it-${p.id}`} value={v.index} data-k={itemKey(p, v)} checked={v.clean && !(unticked[p.id] || []).includes(itemKey(p, v))} disabled={!v.clean} onChange={(ev) => tick(p, v, ev.target.checked)} />{' '}
              {v.comment && v.comment.body ? <><b>{`“${clip(v.comment.body, 160)}”`}</b>{' '}<small>{nm(v.comment.author)}</small></> : <b>{p.unit ? v.title : 'Apply this change'}</b>}</label>
              {p.unit ? <div className="sum"><b>{`${v.title}.`}</b>{` ${v.summary}`}</div> : sum ? <div className="sum">{sum}</div> : null}
              {v.clean ? <small>{`Changes: ${v.changes}`}</small> : <div className="bad">{`Out of date: ${v.message || 'it no longer applies'}${p.refreshError ? ` · refresh failed: ${p.refreshError}` : ''}`}</div>}
              {v.warn.map((w, i) => <div className="warn" key={i}>{`⚠ ${w}`}</div>)}
              <details open={codeOpen.has(k)}><summary onClick={(ev) => { ev.preventDefault(); toggleCode(p, v); }}>Show the code</summary><div className="codebox">{codeCache[k] ? <CodeLines r={codeCache[k]} /> : 'Loading…'}</div></details></div>
          );
        })}
        <p><button onClick={() => preview(p)}>Preview</button>{' '}<button className="primary" id={`acc-${p.id}`} disabled={!on} onClick={() => act(p, 'accept')}>{vs.length > 1 ? `Accept ${on} of ${vs.length}` : 'Accept'}</button>{' '}<button onClick={() => act(p, 'reject')}>Reject</button></p></div>
    );
  }
  function commentsTab() {
    const by3 = { open: [], addressed: [], resolved: [] }; D.cs.forEach((t) => by3[stateOf(t)].push(t));
    const sect = (name, list, empty) => <><div className="sect">{`${name} · ${list.length}`}</div>{list.map(thread)}{list.length ? null : <p><small>{empty}</small></p>}</>;
    return (
      <><div className="card"><b>New comment</b><div><small>{sel ? <>on <code>{sel.id}</code>{sel.quote ? ` · “${sel.quote}”` : ''}</> : 'Click a block in the document to anchor it, or leave it as a document comment.'}</small></div>
        <textarea id="nc" rows={2} aria-autocomplete="list" aria-label="New comment" placeholder="Write a comment… (@ to tag someone)" value={drafts.nc || ''} onChange={changeField} /><p><button className="primary" onClick={addComment}>Comment</button>{sel ? <>{' '}<button onClick={() => setSel(null)}>Clear anchor</button></> : null}</p></div>
        {D.cs.length ? <>{sect('Open', by3.open, 'Nothing open.')}{by3.addressed.length ? sect('Addressed', by3.addressed, '') : null}
          <details id="resolved" open={resolvedOpen}><summary onClick={(ev) => { ev.preventDefault(); setResolvedOpen(!resolvedOpen); }}>{`Resolved · ${by3.resolved.length}`}</summary>{by3.resolved.map(thread)}{by3.resolved.length ? null : <p><small>Nothing resolved yet.</small></p>}</details></> : <p>No comments yet.</p>}</>
    );
  }
  function historyTab() {
    return (
      <><p><button onClick={verify}>Verify trail</button>{' '}<button onClick={audit}>Audit log</button></p>
        <div id="aux">{aux && aux.kind === 'verify' ? <div className={`card ${aux.b.ok ? 'ok' : 'bad'}`}>{`${aux.b.ok ? 'Trail intact' : 'PROBLEMS'} · ${aux.b.revisions} revisions, ${aux.b.keyframes} keyframes, ${aux.b.auditEvents} audit events`}{(aux.b.problems || []).map((p, i) => <div key={i}>{`${p.kind}: ${p.message}`}</div>)}</div> : null}
          {aux && aux.kind === 'audit' ? <div className="card scroll">{aux.b.slice().reverse().map((a) => <div key={a.seq}><small>{`#${a.seq} ${new Date(a.at).toLocaleString()} · `}{by(a.actor, a.data && a.data.channel)}{' · '}<b>{a.type}</b></small></div>)}</div> : null}</div>
        {D.h.slice().reverse().map((x) => (
          <div className={`card${mode.kind === 'rev' && mode.n === x.rev ? ' focus' : ''}`} id={`rv-${x.rev}`} key={x.rev}><b>{`rev ${x.rev}`}</b>{' '}<small>{`${x.source} · `}{nm(x.author)}{` · ${new Date(x.at).toLocaleString()} · ${x.changes} change(s)${x.keyframe ? ' · keyframe' : ''}`}</small><br />
            <button onClick={() => viewRev(x.rev)}>View</button>{' '}{x.rev > 1 && x.rev <= D.h.length ? <><button onClick={() => revert(x.rev)}>Revert this change</button>{' '}</> : null}{x.rev < D.h.length ? <button onClick={() => restore(x.rev)}>Restore this version</button> : null}</div>
        ))}</>
    );
  }
  function accessCard(own) {
    const a = D.mb.access || {}, W = D.mb.workspace || {};
    if (!own) return <div className="card"><b>General access</b><p>{a.company ? `Everyone in ${W.name} can ${SAY[a.company]}.` : 'Only the people listed here can open this document.'}</p></div>;
    const opts = [['', 'No access'], ['viewer', 'Can view'], ['commenter', 'Can comment'], ['editor', 'Can edit']];
    const link = a.linksAllowed === false ? <p className="warn"><small>Read-only links are turned off.</small></p> : a.link
      ? <><p><label>Read-only link<br /><input id="lk" readOnly value={a.link} onFocus={(ev) => ev.target.select()} /></label></p><p><button className="primary" onClick={async (ev) => { const b = ev.currentTarget; const x = document.getElementById('lk'); try { await navigator.clipboard.writeText(x.value); b.textContent = 'Copied'; } catch { x.focus(); x.select(); } }}>Copy link</button>{' '}<button onClick={async () => { if (confirm('Turn off this link? It stops working at once, and turning link access on again makes a different link.')) await setAccess({ link: false }); }}>Turn off</button></p><small>Anyone holding this link can view the document without signing in. Turning it off kills this link for good.</small></>
      : <><p><button onClick={() => setAccess({ link: true })}>Create a read-only link</button></p><small>Anyone holding the link will be able to view the document without signing in.</small></>;
    return (
      <div className="card"><b>General access</b><p><label>{`Everyone in ${W.name}`}<br /><select value={a.company || ''} disabled={a.companyAllowed === false} onChange={(ev) => setAccess({ company: ev.target.value || null })}>{opts.map((o) => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select></label></p>
        {a.companyAllowed === false ? <p className="warn"><small>Unavailable: anyone can create an account on this server. Set ALLOWED_DOMAINS to restrict who signs in.</small></p> : null}
        {(D.mb.workspaces || []).length > 1 ? <p><label>Workspace<br /><select value={W.id} onChange={async (ev) => { const x = ev.target; const r = await api(`/api/docs/${DOC}/workspace`, 'POST', { workspace: x.value }); refuse(r); x.blur(); await refresh(); }}>{D.mb.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label></p> : null}
        {link}</div>
    );
  }
  function peopleTab() {
    const own = D.mb.role === 'owner';
    return (
      <>{accessCard(own)}<CollectionCard key={D.mb.collection || ''} D={D} DOC={DOC} api={api} refresh={refresh} refuse={refuse} busy={busy} />{own ? <ShareCard people={people} refresh={refresh} blur={blur} /> : null}{own ? <DeleteCard D={D} onDelete={deleteDoc} /> : null}
        {D.mb.members.map((m) => (
          <div className="card" key={m.id}><b>{m.name}</b>{m.you ? <>{' '}<small>(you)</small></> : null}{m.agent ? <>{' '}<span className="badge">agent</span></> : null}{m.email ? <><br /><small>{m.email}</small></> : null}
            <p>{own && !m.you ? <select value={m.role} onChange={async (ev) => { const s = ev.target; const r = await people({ user: m.id, role: s.value, agent: m.agent }); refuse(r); s.blur(); await refresh(); }}>{ROLES.map((x) => <option key={x}>{x}</option>)}</select> : m.role}
              {own && !m.you ? <>{' '}<button onClick={async () => { if (!confirm(`Remove ${m.name} from this document?`)) return; await people({ user: m.id }, '/remove'); await refresh(); }}>Remove</button></> : null}</p></div>
        ))}
        {D.mb.invites.map((v) => <div className="card" key={v.id}><b>{v.email}</b>{' '}<span className="badge">invited</span><p>{v.role}{' '}<button onClick={async () => { await people({ invite: v.id }, '/remove'); await refresh(); }}>Cancel</button></p></div>)}</>
    );
  }

  const ps = D?.ps || [];
  const calm = useReducedMotion(); // with reduced motion every move is a cut
  const report = async (ev) => {
    ev.preventDefault();
    const reason = prompt('What is wrong with this page? (phishing, abuse, illegal content…)'); if (!reason) return;
    const r = await fetch(`/api/docs/${DOC}/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
    setRmsg(r.ok ? 'Thank you, the operator was told.' : r.status === 429 ? 'Too many reports: try again later.' : 'Could not send the report.');
  };
  const onTab = (t) => { closeSug(); setTab(t); };
  return (
    <>
      <header><a href="/">←</a><b className="doctitle">{doc.title}</b><small>{doc.id}</small>
        <small id="rev">{rev}</small><a href="#" id="report" title="Report this page to the operator" onClick={report}>Report</a><small id="rmsg" role="status">{rmsg}</small>{unread ? <a href="/">{`${unread} unread`}</a> : null}<Account who={who} theme={theme} /></header>
      <div className="split"><div className="stage"><div className={banner ? 'banner on' : 'banner'} id="banner">{banner ? <><span>{banner.kind === 'preview' ? <>Previewing <b>{banner.id}</b> (not applied). Changed blocks are outlined.</> : banner.kind === 'rev' ? <>Viewing <b>{`rev ${banner.n}`}</b> (read-only). Changed parts are outlined.</> : 'Herculaneum stopped this document from opening another page.'}</span><button onClick={backToHead}>Back to current</button></> : null}</div>
        {scriptNote ? <p className="scriptnote" id="scriptnote">This document has scripts. They run here only in Chrome-family browsers.</p> : null}
        <iframe id="frame" sandbox="allow-scripts" referrerPolicy="no-referrer" title="document" ref={frame} /></div>
        <aside id="side" onKeyDown={onKeyDown} onBlur={closeSug} onScroll={closeSug}>
          {!D ? 'Loading…' : <>
            <div className="tabs">{tabs.map((t) => { const n = t === 'proposals' ? ps.length : t === 'comments' ? D.cs.filter((c) => c.status !== 'resolved').length : null; return <button key={t} className={tab === t ? 'on' : ''} onClick={() => onTab(t)}><span className="tl">{t}</span>{n === null ? null : <span className="cnt">{n}</span>}</button>; })}</div>
            <m.div key={tab} initial={calm ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: calm ? 0 : 0.26 }}>
              {tab === 'proposals' ? (ps.map(proposalCard).concat(ps.length ? [] : [<p key="none">No open proposals.</p>])) : tab === 'comments' ? commentsTab() : tab === 'people' ? peopleTab() : historyTab()}</m.div></>}
        </aside></div>
      <div id="sug" role="listbox" aria-label="People to tag" className={sug ? 'open' : undefined} ref={sugBox} onMouseDown={(ev) => { ev.preventDefault(); const x = ev.target.closest('[data-i]'); if (x && st.sug) pick(Number(x.dataset.i)); }}>
        {sug ? sug.hits.map((p, i) => <div role="option" id={`sg-${i}`} data-i={i} key={p.id} aria-selected={i === sug.i}>{p.name}{p.agent ? <>{' '}<span className="badge">agent</span></> : null}</div>) : null}</div>
    </>
  );
}
