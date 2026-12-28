// One feel for every move: a Motion spring that takes 0.26 s to get where it is going (visualDuration) and overshoots a little (bounce).
// A spring keeps its speed when it is retargeted, so a second press turns a move around instead of waiting for it.
import { useEffect, useState } from 'react';
import { animate } from 'motion/react';

export const SPRING = { type: 'spring', visualDuration: 0.26, bounce: 0.15 };
export const CUT = { duration: 0 };
/** The preference is read when a move starts, so a change in the system setting applies to the next press. */
export const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const spring = () => (reduced() ? CUT : SPRING);

/** How far a thing travels coming in; it travels a third of that going out, faded and blurred by 2 px. */
export const IN = 24;
export const enter = (dx = 0, dy = 0) => ({ opacity: 0, x: dx * IN, y: dy * IN });
export const leave = (dx = 0, dy = 0) => ({ opacity: 0, x: dx * IN / 3, y: dy * IN / 3, filter: 'blur(2px)' });
export const REST = { opacity: 1, x: 0, y: 0, filter: 'blur(0px)' };

/** An imperative move on one element; resolves when it has settled (at once under reduced motion). */
export const move = (el, to, extra = {}) => animate(el, to, { ...spring(), ...extra });

export function useMedia(query) {
  const [on, set] = useState(false);
  useEffect(() => {
    const q = matchMedia(query); set(q.matches);
    const f = () => set(q.matches); q.addEventListener('change', f);
    return () => q.removeEventListener('change', f);
  }, [query]);
  return on;
}
