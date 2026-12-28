// The side panel's tabs. One marker slides to the picked tab, and the labels change colour exactly under it: a second copy of the labels, in the
// colour of a picked tab, is clipped to the marker's box by the same two numbers that place the marker, so the two can never disagree.
import { useLayoutEffect, useRef } from 'react';
import { animate, m, useMotionValue, useTransform } from 'motion/react';
import { spring } from './motion.js';
import { Roll } from './small.jsx';

export function Tabs({ tabs, active, counts, pulse = 0, onPick }) {
  const row = useRef(null), btn = useRef({}), first = useRef(true);
  const left = useMotionValue(0), width = useMotionValue(0), total = useMotionValue(0);
  const clip = useTransform([left, width, total], ([l, w, t]) => `inset(0px ${Math.max(0, t - l - w)}px 0px ${l}px)`);
  useLayoutEffect(() => {
    const place = (snap) => {
      const b = btn.current[active]; if (!b || !row.current) return;
      total.set(row.current.offsetWidth);
      if (snap || first.current) { left.jump(b.offsetLeft); width.jump(b.offsetWidth); first.current = false; return; }
      animate(left, b.offsetLeft, spring()); animate(width, b.offsetWidth, spring());
    };
    place(false);
    const ro = new ResizeObserver(() => place(true)); ro.observe(row.current);
    return () => ro.disconnect();
  }, [active, counts, left, width, total]);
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
