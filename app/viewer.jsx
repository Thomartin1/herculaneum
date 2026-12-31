// The document page: the sealed frame, and the side panel (proposals, comments, history, people).
// The frame is never touched by React except through its ref: its address is set by hand, as before, so React and the frame stay apart.
import { ViewTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, animate, m, useIsPresent, useMotionValue } from 'motion/react';
import { Account } from './shell.jsx';
import { lookCookie, saveLook, LOOKS } from './look.js';
import { acceptBackground } from './colour.js';
import { NOTICE, STOPPED_NOTE } from '../src/shared.js';
import { tagged } from './comments.js';
import { Frames } from './frames.jsx';
import { Tabs } from './tabs.jsx';
import { Answer, Roll, Skeleton } from './small.jsx';
import { useOverlays } from './overlay.jsx';
import { useCommands, usePalette } from './palette.jsx';
import { take } from './prefetch.js';
import { IN, REST, leave, move, spring, useMedia } from './motion.js';
import { caretPoint, grow } from './field.js';

// The blocks a revision changed, as the History tab outlines them.
const idsOf = (b) => (b.changes || []).flatMap((c) => [c.block].concat(c.added || [], (c.absorbed || []).map((a) => a.id))).filter(Boolean);
// The last revision this person opened, per document, in this browser: what changed since then glows when the document opens.
const seenKey = (doc) => `herc.seen.${doc}`;
const lastSeen = (doc) => { try { return Number(localStorage.getItem(seenKey(doc))) || 0; } catch { return 0; } };
const keepSeen = (doc, rev) => { try { localStorage.setItem(seenKey(doc), String(rev)); } catch { /* storage is off: nothing glows next time */ } };
/** What the poll brought that someone else did, in a few words, and the tab that shows it. */
function newsOf(prev, next) {
  const you = next.mb.you, who = (id) => (next.nm && next.nm[id]) || id;
  const oldP = new Set(prev.ps.map((p) => p.id)), ps = next.ps.filter((p) => !oldP.has(p.id) && p.author !== you);
  if (ps.length) return { tab: 'proposals', text: ps.length === 1 ? `${who(ps[0].author)} proposed an edit` : `${ps.length} new proposals` };
  const msgs = (d) => d.cs.flatMap((t) => [t, ...t.replies]), oldC = new Set(msgs(prev).map((c) => c.id)), cs = msgs(next).filter((c) => !oldC.has(c.id) && c.author !== you);
  if (cs.length && cs.every((c) => c.author === 'varro')) return { tab: 'comments', text: 'Varro answered' };
  if (cs.length) return { tab: 'comments', text: cs.length === 1 ? `${who(cs[0].author)} commented` : `${cs.length} new comments` };
  const last = next.h[next.h.length - 1];
  if (next.h.length > prev.h.length && last && last.author !== you) return { tab: 'history', text: `${who(last.author)} added rev ${last.rev}` };
  return null;
}

const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
const SAY = { viewer: 'view it', commenter: 'comment on it', editor: 'edit it' };
const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase();
const clip = (t, n) => { t = String(t == null ? '' : t); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const stateOf = (t) => (t.status === 'resolved' ? 'resolved' : t.addressed ? 'addressed' : 'open');
const itemKey = (p, v) => `${p.id}:${v.threadId || `#${v.index}`}`;
const codeKey = (p, v) => `${itemKey(p, v)}@${p.version}`;
const tabs = ['proposals', 'comments', 'history', 'people'];
// Varro's state on a page (GET /api/docs/<id>/varro): thread ids only. Read as "off" until the server says otherwise.
const NO_VARRO = { canCall: false, canStart: false, working: [], waiting: [], asked: [], pausedUntil: null };
const TAGS_VARRO = /(^|[\s(])@varro(?![\p{L}\p{N}_@])/iu;
// A pause always ends at the start of a UTC month, so a time alone would read as tonight: a date comes with it unless it is today.
const clock = (ms) => { const d = new Date(ms), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${t}`; };

async function api(p, m, b) {
  // A read the Home tile prepared is taken once, so opening a document does not ask for it twice.
  const early = !m && take(p); if (early) { const e = await early; if (e.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return new Promise(() => {}); } return e; }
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

/** The header's Live pill: it says Live, and when the poll brings what someone else did it grows to say so, then shrinks back; pressing it opens where that is. */
function Live({ news, onOpen }) {
  // The first paint is the plain pill: the server's markup carries no style attribute, and a move needs the page to be running.
  const [on, setOn] = useState(false);
  const calm = useMedia('(prefers-reduced-motion: reduce)');
  useEffect(() => setOn(true), []);
  if (!on) return <span className="live" role="status" aria-live="polite"><i className="dot" aria-hidden="true" />Live</span>;
  const words = news ? <button onClick={() => onOpen(news)}>{news.text}</button> : 'Live';
  // Under reduced motion the words change in one commit, with no AnimatePresence and no layout: AnimatePresence keeps the leaving words in the
  // pill until their exit has finished, and an exit with no duration still finishes on a later frame, so for a frame the pill took the width of both.
  if (calm) return <span className={news ? 'live news' : 'live'} role="status" aria-live="polite"><i className="dot" aria-hidden="true" /><span className="livetext">{words}</span></span>;
  return (
    <m.span layout style={{ borderRadius: 999 }} className={news ? 'live news' : 'live'} role="status" aria-live="polite">
      <i className="dot" aria-hidden="true" />
      <AnimatePresence initial={false}>
        <m.span key={news ? news.text : 'live'} className="livetext" initial={{ opacity: 0, filter: 'blur(2px)' }} animate={{ opacity: 1, filter: 'blur(0px)' }} exit={{ opacity: 0, filter: 'blur(2px)' }}>
          {words}</m.span>
      </AnimatePresence>
    </m.span>
  );
}

/** The header's Varro control (3.5): Start Varro with the number waiting, and what Varro is doing. Nothing shows where Varro is off or has nothing to say. */
function VarroPill({ vr, onStart }) {
  const [sending, setSending] = useState(false);
  const w = vr.waiting.length;
  if (vr.pausedUntil) return <span className="varropill paused" role="status"><i className="dot" aria-hidden="true" />{`Varro is paused until ${clock(vr.pausedUntil)}`}</span>;
  if (vr.working.length) return <span className="varropill busy" role="status"><i className="dot" aria-hidden="true" />{`Varro is working on ${vr.working.length}${w ? ` · ${w} waiting for the next press` : ''}`}</span>;
  if (w && vr.canStart) return <button id="startvarro" className="varropill start" disabled={sending} onClick={async () => { setSending(true); await onStart(); setSending(false); }}><i className="dot" aria-hidden="true" />{`Start Varro · ${w} waiting`}</button>;
  if (w) return <span className="varropill" role="status"><i className="dot" aria-hidden="true" />{`${w} waiting for Varro`}</span>;
  if (vr.asked.length) return <span className="varropill" role="status"><i className="dot" aria-hidden="true" />Varro is waiting for an answer</span>;
  return null;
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
  // The button fills with the share of the title typed so far and arms at all of it; the server still checks the title.
  const title = D.mb.title; let hit = 0; while (hit < t.length && hit < title.length && t[hit] === title[hit]) hit++;
  const armed = t === title && title !== '', share = armed ? 1 : Math.min(hit / Math.max(1, title.length), 0.98);
  return (
    <div className="card"><b>Delete this document</b><p><small>It disappears for everyone and its read-only link stops working. Whoever runs this server can bring it back until it is erased for good, on request or to free space. To confirm, type its title:</small></p>
      <form onSubmit={(ev) => onDelete(ev, t, setErr)}><p><input id="dt" autoComplete="off" aria-label="Document title" placeholder={D.mb.title} value={t} onChange={(ev) => setT(ev.target.value)} /></p><p><button className={armed ? 'danger delete armed' : 'danger delete'}><m.i className="fill" aria-hidden="true" initial={false} animate={{ scaleX: share }} /><span>Delete document</span></button><span className="sr" role="status">{armed ? 'Delete is ready' : ''}</span></p><p id="dterr" className="bad" role="alert">{err}</p></form></div>
  );
}

function ShareCard({ people, refresh, blur }) {
  const { notify } = useOverlays();
  const [email, setEmail] = useState(''), [role, setRole] = useState('commenter');
  return (
    <div className="card"><b>Share with someone</b><p><input id="pe" type="email" placeholder="Email address" value={email} onChange={(ev) => setEmail(ev.target.value)} /></p>
      <p><select id="pr" value={role} onChange={(ev) => setRole(ev.target.value)}>{ROLES.map((x) => <option key={x}>{x}</option>)}</select>{' '}<Answer className="primary" answer="Shared" onPress={async () => { const u = email.trim(); if (!u) return false; const r = await people({ user: u, role }); if (r.status !== 200) { notify(String(r.body.error || r.body.message || r.body.reason), { bad: true }); return false; } blur(); setEmail(''); await refresh(); }}>Share</Answer></p><small>No email is sent. If they have no account yet, access starts when they first sign in with this address.</small></div>
  );
}

/** One card of a list. Arriving and leaving move it; `how` says why it leaves: an accepted proposal folds up into History, anything else slides out. */
const Leaf = ({ id, how, className = 'card', children, shared, kept, ...rest }) => {
  const here = useIsPresent();
  // A card on its way out stays on screen for the length of its move but is no longer there to press, read or tab to.
  return <m.div layout="position" layoutId={shared} id={here ? id : undefined} className={className} custom={how} variants={LEAF} initial={kept ? false : 'in'} animate="rest" exit="out" inert={here ? undefined : true} aria-hidden={here ? undefined : true} {...rest}>{children}</m.div>;
};
const LEAF = {
  in: { opacity: 0, y: -IN / 2 },
  rest: { opacity: 1, y: 0, x: 0, scaleY: 1, filter: 'blur(0px)' },
  out: (how) => (how === 'accept' ? { opacity: 0, y: -IN / 3, scaleY: 0.9, filter: 'blur(2px)', transition: { ...spring(), opacity: { duration: 0.2 } } } : leave(1, 0)),
};
const nextFrame = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));

export function Viewer({ doc, who, theme, unread = 0, scriptNote = false, bg = null, look: lookIn }) {
  const { notify, confirm: sure, prompt: ask, undo } = useOverlays();
  const [D, setD] = useState(null);
  const [tab, setTab] = useState('proposals');
  const [tabDir, setTabDir] = useState(1);
  const [mode, setMode] = useState({ kind: 'head' });
  const [sel, setSel] = useState(null);
  const [focusT, setFocusT] = useState(null);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [banner, setBanner] = useState(null);
  // The runner halts a script that runs for over a second and says so; each frame that loads starts without the notice.
  const [stopped, setStopped] = useState(false);
  const [rev, setRev] = useState(0);
  useEffect(() => { setStopped(false); }, [rev, banner]);
  const [rmsg, setRmsg] = useState('');
  const [drafts, setDrafts] = useState({});
  const [unticked, setUnticked] = useState({});
  const [codeOpen, setCodeOpen] = useState(() => new Set());
  const [codeCache, setCodeCache] = useState({});
  const [aux, setAux] = useState(null);
  const [, bump] = useState(0);
  const [sug, setSug] = useState(null);
  const [how, setHow] = useState('');
  const [focus, setFocus] = useState(false);
  const [look, setLook] = useState(() => lookIn === undefined ? lookCookie() : lookIn);
  const [sheet, setSheet] = useState(false);
  const [closedY, setClosedY] = useState(0);
  const [pulse, setPulse] = useState(0);
  const [sending, setSending] = useState(null);
  const [pend, setPend] = useState([]);
  const [pendR, setPendR] = useState({});
  const [scrub, setScrub] = useState(null);
  const [news, setNews] = useState(null);
  const newsTimer = useRef(0);
  const frames = useRef(null);
  const sugShown = useRef(false), sugBox = useRef(null), sideRef = useRef(null), asideW = useRef(360), touched = useRef(false);
  const alias = useRef({}), scrubTimer = useRef(0), pidN = useRef(0);
  const S = useRef({ headRev: 0, mode: { kind: 'head' }, tab: 'proposals', sel: null, D: null, drawn: '', picks: {}, done: null, sug: null, after: null });
  const st = S.current;
  st.mode = mode; st.tab = tab; st.sel = sel; st.D = D; st.sug = sug;
  const DOC = doc.id;
  const phone = useMedia('(max-width:800px)');
  const dragged = useRef(false);
  const sheetY = useMotionValue(0);
  const placed = useRef(false);

  // Opened in place from a Home tile: the document's title and colour come with the tile, not with a page load.
  useLayoutEffect(() => { if (bg) acceptBackground(bg); document.title = doc.title; }, [bg, doc.title]);

  const markBlocks = useCallback((ids, scroll) => frames.current && frames.current.mark(ids, scroll), []);
  const loadHead = useCallback(async () => {
    const d = (await api(`/api/docs/${DOC}`)).body, prev = st.headRev; st.headRev = d.rev; setRev(d.rev); setBanner(null); frames.current.show(`/frame/${DOC}?head=${d.rev}`, { pos: d.rev });
    // A revision that arrived while reading: its changed blocks glow once the new frame is in.
    if (prev && d.rev > prev) glowSince(prev, d.rev);
    keepSeen(DOC, d.rev);
  }, [DOC, st]);
  const glowSince = useCallback(async (from, to) => {
    const ids = new Set();
    // Like the poll's reads below, these fail when the page is left before they answer; then nothing glows.
    const got = await Promise.all(Array.from({ length: to - Math.max(from + 1, to - 9) + 1 }, (_, i) => api(`/api/docs/${DOC}/revision/${Math.max(from + 1, to - 9) + i}`))).catch(() => []);
    for (const r of got) if (r.status === 200) idsOf(r.body).forEach((i) => ids.add(i));
    if (ids.size && frames.current) frames.current.fresh([...ids]);
  }, [DOC]);
  const backToHead = useCallback(async () => { setMode({ kind: 'head' }); st.mode = { kind: 'head' }; setScrub(null); await loadHead(); await refresh(); }, []);
  const load = useCallback(async () => {
    const [ps, h, cs, mb, nm, pp, vr, nt] = await Promise.all([...['proposals', 'history', 'comments', 'members', 'names', 'people', 'varro'].map((x) => api(`/api/docs/${DOC}/${x}`)), api('/api/notifications')]);
    if (ps.status === 404) { location.href = '/'; return new Promise(() => {}); }
    const next = { ps: ps.body, h: h.body, cs: cs.body, mb: mb.body, nm: nm.body, pp: Array.isArray(pp.body) ? pp.body : [], vr: vr.status === 200 && vr.body ? vr.body : NO_VARRO, un: Array.isArray(nt.body) ? nt.body.filter((n) => n.docId !== DOC).length : 0 };
    st.D = next;
    const last = next.h.length ? next.h[next.h.length - 1].rev : 0;
    if (st.mode.kind === 'head' && last !== st.headRev) await loadHead();
    return next;
  }, [DOC, loadHead, st]);
  const refresh = useCallback(async () => { const next = await load(); st.drawn = JSON.stringify(next); setD(next); }, [load, st]);
  const busy = () => !!document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);

  // Clicking a block anchors the New comment box to it; the box rings once so the eye follows the click there.
  const ncBox = useRef(null);
  const lightBox = useCallback(() => {
    (async () => {
      await nextFrame();
      const el = ncBox.current; if (!el) return;
      const acc = getComputedStyle(document.documentElement).getPropertyValue('--acc').trim() || 'currentColor';
      await move(el, { boxShadow: `0 0 0 3px ${acc}` });
      await move(el, { boxShadow: `0 0 0 0px ${acc}` });
    })();
  }, []);

  // ---- the frame's own messages ----
  const { open: openPalette } = usePalette();
  useEffect(() => {
    const onLeave = (ev) => {
      if (/^(frame|child)-src/.test(ev.violatedDirective)) { frames.current.replace(NOTICE); setBanner({ kind: 'leaving' }); }
    };
    document.addEventListener('securitypolicyviolation', onLeave);
    const onMsg = (ev) => {
      if (!frames.current || !frames.current.owns(ev.source)) return;
      const d = ev.data;
      if (!d || d.herc !== 1) return;
      if (typeof d.block === 'string') { setSel({ id: d.block, quote: d.quote || '' }); markBlocks([d.block]); setTab('comments'); lightBox(); return; }
      // The palette opens for the Cmd+K the person pressed inside the frame: focus is in the frame and the page holds a fresh user activation.
      // Neither is proof against a document that posts the same message, but together they stop it while the person types elsewhere or is idle.
      if (d.palette === true) { if (document.activeElement && document.activeElement.tagName === 'IFRAME' && (!navigator.userActivation || navigator.userActivation.isActive)) openPalette(); return; }
      if (d.stopped === true) { setStopped(true); return; }
      if ('bg' in d) acceptBackground(d.bg);
    };
    window.addEventListener('message', onMsg);
    return () => { document.removeEventListener('securitypolicyviolation', onLeave); window.removeEventListener('message', onMsg); };
  }, [markBlocks, openPalette]);

  // ---- first load and the poll: redraw only when something changed and nobody is in a field ----
  useEffect(() => {
    let alive = true, timer;
    (async () => {
      // The server knows the head's revision already, so the document's frame starts at once instead of after the panel's reads.
      if (doc.rev && frames.current) {
        st.headRev = doc.rev; setRev(doc.rev); frames.current.show(`/frame/${DOC}?head=${doc.rev}`, { pos: doc.rev });
        const seen = lastSeen(DOC); if (seen && seen < doc.rev) glowSince(seen, doc.rev);
        keepSeen(DOC, doc.rev);
      }
      // Firefox and WebKit reject a read still on its way when the person leaves the page (Chrome drops it with the page), which would be an uncaught
      // error in the console. A read that fails leaves the panel as it is, and the poll asks again.
      await refresh().catch(() => {});
      if (!alive) return;
      const c = new URLSearchParams(location.search).get('c');
      if (c) openThread(c);
      timer = setInterval(async () => {
        if (busy()) return;
        const before = st.D, next = await load().catch(() => null);
        if (!next || busy() || JSON.stringify(next) === st.drawn) return;
        st.drawn = JSON.stringify(next); setD(next);
        const n = before && newsOf(before, next);
        if (n) { setNews(n); clearTimeout(newsTimer.current); newsTimer.current = setTimeout(() => setNews(null), 6000); }
      }, 4000);
    })();
    return () => { alive = false; clearInterval(timer); clearTimeout(newsTimer.current); };
  }, []);

  // The New comment box follows its text.
  useLayoutEffect(() => { const el = document.getElementById('nc'); if (el) grow(el); }, [drafts.nc, tab, D]);
  useLayoutEffect(() => { if (st.after) { const f = st.after; st.after = null; f(); } });

  // ---- focus mode, and the phone's sheet ----
  useLayoutEffect(() => { asideW.current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--aside-w')) || 360; }, []);
  useLayoutEffect(() => {
    const el = sideRef.current; if (!phone || !el) return;
    const f = () => { const y = Math.max(0, el.offsetHeight - 84); setClosedY(y); if (!placed.current) { placed.current = true; sheetY.jump(y); } }; f();
    const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect();
  }, [phone, D]);
  // The handle captures the pointer: the sheet trails the finger, which would otherwise cross the document's frame and stop sending events here. A drag also swallows the click that ends it.
  const startDrag = (ev) => {
    if (ev.button !== 0) return;
    const handle = ev.currentTarget; handle.setPointerCapture(ev.pointerId);
    const from = sheetY.get(), y0 = ev.clientY; let last = y0, lastT = performance.now(), v = 0; dragged.current = false;
    const move = (e) => {
      if (!dragged.current && Math.abs(e.clientY - y0) < 4) return;
      dragged.current = true;
      const t = performance.now(); v = (e.clientY - last) / Math.max(1, t - lastT) * 1000; last = e.clientY; lastT = t;
      sheetY.set(Math.min(closedY, Math.max(0, from + e.clientY - y0)));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
      if (dragged.current) { settleSheet(v); setTimeout(() => { dragged.current = false; }, 60); }
    };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  };
  // A filtered page with no background of its own sits on the frame element: the stylesheet gives it the shown colour while a look is picked.
  useLayoutEffect(() => { document.documentElement.classList.toggle('looked', !!look); }, [look]);
  const pickLook = (v) => { saveLook(v); setLook(v); frames.current && frames.current.look(v); };
  const toggleFocus = () => { touched.current = true; setFocus((v) => !v); setSheet(false); };
  // A released drag lands on the nearer end, pushed by how fast it was let go; the move is made here because a target that did not change would not move the sheet back. The release also ends the click that follows it, which must not toggle the sheet.
  const settleSheet = (velocity) => {
    const end = sheetY.get() + velocity * 0.15, open = end < closedY / 2;
    setSheet(open); animate(sideRef.current, { y: open ? 0 : closedY }, spring());
  };

  const nm = (id) => (D?.nm && D.nm[id]) || id;
  const vr = D?.vr || NO_VARRO;
  const by = (id, ch, requester) => (id === 'varro' && requester ? <>{`Varro, for ${nm(requester)}`}</> : ch && ch !== 'browser' && ch !== 'pherc' ? <>{`${ch} (agent), for ${nm(id)}`}</> : <>{nm(id)}{ch === 'pherc' ? <>{' '}<small>via pherc</small></> : null}</>);

  // ---- proposals ----
  const chosenOf = (p, unt = unticked) => (p.itemViews || []).filter((v) => v.clean && !(unt[p.id] || []).includes(itemKey(p, v))).map((v) => v.index);
  async function preview(p, unt) {
    const vs = p.itemViews || [];
    let items = chosenOf(p, unt);
    if (!items.length) return backToHead();
    if (items.length === vs.length) items = [];
    const r = await api(`/api/proposals/${p.id}/preview${items.length ? `?items=${items.join(',')}` : ''}`);
    if (!r.body.ok) return notify(`Cannot preview: ${r.body.message || r.body.code}`, { bad: true });
    setMode({ kind: 'preview', id: p.id }); setBanner({ kind: 'preview', id: p.id });
    frames.current.show(`/frame/${DOC}?preview=${p.id}${items.length ? `&items=${items.join(',')}` : ''}`, { pos: st.headRev + 0.5, mark: r.body.changed, scroll: true });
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
  const toast = (r, what) => { if (!r.body.ok && r.body.ok !== undefined) notify(`${what} refused: ${r.body.reason || r.body.error}${r.body.message ? ` — ${r.body.message}` : ''}`, { bad: true }); };
  async function act(p, what) {
    let body = {};
    if (what === 'accept') {
      body = { seenVersion: p.version };
      const chosen = chosenOf(p); if (!chosen.length) return;
      if (chosen.length < (p.itemViews || []).length) body.items = chosen;
    }
    setHow(what);
    const r = await api(`/api/proposals/${p.id}/${what}`, 'POST', body); toast(r, what);
    if (what === 'accept' && r.body.ok !== false) setPulse((n) => n + 1);
    await backToHead();
  }

  // ---- comments ----
  const proposed = new Set((D?.ps || []).flatMap((p) => (p.itemViews || []).map((v) => v.threadId).filter(Boolean)));
  // A sent comment shows at once. The text first sits in the box as a bubble, then the same bubble is the new card in the thread: Motion carries it
  // across by the shared layoutId. When the server answers, the real thread takes over that id, so nothing is added twice.
  // Ask Varro posts the comment with a tag, which joins the page's waiting list; on an empty box it only puts the tag there to be completed.
  async function addComment(ask = false) {
    let t = (drafts.nc || '').trim();
    if (ask && !t) { setDrafts((d) => ({ ...d, nc: '@Varro ' })); st.after = () => { const el = document.getElementById('nc'); if (el) { el.focus(); el.setSelectionRange(7, 7); } }; return false; }
    if (ask && !TAGS_VARRO.test(t)) t = `@Varro ${t}`;
    if (!t) return false;
    const pid = `p${++pidN.current}`, anchor = sel;
    setSending({ pid, text: t }); sent('nc'); setSel(null);
    await nextFrame();
    setSending(null); setPend((l) => [...l, { pid, body: t, anchor }]);
    const r = await api(`/api/docs/${DOC}/comments`, 'POST', { body: t, blockId: anchor && anchor.id, quote: (anchor && anchor.quote) || null, people: st.picks.nc || [] });
    if (r.status !== 201) { toast(r, 'comment'); setPend((l) => l.filter((x) => x.pid !== pid)); setDrafts((d) => ({ ...d, nc: t })); setSel(anchor); return false; }
    alias.current[r.body.comment.threadId] = pid;
    await refresh(); setPend((l) => l.filter((x) => x.pid !== pid));
  }
  async function reply(id, ask = false) {
    const f = `rp-${id}`; let t = drafts[f] || '';
    if (ask && !TAGS_VARRO.test(t)) t = t.trim() ? `@Varro ${t.trim()}` : '@Varro'; // alone, the tag hands Varro the whole thread
    if (!t.trim()) return false;
    setPendR((x) => ({ ...x, [id]: [...(x[id] || []), t] })); sent(f);
    const r = await api(`/api/docs/${DOC}/comments`, 'POST', { body: t, threadId: id, people: st.picks[f] || [] });
    let ok = true;
    if (r.status !== 201) { toast(r, 'reply'); setDrafts((d) => ({ ...d, [f]: t })); ok = false; }
    else await refresh();
    setPendR((x) => { const n = { ...x }; delete n[id]; return n; });
    return ok;
  }
  async function startVarro() { const r = await api(`/api/docs/${DOC}/varro/start`, 'POST', {}); refuse(r); await refresh(); }
  const sent = (id) => { setDrafts((d) => { const n = { ...d }; delete n[id]; return n; }); delete st.picks[id]; };
  async function resolve(id, on, back = false) {
    setHow('resolve'); const r = await api(`/api/docs/${DOC}/comments/${id}/${on ? 'resolve' : 'reopen'}`, 'POST', back ? { undo: true } : undefined); await refresh();
    if (r.body.ok === false || r.status >= 400) { toast(r, 'resolve'); return; }
    if (on) undo('Thread resolved', () => resolve(id, false, true));
  }
  const show = (id) => markBlocks([id], true);
  async function viewRev(n) {
    const r = await api(`/api/docs/${DOC}/revision/${n}`);
    if (r.status !== 200) return notify('no such revision', { bad: true });
    const ids = idsOf(r.body);
    setMode({ kind: 'rev', n }); st.mode = { kind: 'rev', n }; setBanner({ kind: 'rev', n });
    frames.current.show(`/frame/${DOC}?rev=${n}`, { pos: n, mark: ids, scroll: true });
  }
  async function openRev(n) {
    setTab('history'); await viewRev(n);
    st.after = () => { const c = document.getElementById(`rv-${n}`); if (c) c.scrollIntoView({ block: 'center' }); };
    bump((n) => n + 1);
  }
  async function revert(n) {
    const r = await api(`/api/docs/${DOC}/revert`, 'POST', { rev: n });
    if (!r.body.ok) return notify(`Cannot revert: ${r.body.message || r.body.reason}`, { bad: true });
    notify(`Revert proposed as ${r.body.proposal.id}${r.body.skipped.length ? ` — ${r.body.skipped.length} part(s) changed since and were left out` : ''}. Review it under proposals.`);
    setTab('proposals'); await refresh();
  }
  async function restore(n) {
    if (!(await sure(`Make rev ${n} the current version? This adds a new revision; nothing is erased.`, { ok: 'Restore' }))) return;
    const r = await api(`/api/docs/${DOC}/restore`, 'POST', { rev: n }); toast(r, 'restore'); setPulse((x) => x + 1); await backToHead();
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
    const a = t.anchorState; if (a && a.blockId && a.state !== 'orphaned') markBlocks([a.blockId], true);
    bump((n) => n + 1);
  }
  // Dragging the history slider shows one revision per step; a pause of a moment loads the one the thumb rests on.
  function scrubTo(n, max) {
    setScrub(n); clearTimeout(scrubTimer.current);
    scrubTimer.current = setTimeout(() => { if (n >= max) backToHead(); else viewRev(n); }, 90);
  }

  // ---- people ----
  const people = (b, p) => api(`/api/docs/${DOC}/members${p || ''}`, 'POST', b);
  const refuse = (r) => { if (r.status !== 200) notify(String(r.body.error || r.body.message || r.body.reason), { bad: true }); };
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
    const found = D.pp.filter((p) => p.id !== D.mb.you && (fold(p.name).startsWith(q) || fold(p.name).split(/\s+/).some((w) => w.startsWith(q)) || (p.agent && fold(p.id).startsWith(q))));
    // Varro comes last and is never the one the list cuts off.
    const last = found.filter((p) => p.builtin), hits = [...found.filter((p) => !p.builtin).slice(0, 8 - last.length), ...last];
    if (!hits.length) return closeSug();
    el.setAttribute('aria-controls', 'sug');
    const s = { el, at, hits, i: 0 }; st.sug = s; setSug(s);
  }
  useLayoutEffect(() => {
    const box = sugBox.current; if (!box) return;
    if (!sug) { box.removeAttribute('style'); sugShown.current = false; return; }
    // At the @ the person typed, not under the whole field; it grows from that corner, and opens above the line when there is no room below.
    const c = caretPoint(sug.el, sug.at), h = box.offsetHeight, above = c.y + c.h + h + 6 > innerHeight && c.y - h - 4 > 4;
    box.style.left = `${Math.max(4, Math.min(c.x, innerWidth - box.offsetWidth - 4))}px`;
    box.style.top = `${above ? c.y - h - 4 : c.y + c.h + 4}px`;
    box.style.transformOrigin = `${above ? 'bottom' : 'top'} left`;
    if (!sugShown.current) move(box, { opacity: [0, 1], scale: [0.94, 1] });
    sugShown.current = true;
    sug.el.setAttribute('aria-activedescendant', `sg-${sug.i}`);
    const x = box.children[sug.i]; if (x && x.scrollIntoView) x.scrollIntoView({ block: 'nearest' });
  }, [sug]);
  function mark(i) { const s = st.sug; const n = (i + s.hits.length) % s.hits.length; const next = { ...s, i: n }; st.sug = next; setSug(next); }
  function pick(i) {
    const { el, at, hits } = st.sug, p = hits[i], text = `@${p.builtin ? p.name : p.agent ? p.id : p.name} `, end = el.selectionStart;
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
    <div><b>{by(c.author, c.channel)}</b>{c.author === 'varro' ? <>{' '}<span className="badge">agent</span></> : null}{' '}<small>{`${new Date(c.createdAt).toLocaleString()}${c.edits && c.edits.length ? ' · edited' : ''}`}</small><div>{c.deleted ? <i>deleted</i> : body(c)}</div></div>
  );
  function anchor(t) {
    const a = t.anchorState || {};
    if (!t.anchor) return <span className="badge">document</span>;
    const cls = a.state === 'orphaned' ? 'bad' : a.state === 'ok' ? 'ok' : 'warn';
    return <span className={`badge ${cls}`}>{`${a.state}${a.blockId ? ` · ${a.blockId}` : ''}`}</span>;
  }
  // Hovering a comment lights its block in the document; leaving puts the outline back as it was.
  const lit = (t) => { const a = t.anchorState; return a && a.blockId && a.state !== 'orphaned' ? [a.blockId] : null; };
  function thread(t) {
    const orphan = t.anchorState && t.anchorState.state === 'orphaned', s = stateOf(t), prop = s === 'open' && proposed.has(t.id);
    const field = `rp-${t.id}`, ids = lit(t), pid = alias.current[t.id];
    const waits = vr.waiting.includes(t.id), works = vr.working.includes(t.id), asks = vr.asked.includes(t.id);
    const openRevBtn = (n, e) => { e.preventDefault(); openRev(n); };
    return (
      <Leaf key={pid || t.id} id={`th-${t.id}`} how={how} shared={`say-${pid || t.id}`} kept={!!pid} className={`card${t.id === focusT ? ' focus' : ''}`}
        onPointerEnter={() => ids && frames.current.glow(ids)} onPointerLeave={() => ids && frames.current.glow([])} onFocus={() => ids && frames.current.glow(ids)} onBlur={() => ids && frames.current.glow([])}>
        <div>{anchor(t)}{s === 'resolved' ? <>{' '}<span className="badge ok">resolved</span></> : null}
        {s !== 'open' && t.addressed ? <>{' '}<a href="#" className="badge ok" onClick={(e) => openRevBtn(t.addressed.rev, e)}>{`${t.addressed.agent ? 'AI-addressed' : 'Addressed'} · revision ${t.addressed.rev}`}</a></> : null}
        {prop ? <>{' '}<span className="badge warn">answer proposed</span></> : null}
        {waits ? <>{' '}<span className="badge warn" data-varro="waiting">{vr.working.length ? 'waiting for the next press' : 'waiting for Varro'}</span></> : null}{asks ? <>{' '}<span className="badge warn" data-varro="asked">Varro asked</span></> : null}
        {t.anchor && t.anchor.quote ? <div><small>{`“${t.anchor.quote}”`}</small></div> : null}
        {orphan ? <div className="warn"><small>{`Its block was deleted in rev ${t.anchorState.deletedRev}.${t.anchorState.lastText ? ` It said: “${String(t.anchorState.lastText).slice(0, 120)}”` : ''}`}</small></div> : null}</div>
        {msg(t)}{t.replies.map((r) => <div className="reply" key={r.id}>{msg(r)}</div>)}
        {works ? <div className="reply varroworking" data-varro="working" role="status"><b>Varro</b>{' '}<span className="badge">agent</span>{vr.working.length > 1 ? ` · working… (${vr.working.length} requests in this run)` : ' · working…'}</div> : null}
        {(pendR[t.id] || []).map((x, i) => <m.div className="reply pending" key={`pr${i}`} initial={{ opacity: 0, y: IN / 2 }} animate={REST}><div><b>{nm(D.mb.you)}</b>{' '}<small>sending…</small><div>{x}</div></div></m.div>)}
        <div className="rrow"><div className="rline"><input id={field} autoComplete="off" aria-autocomplete="list" aria-label="Reply" placeholder={asks ? 'Reply to answer Varro (no tag needed)' : 'Reply (@ to tag someone)'} value={drafts[field] || ''} onChange={changeField} />{' '}<Answer answer="Sent" onPress={() => reply(t.id)}>Send</Answer></div>
          <button className={s === 'addressed' ? 'primary' : undefined} onClick={() => resolve(t.id, s !== 'resolved')}>{s === 'resolved' ? 'Reopen' : 'Resolve'}</button>
          {' '}{vr.canCall && s !== 'resolved' && !waits && !works && !asks ? <Answer answer="Asked" className="askvarro" disabled={!!vr.pausedUntil} title={vr.pausedUntil ? `Varro is paused until ${clock(vr.pausedUntil)}` : 'Add this thread to the list Varro answers when someone presses Start Varro'} onPress={() => reply(t.id, true)}>Ask Varro</Answer> : null}
          {t.addressed && s !== 'open' ? <>{' '}<button onClick={() => openRev(t.addressed.rev)}>{`View revision ${t.addressed.rev}`}</button></> : null}
          {t.anchorState && t.anchorState.blockId && !orphan ? <>{' '}<button onClick={() => show(t.anchorState.blockId)}>Show</button></> : null}</div></Leaf>
    );
  }
  function proposalCard(p) {
    const vs = p.itemViews || [], on = chosenOf(p).length;
    return (
      <Leaf key={p.id} how={how}><b>{p.unit || String(p.intent || '(no description)').split('\n')[0]}</b><br /><small>Proposed revision · {by(p.author, p.channel, p.requester)}{p.fresh ? null : <>{' · '}<span className="bad">out of date</span></>}</small>
        {p.overlaps.length ? <div className="warn">{`Also touches the same part as another proposal by ${p.overlaps.map((o) => nm(o.requester)).join(', ')}`}</div> : null}
        {vs.map((v) => {
          const k = codeKey(p, v), sum = String(p.intent || '').split('\n').slice(1).join(' ');
          return (
            <div className="item" key={itemKey(p, v)}><label className="opt"><input type="checkbox" className={`it-${p.id}`} value={v.index} data-k={itemKey(p, v)} checked={v.clean && !(unticked[p.id] || []).includes(itemKey(p, v))} disabled={!v.clean} onChange={(ev) => tick(p, v, ev.target.checked)} />{' '}
              {v.comment && v.comment.body ? <><b>{`“${clip(v.comment.body, 160)}”`}</b>{' '}<small>{nm(v.comment.author)}</small></> : <b>{p.unit ? v.title : 'Apply this change'}</b>}</label>
              {p.unit ? <div className="sum"><b>{`${v.title}.`}</b>{` ${v.summary}`}</div> : sum ? <div className="sum">{sum}</div> : null}
              {v.clean ? <small>{`Changes: ${v.changes}`}</small> : <div className="bad">{`Out of date: ${v.message || 'it no longer applies'}${p.refreshError ? ` · refresh failed: ${p.refreshError}` : ''}`}</div>}
              {v.warn.map((w, i) => <div className="warn" key={i}>{`⚠ ${w}`}</div>)}
              <details open={codeOpen.has(k)}><summary onClick={(ev) => { ev.preventDefault(); toggleCode(p, v); }}>Show the code</summary><div className="codebox">{codeCache[k] ? <CodeLines r={codeCache[k]} /> : <i className="skel-line w90" />}</div></details></div>
          );
        })}
        <p><button onClick={() => preview(p)}>Preview</button>{' '}<button className="primary" id={`acc-${p.id}`} disabled={!on} onClick={() => act(p, 'accept')}>{vs.length > 1 ? `Accept ${on} of ${vs.length}` : 'Accept'}</button>{' '}<button onClick={() => act(p, 'reject')}>Reject</button></p></Leaf>
    );
  }
  function commentsTab() {
    const by3 = { open: [], addressed: [], resolved: [] }; D.cs.forEach((t) => by3[stateOf(t)].push(t));
    const mine = pend.filter((x) => !Object.values(alias.current).includes(x.pid));
    const list = (ts, extra = []) => <AnimatePresence initial={false} custom={how}>{ts.map(thread).concat(extra)}</AnimatePresence>;
    const ghost = pend.map((x) => (
      <Leaf key={x.pid} how={how} shared={`say-${x.pid}`} kept className="card pending"><div>{x.anchor ? <span className="badge">{`block · ${x.anchor.id}`}</span> : <span className="badge">document</span>}</div><div><b>{nm(D.mb.you)}</b>{' '}<small>sending…</small><div>{x.body}</div></div></Leaf>
    ));
    const sect = (name, ts, empty, extra) => <><div className="sect">{`${name} · ${ts.length + (extra ? mine.length : 0)}`}</div>{list(ts, extra ? ghost.filter((g) => mine.some((x) => x.pid === g.key)) : [])}{ts.length || (extra && mine.length) ? null : <p><small>{empty}</small></p>}</>;
    return (
      <LayoutGroup><div className="card" id="ncbox" ref={ncBox}><b>New comment</b><div><small>{sel ? <>on <code>{sel.id}</code>{sel.quote ? ` · “${sel.quote}”` : ''}</> : 'Click a block in the document to anchor it, or leave it as a document comment.'}</small></div>
        {sending ? <m.div layoutId={`say-${sending.pid}`} className="ghost">{sending.text}</m.div> : null}
        <textarea id="nc" rows={2} aria-autocomplete="list" aria-label="New comment" placeholder="Write a comment… (@ to tag someone)" value={drafts.nc || ''} onChange={changeField} /><p><Answer className="primary" answer="Sent" onPress={() => addComment()}>Comment</Answer>{vr.canCall ? <>{' '}<Answer answer="Asked" id="ask-nc" disabled={!!vr.pausedUntil} title={vr.pausedUntil ? `Varro is paused until ${clock(vr.pausedUntil)}` : 'Post this with @Varro: it joins the list Varro answers when someone presses Start Varro'} onPress={() => addComment(true)}>Ask Varro</Answer></> : null}{sel ? <>{' '}<button onClick={() => setSel(null)}>Clear anchor</button></> : null}</p></div>
        {D.cs.length || pend.length ? <>{sect('Open', by3.open, 'Nothing open.', true)}{by3.addressed.length ? sect('Addressed', by3.addressed, '') : null}
          <details id="resolved" open={resolvedOpen}><summary onClick={(ev) => { ev.preventDefault(); setResolvedOpen(!resolvedOpen); }}>Resolved · <Roll value={by3.resolved.length} /></summary>{list(by3.resolved)}{by3.resolved.length ? null : <p><small>Nothing resolved yet.</small></p>}</details></> : <p>No comments yet.</p>}</LayoutGroup>
    );
  }
  function historyTab() {
    const max = st.headRev || D.h.length, shown = scrub ?? (mode.kind === 'rev' ? mode.n : max);
    return (
      <><p><button onClick={verify}>Verify trail</button>{' '}<button onClick={audit}>Audit log</button></p>
        {max > 1 ? <div className="card scrubber"><label htmlFor="scrub"><b>Version</b>{' '}<small>{shown === max ? `rev ${max} · current` : `rev ${shown} of ${max}`}</small></label>
          <input id="scrub" type="range" min={1} max={max} step={1} value={shown} aria-valuetext={`revision ${shown} of ${max}`} onChange={(ev) => scrubTo(Number(ev.target.value), max)} /></div> : null}
        <div id="aux">{aux && aux.kind === 'verify' ? <div className={`card ${aux.b.ok ? 'ok' : 'bad'}`}>{`${aux.b.ok ? 'Trail intact' : 'PROBLEMS'} · ${aux.b.revisions} revisions, ${aux.b.keyframes} keyframes, ${aux.b.auditEvents} audit events`}{(aux.b.problems || []).map((p, i) => <div key={i}>{`${p.kind}: ${p.message}`}</div>)}</div> : null}
          {aux && aux.kind === 'audit' ? <div className="card scroll">{aux.b.slice().reverse().map((a) => <div key={a.seq}><small>{`#${a.seq} ${new Date(a.at).toLocaleString()} · `}{by(a.actor, a.data && a.data.channel)}{' · '}<b>{a.type}</b></small></div>)}</div> : null}</div>
        <AnimatePresence initial={false} custom={how}>{D.h.slice().reverse().map((x) => (
          <Leaf key={x.rev} how={how} id={`rv-${x.rev}`} className={`card${mode.kind === 'rev' && mode.n === x.rev ? ' focus' : ''}`}><b>{`rev ${x.rev}`}</b>{' '}<small>{`${x.source} · `}{nm(x.author)}{` · ${new Date(x.at).toLocaleString()} · ${x.changes} change(s)${x.keyframe ? ' · keyframe' : ''}`}</small><br />
            <button onClick={() => viewRev(x.rev)}>View</button>{' '}{x.rev > 1 && x.rev <= D.h.length ? <><button onClick={() => revert(x.rev)}>Revert this change</button>{' '}</> : null}{x.rev < D.h.length ? <button onClick={() => restore(x.rev)}>Restore this version</button> : null}</Leaf>
        ))}</AnimatePresence></>
    );
  }
  function accessCard(own) {
    const a = D.mb.access || {}, W = D.mb.workspace || {};
    if (!own) return <div className="card"><b>General access</b><p>{a.company ? `Everyone in ${W.name} can ${SAY[a.company]}.` : 'Only the people listed here can open this document.'}</p></div>;
    const opts = [['', 'No access'], ['viewer', 'Can view'], ['commenter', 'Can comment'], ['editor', 'Can edit']];
    const link = a.linksAllowed === false ? <p className="warn"><small>Read-only links are turned off.</small></p> : a.link
      ? <><p><label>Read-only link<br /><input id="lk" readOnly value={a.link} onFocus={(ev) => ev.target.select()} /></label></p><p><Answer className="primary" answer="Copied" onPress={async () => { const x = document.getElementById('lk'); try { await navigator.clipboard.writeText(x.value); return true; } catch { x.focus(); x.select(); return false; } }}>Copy link</Answer>{' '}<button onClick={async () => { if (await sure('Turn off this link? It stops working at once, and turning link access on again makes a different link.', { ok: 'Turn off', danger: true })) await setAccess({ link: false }); }}>Turn off</button></p><small>Anyone holding this link can view the document without signing in. Turning it off kills this link for good.</small></>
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
              {own && !m.you ? <>{' '}<button onClick={async () => {
                // Access ends at once. Undo shares again by address, with the same role (an agent has no address: its id).
                const r = await people({ user: m.id }, '/remove'); refuse(r); await refresh();
                if (r.status === 200) undo(`${m.name} removed from this document`, async () => { refuse(await people({ user: m.email || m.id, role: m.role, agent: m.agent })); await refresh(); });
              }}>Remove</button></> : null}</p></div>
        ))}
        {D.mb.invites.map((v) => <div className="card" key={v.id}><b>{v.email}</b>{' '}<span className="badge">invited</span><p>{v.role}{' '}<button onClick={async () => { await people({ invite: v.id }, '/remove'); await refresh(); }}>Cancel</button></p></div>)}</>
    );
  }

  const ps = D?.ps || [];
  const report = async (ev) => {
    ev.preventDefault();
    const reason = await ask('What is wrong with this page? (phishing, abuse, illegal content…)', { ok: 'Send report' }); if (!reason) return;
    const r = await fetch(`/api/docs/${DOC}/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
    setRmsg(r.ok ? 'Thank you, the operator was told.' : r.status === 429 ? 'Too many reports: try again later.' : 'Could not send the report.');
  };
  const onTab = (t) => { closeSug(); setTabDir(Math.sign(tabs.indexOf(t) - tabs.indexOf(tab)) || 1); setTab(t); if (phone) setSheet(true); };
  const counts = { proposals: ps.length, comments: D ? D.cs.filter((c) => c.status !== 'resolved').length : 0 };
  useCommands('viewer', [
    ...tabs.map((t) => ({ id: `tab-${t}`, label: `Open ${t}`, hint: 'Side panel', run: () => { if (D) onTab(t); } })),
    { id: 'focus', label: focus ? 'Leave focus mode' : 'Focus mode', hint: 'Hide the side panel', run: toggleFocus },
    { id: 'look-light', label: look === 'light' ? 'Show the document as made' : 'Show the document light', hint: 'Display only', run: () => pickLook(look === 'light' ? null : 'light') },
    { id: 'look-dark', label: look === 'dark' ? 'Show the document as made' : 'Show the document dark', hint: 'Display only', run: () => pickLook(look === 'dark' ? null : 'dark') },
  ]);
  const pane = !D ? <m.div key="skeleton" exit={{ opacity: 0 }}><Skeleton /></m.div> : (
    <m.div key={`pane-${tab}`} className="pane" custom={tabDir} variants={PANE} initial="in" animate="rest" exit="out">
      {tab === 'proposals' ? (<AnimatePresence initial={false} custom={how}>{ps.map(proposalCard).concat(ps.length ? [] : [<Leaf key="none" how={how} className="none"><p>No open proposals.</p></Leaf>])}</AnimatePresence>) : tab === 'comments' ? commentsTab() : tab === 'people' ? peopleTab() : historyTab()}</m.div>
  );
  return (
    <>
      <header><a href="/">←</a><b className="doctitle viewtitle" title={doc.title}>{doc.title}</b><small>{doc.id}</small>
        <small id="rev">{rev ? <>rev <Roll value={rev} /></> : ''}</small><a href="#" id="report" title="Report this page to the operator" onClick={report}>Report</a><small id="rmsg" role="status">{rmsg}</small>{(D ? D.un : unread) ? <a href="/" id="unread"><Roll value={D ? D.un : unread} />{' unread'}</a> : null}<Live news={news} onOpen={(n) => { setNews(null); onTab(n.tab); }} /><VarroPill vr={vr} onStart={startVarro} />
        <button id="focusbtn" className="focusbtn" aria-pressed={focus} onClick={toggleFocus}>Focus</button>
        <span className="lookswitch icons" role="group" aria-label="Show the document">{LOOKS.map(([v, name, icon]) => <button key={name} data-look-set={v || ''} aria-label={name} title={name} aria-pressed={look === v} onClick={() => pickLook(v)}><span className="lt">{name}</span><span className="li" aria-hidden="true">{icon}</span></button>)}</span><Account who={who} theme={theme} /></header>
      <m.div className="split" animate={touched.current && !phone ? { '--aside-w': focus ? '0px' : `${asideW.current}px` } : undefined}>
        <ViewTransition name={`doc-${doc.id}`} default="none" share="herc-morph">
          <div className="stage"><div className={banner ? 'banner on' : 'banner'} id="banner">{banner ? <><span>{banner.kind === 'preview' ? <>Previewing <b>{banner.id}</b> (not applied). Changed blocks are outlined.</> : banner.kind === 'rev' ? <>Viewing <b>{`rev ${banner.n}`}</b> (read-only). Changed parts are outlined.</> : 'Herculaneum stopped this document from opening another page.'}</span><button onClick={backToHead}>Back to current</button></> : null}</div>
            {scriptNote ? <p className="scriptnote" id="scriptnote">This document has scripts. In Chrome they run as written; in other browsers they run in a contained engine, where a script that runs too long is stopped.</p> : null}
            {stopped ? <p className="scriptnote" id="scriptstopped" role="status">{STOPPED_NOTE}</p> : null}
            <Frames ref={frames} /></div>
        </ViewTransition>
        <m.aside id="side" className={phone ? 'sheet' : undefined} ref={sideRef} onKeyDown={onKeyDown} onBlur={closeSug} onScroll={closeSug} inert={focus && !phone ? true : undefined} aria-hidden={focus && !phone ? true : undefined}
          style={phone ? { y: sheetY } : undefined}
          animate={phone ? { y: sheet ? 0 : closedY } : touched.current ? { opacity: focus ? 0 : 1, x: focus ? IN : 0 } : undefined}>
          {phone ? <div className="grab" role="button" tabIndex={0} aria-label={sheet ? 'Lower the panel' : 'Raise the panel'} aria-expanded={sheet} onPointerDown={startDrag} onClick={() => { if (dragged.current) { dragged.current = false; return; } setSheet((v) => !v); }} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setSheet((v) => !v); } }}><i /></div> : null}
          {D ? <Tabs tabs={tabs} active={tab} counts={counts} pulse={pulse} onPick={onTab} /> : null}
          <div className="panes"><AnimatePresence mode="popLayout" initial={false} custom={tabDir}>{pane}</AnimatePresence></div>
        </m.aside>
      </m.div>
      <div id="sug" role="listbox" aria-label="People to tag" className={sug ? 'open' : undefined} ref={sugBox} onMouseDown={(ev) => { ev.preventDefault(); const x = ev.target.closest('[data-i]'); if (x && st.sug) pick(Number(x.dataset.i)); }}>
        {sug ? sug.hits.map((p, i) => <div role="option" id={`sg-${i}`} data-i={i} key={p.id} aria-selected={i === sug.i}>{p.name}{p.agent ? <>{' '}<span className="badge">agent</span></> : null}</div>) : null}</div>
    </>
  );
}

// A tab's content comes in from the side the tab lies on, and leaves a third of the way the other way.
const PANE = {
  in: (d) => ({ opacity: 0, x: d * IN }),
  rest: { opacity: 1, x: 0, filter: 'blur(0px)' },
  out: (d) => ({ opacity: 0, x: -d * IN / 3, filter: 'blur(2px)' }),
};
