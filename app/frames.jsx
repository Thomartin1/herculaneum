// The document's sealed frame, and the second one a change of revision or preview fades in over it. A new frame loads out of sight; when it has loaded it
// comes in from one side (newer revisions from the right, older from the left) while the old one leaves and is removed, so the page never shows a half-loaded document.
// The page holds one empty sealed frame from the server's markup on; the first document is loaded into it.
// Every frame is the same sealed iframe: sandbox="allow-scripts", no referrer, its address set by hand and never by React. Frames and React stay apart.
import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import { IN, leave, move } from './motion.js';

export const Frames = forwardRef(function Frames(_, ref) {
  const [list, setList] = useState([{ key: 0, url: null }]);
  const els = useRef(new Map()), meta = useRef(new Map()), front = useRef(null), n = useRef(0), live = useRef([{ key: 0, url: null }]);
  const publish = (l) => { live.current = l; setList(l); };
  // The look the person picked: the frame element's background, which a filtered page without a background of its own sits on (kept for frames still to come).
  // Its color-scheme is left alone: a scheme unlike the document's makes the browser paint an opaque canvas under the page, outside the filter.
  const dressing = useRef({ look: null, bg: null });
  const dress = (el) => { const { look, bg } = dressing.current; el.style.background = look && bg ? bg : ''; };
  const frontEl = () => els.current.get(front.current);

  const drop = useCallback((key) => { els.current.delete(key); meta.current.delete(key); publish(live.current.filter((x) => x.key !== key)); }, []);
  const settle = useCallback((key) => {
    const m = meta.current.get(key); const el = els.current.get(key); if (!m || !el || m.done) return; m.done = true;
    const old = front.current, oldEl = frontEl(), oldPos = old != null ? meta.current.get(old)?.pos : null;
    front.current = key; el.id = 'frame';
    const post = () => { try { el.contentWindow.postMessage({ herc: 1, mark: m.mark || [], scroll: !!m.scroll, fresh: m.fresh || [] }, '*'); } catch { /* the frame is gone */ } };
    post();
    if (!oldEl || old === key) return;
    oldEl.removeAttribute('id');
    const dir = m.pos >= oldPos ? 1 : -1;
    move(el, { opacity: [0, 1], x: [dir * IN * 1.5, 0] });
    const out = leave(-dir, 0);
    move(oldEl, { opacity: 0, x: out.x * 1.5, filter: out.filter }).then(() => drop(old));
  }, [drop]);

  useImperativeHandle(ref, () => ({
    /** Load `url` in a new frame; `pos` orders it among revisions (a preview sits just above the head), `mark` lists blocks to outline. */
    show(url, { pos = 0, mark = [], scroll = false } = {}) {
      // The frame the server drew is the first one to be used: it is already in place, so a click on it is not lost to a layer that is still being made.
      const blank = live.current.length === 1 && live.current[0].key === 0 && live.current[0].url === null && !meta.current.has(0);
      const key = blank ? 0 : ++n.current;
      // A frame still loading is replaced, never stacked: a drag through revisions starts many, and only the last one is wanted.
      const stale = blank ? [] : live.current.filter((x) => x.key !== front.current && !meta.current.get(x.key)?.done).map((x) => x.key);
      for (const k of stale) { els.current.delete(k); meta.current.delete(k); }
      meta.current.set(key, { pos, mark, scroll, done: false });
      if (blank) { const el = els.current.get(0); live.current = [{ key: 0, url }]; if (el) { el.removeAttribute('srcdoc'); el.src = url; } return; }
      publish([...live.current.filter((x) => !stale.includes(x.key)), { key, url }]);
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
    /** Show every frame in `look` ('light', 'dark' or null) at once, with no reload: the document's bridge applies it. `bg` is the colour that is then shown. */
    look(look, bg, tell = true) {
      dressing.current = { look, bg };
      for (const el of els.current.values()) { dress(el); if (tell) try { el.contentWindow.postMessage({ herc: 1, look }, '*'); } catch { /* the frame is gone */ } }
    },
    /** The colour a frame reports as shown, for the frame element to take. */
    shade(bg) { dressing.current = { ...dressing.current, bg }; for (const el of els.current.values()) dress(el); },
    glow(ids) { try { frontEl().contentWindow.postMessage({ herc: 1, glow: ids }, '*'); } catch { /* the frame is gone */ } },
    owns(win) { return [...els.current.values()].some((e) => e.contentWindow === win); },
    /** The newest frame shows `html` in place of the page it tried to open: a document can leave while it is still loading, before it is the one in front. */
    replace(html) { const k = live.current.at(-1)?.key; const e = els.current.get(k); if (e) e.srcdoc = html; },
  }), []);

  const attach = (key, url) => (el) => {
    if (!el) return;
    if (els.current.get(key) === el) return;
    els.current.set(key, el);
    dress(el);
    if (front.current != null) el.style.opacity = '0';
    else el.id = 'frame';
    if (url) { el.removeAttribute('srcdoc'); el.src = url; }
  };
  return (
    <div className="frames">
      {list.map((f) => <iframe key={f.key} id={f.key === 0 ? 'frame' : undefined} data-frame="" sandbox="allow-scripts" referrerPolicy="no-referrer" title="document" ref={attach(f.key, f.url)} onLoad={() => settle(f.key)} />)}
    </div>
  );
});
