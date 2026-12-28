// One ring that glides from the control that had keyboard focus to the one that has it now. It only draws for what the browser calls :focus-visible,
// so a mouse press shows none; the browser's own outline is made transparent only once this ring is running, so a page without it keeps the outline.
import { useEffect, useRef } from 'react';
import { animate } from 'motion/react';
import { spring } from './motion.js';

export function FocusRing() {
  const ring = useRef(null);
  useEffect(() => {
    const el = ring.current; let cur = null;
    const hide = () => { cur = null; animate(el, { opacity: 0 }, spring()); };
    const place = (jump) => {
      if (!cur || !cur.isConnected) return hide();
      const r = cur.getBoundingClientRect(), to = { x: r.left - 3, y: r.top - 3, width: r.width + 6, height: r.height + 6 };
      if (jump || getComputedStyle(el).opacity === '0') { animate(el, { ...to, opacity: 1 }, { duration: 0 }); return; }
      animate(el, to, spring());
    };
    const onIn = (ev) => {
      const t = ev.target;
      if (!(t instanceof Element) || !t.matches(':focus-visible')) { if (cur) hide(); return; }
      cur = t; place(false);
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
