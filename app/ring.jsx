// One ring that glides from the control that had keyboard focus to the one that has it now. It only draws for what the browser calls :focus-visible,
// so a mouse press shows none; the browser's own outline is made transparent only once this ring is running, so a page without it keeps the outline.
import { useEffect, useRef } from 'react';
import { animate } from 'motion/react';
import { spring } from './motion.js';

export function FocusRing() {
  const ring = useRef(null);
  useEffect(() => {
    // `shown` is whether the ring was last asked to show, not its drawn opacity: a hide still on its way reads above 0 (Motion starts a move
    // on the next frame, and a fade takes a spring's time), so a keyboard focus that came in then would only move the ring and let the hide
    // finish under it, as a Tab pressed right after a click did.
    const el = ring.current; let cur = null, shown = false;
    const hide = () => { cur = null; shown = false; cancelAnimationFrame(frame); animate(el, { opacity: 0 }, spring()); };
    let frame = 0;
    // A control that moves after it took focus (a dialog entering, a header that widens) is followed on each frame while the ring shows.
    const track = () => {
      if (!cur) return;
      if (!cur.isConnected) return hide();
      const now = key(cur);
      if (now !== last) { last = now; place(true); }
      frame = requestAnimationFrame(track);
    };
    const key = (e) => { const r = e.getBoundingClientRect(); return `${r.left},${r.top},${r.width},${r.height}`; };
    let last = '';
    const place = (jump) => {
      if (!cur || !cur.isConnected) return hide();
      const r = cur.getBoundingClientRect(), to = { x: r.left - 3, y: r.top - 3, width: r.width + 6, height: r.height + 6 };
      if (jump || !shown) { shown = true; animate(el, { ...to, opacity: 1 }, { duration: 0 }); return; }
      animate(el, to, spring());
    };
    const onIn = (ev) => {
      const t = ev.target;
      if (!(t instanceof Element) || !t.matches(':focus-visible')) { if (cur) hide(); return; }
      // The ring sits outside the side panel, which keeps the theme's colours on a page that takes the document's (web/herculaneum.css):
      // it takes the accent of the control it rings, so it reads on whichever of the two it is drawn over.
      el.style.borderColor = getComputedStyle(t).getPropertyValue('--acc-t');
      cur = t; last = key(t); place(false); cancelAnimationFrame(frame); frame = requestAnimationFrame(track);
    };
    const onOut = (ev) => { if (!ev.relatedTarget && cur) hide(); };
    const follow = () => place(true);
    document.addEventListener('focusin', onIn); document.addEventListener('focusout', onOut);
    addEventListener('scroll', follow, true); addEventListener('resize', follow);
    document.documentElement.classList.add('glide');
    return () => {
      document.removeEventListener('focusin', onIn); document.removeEventListener('focusout', onOut);
      removeEventListener('scroll', follow, true); removeEventListener('resize', follow); document.documentElement.classList.remove('glide');
    };
  }, []);
  return <div className="ring" ref={ring} aria-hidden="true" />;
}
