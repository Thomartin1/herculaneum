// The side panel's tabs. One marker slides to the picked tab, and the labels change colour exactly under it: a second copy of the labels, in the
// colour of a picked tab, is clipped to the marker's box by the same two numbers that place the marker, so the two can never disagree.
import { useLayoutEffect, useRef } from 'react';
import { animate, m, useMotionValue, useTransform } from 'motion/react';
import { spring } from './motion.js';
import { Roll } from './small.jsx';

export function Tabs({ tabs, active, counts, pulse = 0, onPick }) {
  const row = useRef(null), btn = useRef({}), first = useRef(true);
  // The viewer hands over a new counts object on every render, and a render can come every frame (a document that keeps messaging it),
  // so the layout effect below reads the numbers, not the object.
  const countKey = JSON.stringify(counts);
  const left = useMotionValue(0), width = useMotionValue(0), total = useMotionValue(0);
  const clip = useTransform([left, width, total], ([l, w, t]) => `inset(0px ${Math.max(0, t - l - w)}px 0px ${l}px)`);
  useLayoutEffect(() => {
    const place = (snap) => {
      const b = btn.current[active]; if (!b || !row.current) return;
      total.set(row.current.offsetWidth);
      if (snap || first.current) { left.jump(b.offsetLeft); width.jump(b.offsetWidth); first.current = false; return; }
      animate(left, b.offsetLeft, spring()); animate(width, b.offsetWidth, spring());
    };
    // A label never wraps, so the row's overflow at the usual spacing says whether the labels fit. The system font decides how wide
    // they are, so no breakpoint can: at 390 px in Minimal they take 356 px with a Mac's font and 381 px with DejaVu Sans on Linux,
    // in a 364 px row. Too wide, and the row takes the tight spacing (.tabs[data-tight]). Answers whether that changed.
    const fit = () => {
      const r = row.current; if (!r) return false;
      const was = r.hasAttribute('data-tight');
      r.removeAttribute('data-tight');
      r.toggleAttribute('data-tight', r.scrollWidth > r.clientWidth);
      return was !== r.hasAttribute('data-tight');
    };
    fit(); place(false);
    // The tight spacing can change the row's height, and a size changed inside a ResizeObserver callback is reported as a loop error,
    // so a resize refits on the next frame.
    let raf = 0;
    // A ResizeObserver reports once when it starts observing. Taken as a resize, that report made every tab change snap to its end
    // (each change restarts this effect), so only a row whose size differs from the one this effect started with counts.
    const size = () => `${row.current.offsetWidth}x${row.current.offsetHeight}`;
    let seen = size();
    const ro = new ResizeObserver(() => { if (size() === seen) return; seen = size(); place(true); cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (fit()) place(true); }); });
    ro.observe(row.current);
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [active, countKey, left, width, total]);
  // A change that lands in History (an accepted proposal, a restored version) nudges its tab, so the eye follows where it went.
  useLayoutEffect(() => { if (pulse && btn.current.history) animate(btn.current.history, { scale: [1, 1.12, 1] }, spring()); }, [pulse]);
  const label = (t) => <><span className="tl">{t}</span>{counts[t] == null ? null : <span className="cnt"><Roll value={counts[t]} /></span>}</>;
  return (
    <div className="tabs" ref={row}>
      <m.span className="mark" aria-hidden="true" style={{ x: left, width }} />
      {tabs.map((t) => <button key={t} aria-pressed={active === t} className={active === t ? 'on' : ''} ref={(el) => { btn.current[t] = el; }} onClick={() => onPick(t)}>{label(t)}</button>)}
      <m.div className="lit" aria-hidden="true" style={{ clipPath: clip }}>{tabs.map((t) => <span key={t} className="tabcopy">{label(t)}</span>)}</m.div>
    </div>
  );
}
