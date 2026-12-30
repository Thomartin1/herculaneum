// The document's sealed frame, and the second one a change of revision or preview fades in over it. A new frame loads out of sight; when it has loaded it
// comes in from one side (newer revisions from the right, older from the left) while the old one leaves and is removed, so the page never shows a half-loaded document.
// The page holds one empty sealed frame from the server's markup on; the first document is loaded into it.
// Every frame is the same sealed iframe: sandbox="allow-scripts", no referrer, its address set by hand and never by React. Frames and React stay apart.
import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import { IN, leave, move } from './motion.js';

// Shown in the frame when the server could not give the frame's address: the app's own frame-src would refuse any other address and blame the document.
const UNREACHABLE = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body style="font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;color:#444;background:#fff"><p><b>This document could not be loaded.</b></p><p>Try opening it again in a moment.</p>';
/** A frame loads an address, or shows a page the app wrote (`doc`). */
function fill(el, url, doc) { if (doc) { el.srcdoc = doc; return; } el.removeAttribute('srcdoc'); el.src = url; }

/** The frame's address on the frame domain: the server mints a frame token for this reader and this view (head, a revision or a preview) and answers the full address. */
async function frameAddress(url) {
  const u = new URL(url, location.origin);
  const id = /^\/frame\/(\w+)$/.exec(u.pathname)?.[1];
  const r = await fetch(`/api/docs/${id}/frame`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(u.searchParams)) });
  if (!r.ok) throw new Error(`frame address refused: ${r.status}`);
  return (await r.json()).url;
}

export const Frames = forwardRef(function Frames(_, ref) {
  const [list, setList] = useState([{ key: 0, url: null }]);
  const els = useRef(new Map()), meta = useRef(new Map()), front = useRef(null), n = useRef(0), live = useRef([{ key: 0, url: null }]);
  // The look last picked here. A frame still loading was asked for with the old look, and a message sent before its bridge exists is lost, so settle sends it again.
  const picked = useRef(undefined);
  const publish = (l) => { live.current = l; setList(l); };
  const frontEl = () => els.current.get(front.current);

  const drop = useCallback((key) => { els.current.delete(key); meta.current.delete(key); publish(live.current.filter((x) => x.key !== key)); }, []);
  const settle = useCallback((key) => {
    const m = meta.current.get(key); const el = els.current.get(key); if (!m || !el || m.done) return; m.done = true;
    const old = front.current, oldEl = frontEl(), oldPos = old != null ? meta.current.get(old)?.pos : null;
    front.current = key; el.id = 'frame';
    const post = () => { try { el.contentWindow.postMessage({ herc: 1, mark: m.mark || [], scroll: !!m.scroll, fresh: m.fresh || [] }, '*'); } catch { /* the frame is gone */ } };
    post();
    if (picked.current !== undefined) try { el.contentWindow.postMessage({ herc: 1, look: picked.current }, '*'); } catch { /* the frame is gone */ }
    if (!oldEl || old === key) return;
    oldEl.removeAttribute('id');
    const dir = m.pos >= oldPos ? 1 : -1;
    move(el, { opacity: [0, 1], x: [dir * IN * 1.5, 0] });
    const out = leave(-dir, 0);
    move(oldEl, { opacity: 0, x: out.x * 1.5, filter: out.filter }).then(() => drop(old));
  }, [drop]);

  const place = (url, { pos = 0, mark = [], scroll = false } = {}, doc = null) => {
    // The frame the server drew is the first one to be used: it is already in place, so a click on it is not lost to a layer that is still being made.
    const blank = live.current.length === 1 && live.current[0].key === 0 && live.current[0].url === null && !meta.current.has(0);
    const key = blank ? 0 : ++n.current;
    // A frame still loading is replaced, never stacked: a drag through revisions starts many, and only the last one is wanted.
    const stale = blank ? [] : live.current.filter((x) => x.key !== front.current && !meta.current.get(x.key)?.done).map((x) => x.key);
    for (const k of stale) { els.current.delete(k); meta.current.delete(k); }
    meta.current.set(key, { pos, mark, scroll, done: false });
    if (blank) { const el = els.current.get(0); live.current = [{ key: 0, url, doc }]; if (el) fill(el, url, doc); return; }
    publish([...live.current.filter((x) => !stale.includes(x.key)), { key, url, doc }]);
  };
  const asked = useRef(0);
  useImperativeHandle(ref, () => ({
    /** Load `url` in a new frame; `pos` orders it among revisions (a preview sits just above the head), `mark` lists blocks to outline.
     * With a frame domain the page names its origin (data-frame-origin), and the address comes from the server with a frame token; only the newest ask is used. */
    show(url, opts) {
      if (!document.documentElement.dataset.frameOrigin) return place(url, opts);
      const mine = ++asked.current;
      frameAddress(url).then((full) => { if (mine === asked.current) place(full, opts); }, () => { if (mine === asked.current) place(null, opts, UNREACHABLE); });
    },
    mark(ids, scroll) {
      // A frame still loading takes the outline when it arrives; one already in front takes it now.
      const waiting = live.current.map((x) => meta.current.get(x.key)).filter((x) => x && !x.done).pop();
      if (waiting) { waiting.mark = ids; waiting.scroll = !!scroll; return; }
      try { frontEl().contentWindow.postMessage({ herc: 1, mark: ids, scroll: !!scroll }, '*'); } catch { /* the frame is gone */ } },
    /** Block ids that a revision just changed: the frame fades them in, holds them and fades them out. Like `mark`, a frame still loading takes them when it arrives. */
    fresh(ids) {
      const waiting = live.current.map((x) => meta.current.get(x.key)).filter((x) => x && !x.done).pop();
      if (waiting) { waiting.fresh = ids; return; }
      try { frontEl().contentWindow.postMessage({ herc: 1, fresh: ids }, '*'); } catch { /* the frame is gone */ } },
    /** Show every frame in `look` ('light', 'dark' or null) at once, with no reload: the document's bridge applies it. */
    look(look) { picked.current = look; for (const el of els.current.values()) try { el.contentWindow.postMessage({ herc: 1, look }, '*'); } catch { /* the frame is gone */ } },
    glow(ids) { try { frontEl().contentWindow.postMessage({ herc: 1, glow: ids }, '*'); } catch { /* the frame is gone */ } },
    owns(win) { return [...els.current.values()].some((e) => e.contentWindow === win); },
    /** The newest frame shows `html` in place of the page it tried to open: a document can leave while it is still loading, before it is the one in front. */
    replace(html) { const k = live.current.at(-1)?.key; const e = els.current.get(k); if (e) e.srcdoc = html; },
  }), []);

  const attach = (key, url, doc) => (el) => {
    if (!el) return;
    if (els.current.get(key) === el) return;
    els.current.set(key, el);
    if (front.current != null) el.style.opacity = '0';
    else el.id = 'frame';
    if (url || doc) fill(el, url, doc);
  };
  return (
    <div className="frames">
      {list.map((f) => <iframe key={f.key} id={f.key === 0 ? 'frame' : undefined} data-frame="" sandbox="allow-scripts" referrerPolicy="no-referrer" title="document" ref={attach(f.key, f.url, f.doc)} onLoad={() => settle(f.key)} />)}
    </div>
  );
});
